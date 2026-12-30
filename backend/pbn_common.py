"""
Shared perceptual OKLab utilities, facet cleanup, Pole-of-Inaccessibility labeling,
printable/preview renderers, and quality evaluation metrics for Paint-by-Numbers engines.

Both experimental PBN branches share this exact data contract and evaluation harness so
their visual outputs and quantitative metrics are strictly apples-to-apples.
"""

from __future__ import annotations

import base64
import io
import math
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import distance_transform_edt


# ----- Exact Björn Ottosson sRGB <-> OKLab / OKLCH (vectorized NumPy) -----


def srgb_to_oklab(rgb: np.ndarray) -> np.ndarray:
    """Convert uint8/float RGB (..., 3) in [0..255] to float32 OKLab (..., 3)."""
    c = np.asarray(rgb, dtype=np.float32) / 255.0
    lin = np.where(c <= 0.04045, c / 12.92, np.power(np.clip((c + 0.055) / 1.055, 0.0, 2.0), 2.4))
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]

    l_ = np.cbrt(np.clip(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.0, None))
    m_ = np.cbrt(np.clip(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0, None))
    s_ = np.cbrt(np.clip(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b, 0.0, None))

    L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    return np.stack([L, a, bb], axis=-1).astype(np.float32)


def oklab_to_srgb(lab: np.ndarray) -> np.ndarray:
    """Convert OKLab (..., 3) back to uint8 sRGB (..., 3) with gamut clipping."""
    lab = np.asarray(lab, dtype=np.float32)
    L = np.clip(lab[..., 0], 0.0, 1.0)
    a = lab[..., 1]
    bb = lab[..., 2]

    l_ = L + 0.3963377774 * a + 0.2158037573 * bb
    m_ = L - 0.1055613458 * a - 0.0638541728 * bb
    s_ = L - 0.0894841775 * a - 1.2914855480 * bb

    l = l_ * l_ * l_
    m = m_ * m_ * m_
    s = s_ * s_ * s_

    lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s

    lin = np.clip(np.stack([lr, lg, lb], axis=-1), 0.0, 1.0)
    srgb = np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.power(lin, 1.0 / 2.4) - 0.055)
    return np.clip(np.round(srgb * 255.0), 0, 255).astype(np.uint8)


def oklab_to_oklch_scalar(L: float, a: float, b: float) -> tuple[float, float, float]:
    C = math.hypot(a, b)
    H = (math.degrees(math.atan2(b, a)) + 360.0) % 360.0
    return float(L), float(C), float(H)


def rgb_to_hex(rgb: tuple[int, int, int] | np.ndarray) -> str:
    return "#{:02x}{:02x}{:02x}".format(int(rgb[0]), int(rgb[1]), int(rgb[2]))


def value_step(L: float) -> float:
    return max(1.0, min(9.0, round((L * 8.0 + 1.0) * 10.0) / 10.0))


def value_label(L: float) -> str:
    if L < 0.22:
        return "Crushed dark"
    if L < 0.34:
        return "Deep dark"
    if L < 0.46:
        return "Dark mid-tone"
    if L < 0.62:
        return "Mid-tone"
    if L < 0.76:
        return "Light mid-tone"
    if L < 0.87:
        return "Light"
    return "High light"


def chroma_label(C: float) -> str:
    if C < 0.025:
        return "Near-neutral grey"
    if C < 0.052:
        return "Chromatic grey"
    if C < 0.105:
        return "Restrained colour"
    if C < 0.155:
        return "Rich accent"
    return "Vivid accent"


# ----- Shared Line-Drawing Decoding & Subject Mask Helpers -----


def decode_line_drawing_barrier(
    line_drawing_bytes: bytes | None, target_shape: tuple[int, int]
) -> np.ndarray | None:
    """Decode user's black-on-white line drawing PNG to float32 [0..1] barrier (1.0 = ink line)."""
    if not line_drawing_bytes:
        return None
    h, w = target_shape
    img = Image.open(io.BytesIO(line_drawing_bytes)).convert("L")
    if img.size != (w, h):
        img = img.resize((w, h), Image.Resampling.BILINEAR)
    arr = np.asarray(img, dtype=np.float32)
    ink = np.clip((255.0 - arr) / 255.0, 0.0, 1.0)
    return ink


def build_valid_mask(soft_mask: np.ndarray | None, shape: tuple[int, int]) -> np.ndarray:
    """Return bool (H, W) mask of active artwork pixels (all True when whole scene)."""
    h, w = shape
    if soft_mask is None:
        return np.ones((h, w), dtype=bool)
    if soft_mask.shape[:2] != (h, w):
        soft_mask = cv2.resize(soft_mask, (w, h), interpolation=cv2.INTER_LINEAR)
    valid = soft_mask >= 64
    if int(valid.sum()) < 64:
        return np.ones((h, w), dtype=bool)
    return valid


# ----- Deterministic Weighted OKLab K-Means++ -----


def weighted_oklab_kmeans(
    points_lab: np.ndarray,
    weights: np.ndarray,
    k: int,
    *,
    chroma_metric_weight: float = 2.6,
    max_iter: int = 25,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Deterministic weighted K-Means++ in perceptually scaled OKLab space.

    Returns (centers_lab [K, 3], assignments [N]) where centers are in raw OKLab.
    """
    n = len(points_lab)
    k = max(1, min(int(k), n))
    if k == 1:
        wsum = float(weights.sum()) + 1e-8
        center = (points_lab * weights[:, None]).sum(axis=0) / wsum
        return center[None, :].astype(np.float32), np.zeros(n, dtype=np.int32)

    scale = np.array([1.0, math.sqrt(chroma_metric_weight), math.sqrt(chroma_metric_weight)], dtype=np.float32)
    scaled = points_lab * scale[None, :]
    w = np.maximum(weights.astype(np.float64), 1e-6)

    # Deterministic K-Means++ seeding: start with highest-weight point, then iteratively pick
    # the point maximizing weighted squared distance to the closest chosen center.
    chosen = [int(np.argmax(w))]
    min_d2 = np.sum((scaled - scaled[chosen[0]]) ** 2, axis=1).astype(np.float64)
    for _ in range(1, k):
        score = min_d2 * np.power(w, 0.65)
        nxt = int(np.argmax(score))
        chosen.append(nxt)
        d2 = np.sum((scaled - scaled[nxt]) ** 2, axis=1).astype(np.float64)
        min_d2 = np.minimum(min_d2, d2)

    centers = scaled[chosen].copy()
    labels = np.zeros(n, dtype=np.int32)

    for _ in range(max_iter):
        # Assign each point to closest center
        d2_mat = np.sum((scaled[:, None, :] - centers[None, :, :]) ** 2, axis=2)
        new_labels = np.argmin(d2_mat, axis=1).astype(np.int32)
        if np.array_equal(new_labels, labels):
            break
        labels = new_labels

        for ci in range(k):
            mask = labels == ci
            if mask.any():
                wc = w[mask]
                centers[ci] = (scaled[mask] * wc[:, None]).sum(axis=0) / float(wc.sum())
            else:
                # Re-seed empty cluster at farthest weighted point
                best = int(np.argmax(d2_mat.min(axis=1) * w))
                centers[ci] = scaled[best]

    raw_centers = (centers / scale[None, :]).astype(np.float32)
    return raw_centers, labels


def adjudicate_distinct_palette(
    points_lab: np.ndarray,
    areas: np.ndarray,
    num_colors: int,
    *,
    chroma_metric_weight: float = 1.9,
) -> tuple[np.ndarray, np.ndarray]:
    """
    "Common-sense" perceptual OKLab palette selection:
      1. Over-cluster into 2*K candidate swatches using sqrt-area + mild chroma weights
         so huge uniform skies don't starve smaller distinct focal colours (e.g. roofs, windows).
      2. Agglomeratively merge the perceptually closest swatch pairs in OKLab until exactly
         num_colors distinct swatches remain (prevents wasting 3-4 slots on near-identical
         shades of sky blue or warm grey).
      3. Re-assign every point to its nearest final palette colour in perceptual OKLab.
    """
    n = len(points_lab)
    num_colors = max(1, min(int(num_colors), n))
    if n <= num_colors:
        return points_lab.copy().astype(np.float32), np.arange(n, dtype=np.int32)

    chromas = np.hypot(points_lab[:, 1], points_lab[:, 2])
    # Sublinear area weight (area^0.55) + modest chroma boost keeps key accents alive
    # without letting saturated skies hijack multiple centroids.
    weights = np.power(np.maximum(areas.astype(np.float64), 1.0), 0.55) * (1.0 + 1.8 * chromas)

    k_over = min(n, max(num_colors + 6, int(round(num_colors * 2.2))))
    cand_centers, cand_labels = weighted_oklab_kmeans(
        points_lab, weights, k_over, chroma_metric_weight=chroma_metric_weight, max_iter=20
    )

    # Track cluster mean OKLab + total raw area for agglomerative merging
    clusters: list[dict[str, Any]] = []
    for ci in range(len(cand_centers)):
        m = cand_labels == ci
        if not m.any():
            continue
        a_sum = float(areas[m].sum())
        if a_sum <= 0:
            continue
        mean_lab = (points_lab[m] * areas[m, None]).sum(axis=0) / a_sum
        clusters.append({"lab": mean_lab.astype(np.float32), "area": a_sum})

    scale = np.array(
        [1.0, math.sqrt(chroma_metric_weight), math.sqrt(chroma_metric_weight)], dtype=np.float32
    )
    total_area = max(1.0, sum(c["area"] for c in clusters))

    # First fold microscopic noise clusters (< 1.5% area) into their closest perceptual neighbour
    # so palette slots aren't wasted on tiny isolated dark/light corner specks.
    min_swatch_area = 0.015 * total_area
    while len(clusters) > num_colors:
        tiny_idx = [i for i, c in enumerate(clusters) if c["area"] < min_swatch_area]
        if not tiny_idx:
            break
        i = min(tiny_idx, key=lambda idx: clusters[idx]["area"])
        li = clusters[i]["lab"] * scale
        best_j = min(
            (j for j in range(len(clusters)) if j != i),
            key=lambda j: float(np.linalg.norm(li - clusters[j]["lab"] * scale)),
        )
        ci, cj = clusters[i], clusters[best_j]
        tot = ci["area"] + cj["area"]
        clusters[best_j] = {
            "lab": ((ci["lab"] * ci["area"] + cj["lab"] * cj["area"]) / tot).astype(np.float32),
            "area": tot,
        }
        clusters.pop(i)

    # Merge perceptually closest pairs (mildly preferring merging smaller near-duplicates)
    while len(clusters) > num_colors:
        best_i, best_j = 0, 1
        best_score = float("inf")
        m_cnt = len(clusters)
        for i in range(m_cnt):
            li = clusters[i]["lab"] * scale
            ai = clusters[i]["area"] / total_area
            for j in range(i + 1, m_cnt):
                lj = clusters[j]["lab"] * scale
                aj = clusters[j]["area"] / total_area
                de = float(np.linalg.norm(li - lj))
                size_factor = 1.0 + 0.45 * min(ai, aj)
                score = de * size_factor
                if score < best_score:
                    best_score = score
                    best_i, best_j = i, j

        ci = clusters[best_i]
        cj = clusters[best_j]
        tot = ci["area"] + cj["area"]
        merged_lab = (ci["lab"] * ci["area"] + cj["lab"] * cj["area"]) / tot
        clusters[best_i] = {"lab": merged_lab.astype(np.float32), "area": tot}
        clusters.pop(best_j)

    final_centers = np.stack([c["lab"] for c in clusters], axis=0).astype(np.float32)

    # Final nearest-neighbour assignment + 2 refinement passes in perceptual OKLab
    scaled_pts = points_lab * scale[None, :]
    for _ in range(2):
        scaled_c = final_centers * scale[None, :]
        d2 = np.sum((scaled_pts[:, None, :] - scaled_c[None, :, :]) ** 2, axis=2)
        assign = np.argmin(d2, axis=1).astype(np.int32)
        for ci in range(len(final_centers)):
            m = assign == ci
            if m.any():
                a_w = areas[m].astype(np.float64)
                final_centers[ci] = (points_lab[m] * a_w[:, None]).sum(axis=0) / float(a_w.sum())

    scaled_c = final_centers * scale[None, :]
    d2 = np.sum((scaled_pts[:, None, :] - scaled_c[None, :, :]) ** 2, axis=2)
    assign = np.argmin(d2, axis=1).astype(np.int32)
    return final_centers, assign


# ----- Boundary Smoothing & Small Facet / Sliver Reduction -----


def majority_smooth_labels(
    color_idx_map: np.ndarray, valid_mask: np.ndarray, radius: int = 2
) -> np.ndarray:
    """Smooth jagged pixel stair-steps along region borders via a fast majority mode pass."""
    ksize = 2 * radius + 1
    max_c = int(color_idx_map.max())
    if max_c <= 1:
        return color_idx_map.copy()

    h, w = color_idx_map.shape
    best_count = np.full((h, w), -1, dtype=np.int16)
    best_label = color_idx_map.copy()
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksize, ksize))

    for c in range(1, max_c + 1):
        bin_c = ((color_idx_map == c) & valid_mask).astype(np.uint8)
        if not bin_c.any():
            continue
        cnt = cv2.filter2D(bin_c, cv2.CV_16S, kernel, borderType=cv2.BORDER_REPLICATE)
        better = valid_mask & (cnt > best_count)
        best_count[better] = cnt[better]
        best_label[better] = c

    best_label[~valid_mask] = 0
    return best_label


def reduce_small_facets(
    color_idx_map: np.ndarray,
    palette_oklab: np.ndarray,
    valid_mask: np.ndarray,
    line_barrier: np.ndarray | None,
    *,
    min_area_px: int,
    min_radius_px: float = 2.6,
    passes: int = 3,
    spark_chroma_threshold: float = 0.0,
    spark_area_scale: float = 0.45,
    contrast_protect_de: float = 0.0,
    contrast_min_area_px: int = 24,
) -> np.ndarray:
    """
    Merge tiny confetti regions and razor-thin halo slivers into their best neighbour.

    When `spark_chroma_threshold > 0`, vibrant focal colours (chroma >= threshold) receive a
    reduced area threshold (`spark_area_scale * min_area_px`) so high-impact accents like a
    sunlit pink facade or terracotta chimney are not silently swallowed into muted grey masses.
    """
    out = color_idx_map.copy()
    out[~valid_mask] = 0
    h, w = out.shape
    k_palette = len(palette_oklab)
    if k_palette <= 1:
        return out

    pal_chromas = np.hypot(palette_oklab[:, 1], palette_oklab[:, 2])

    # Precompute pairwise OKLab distances between palette indices (1..K)
    scale = np.array([1.0, 1.8, 1.8], dtype=np.float32)
    p_scaled = palette_oklab * scale[None, :]
    p_dist = np.sqrt(np.sum((p_scaled[:, None, :] - p_scaled[None, :, :]) ** 2, axis=2))
    p_raw_dist = np.sqrt(
        np.sum((palette_oklab[:, None, :] - palette_oklab[None, :, :]) ** 2, axis=2)
    )

    # Dilate line barrier slightly so shared borders adjacent to a line feel its cost
    barrier_dil = (
        cv2.dilate(line_barrier.astype(np.float32), np.ones((3, 3), np.uint8))
        if line_barrier is not None
        else None
    )

    for _ in range(passes):
        changed = False
        # Label connected components per colour
        comp_id = np.zeros((h, w), dtype=np.int32)
        comp_color: list[int] = [0]
        comp_areas: list[int] = [0]
        comp_bboxes: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)]
        next_id = 1

        for c in range(1, k_palette + 1):
            mask_c = (out == c).astype(np.uint8)
            if not mask_c.any():
                continue
            n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(mask_c, connectivity=4)
            for i in range(1, n_cc):
                area = int(stats[i, cv2.CC_STAT_AREA])
                x = int(stats[i, cv2.CC_STAT_LEFT])
                y = int(stats[i, cv2.CC_STAT_TOP])
                bw = int(stats[i, cv2.CC_STAT_WIDTH])
                bh = int(stats[i, cv2.CC_STAT_HEIGHT])
                sub = comp_id[y : y + bh, x : x + bw]
                sub[labels[y : y + bh, x : x + bw] == i] = next_id
                comp_color.append(c)
                comp_areas.append(area)
                comp_bboxes.append((x, y, x + bw, y + bh))
                next_id += 1

        # Process smallest regions first
        order = sorted(range(1, next_id), key=lambda cid: comp_areas[cid])
        for cid in order:
            area = comp_areas[cid]
            self_c = comp_color[cid]
            is_spark = (
                spark_chroma_threshold > 0.0
                and self_c <= len(pal_chromas)
                and float(pal_chromas[self_c - 1]) >= spark_chroma_threshold
            )
            eff_min_area = max(20, int(round(min_area_px * spark_area_scale))) if is_spark else min_area_px
            eff_min_rad = max(1.2, min_radius_px * 0.72) if is_spark else min_radius_px

            x1, y1, x2, y2 = comp_bboxes[cid]
            is_small = area < eff_min_area
            max_r: float | None = None
            is_sliver = False
            if not is_small and area < eff_min_area * 3:
                # Check if region is a razor-thin fringe/halo sliver
                sub_mask = comp_id[y1:y2, x1:x2] == cid
                padded = np.pad(sub_mask, 1, mode="constant", constant_values=False)
                max_r = float(distance_transform_edt(padded).max())
                if max_r < eff_min_rad:
                    is_sliver = True

            if not is_small and not is_sliver:
                continue

            # Inspect 4-connected neighbouring pixels in expanded bbox
            ex1, ey1 = max(0, x1 - 1), max(0, y1 - 1)
            ex2, ey2 = min(w, x2 + 1), min(h, y2 + 1)
            sub_cid = comp_id[ey1:ey2, ex1:ex2]
            sub_col = out[ey1:ey2, ex1:ex2]
            m = sub_cid == cid
            if not m.any():
                continue
            dil = cv2.dilate(m.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))) > 0
            border = dil & (~m) & (sub_col > 0)
            nbr_colors = sub_col[border]
            if len(nbr_colors) == 0:
                continue

            self_c = comp_color[cid]
            uniq, counts = np.unique(nbr_colors, return_counts=True)
            best_c = int(uniq[0])
            best_cost = float("inf")

            sub_bar = barrier_dil[ey1:ey2, ex1:ex2] if barrier_dil is not None else None
            for nc, cnt in zip(uniq, counts):
                nc_int = int(nc)
                if nc_int == self_c:
                    continue
                de = float(p_dist[self_c - 1, nc_int - 1])
                bar_pen = 1.0
                if sub_bar is not None and area >= max(16, eff_min_area // 5):
                    b_mask = border & (sub_col == nc_int)
                    bar_pen = 1.0 + 1.4 * float(sub_bar[b_mask].mean())
                cost = (de + 0.015) * bar_pen / math.sqrt(float(cnt))
                if cost < best_cost:
                    best_cost = cost
                    best_c = nc_int

            if best_c != self_c:
                # Protect compact high-contrast details (e.g., light/dark windows on brick walls)
                # from being erased into their surrounding wall colour
                if contrast_protect_de > 0.0 and area >= contrast_min_area_px and not is_sliver:
                    raw_de = float(p_raw_dist[self_c - 1, best_c - 1])
                    if raw_de >= contrast_protect_de:
                        if max_r is None:
                            sub_mask = comp_id[y1:y2, x1:x2] == cid
                            padded = np.pad(sub_mask, 1, mode="constant", constant_values=False)
                            max_r = float(distance_transform_edt(padded).max())
                        if max_r >= max(1.4, min_radius_px * 0.85):
                            continue
                sub_col[m] = best_c
                changed = True

        if not changed:
            break

    return out


# ----- Region Extraction, Palette Sorting & Pole-of-Inaccessibility Labels -----


@dataclass
class PbnResult:
    engine: str
    width: int
    height: int
    elapsed_ms: int
    color_idx_map: np.ndarray  # uint8 (H, W), 0 = background/unmasked, 1..K = palette index
    region_id_map: np.ndarray  # int32 (H, W), 0 = background/unmasked, 1..R = unique region ID
    palette: list[dict[str, Any]]
    regions: list[dict[str, Any]]
    palette_rgb: np.ndarray  # uint8 (K, 3)
    metrics: dict[str, Any]


def _extract_swatch_oklab(
    orig_lab: np.ndarray,
    region_mask: np.ndarray,
    *,
    chroma_percentile: float = 50.0,
    max_chroma_cap: float = 0.25,
) -> np.ndarray:
    """
    Extract a swatch's true paint OKLab colour from its pixels.

    At `chroma_percentile == 50.0`, uses plain component-wise median.
    At higher percentiles (e.g. 72-78), samples interior core pixels (eroded 1px away from
    muddying twig/edge transitions) and protects BOTH:
      - Vibrant accents (C_p75 >= 0.055): preserves clean un-muddied paint-stroke chroma.
      - Restrained / coloured greys (0.020 <= C_p75 < 0.055): uses gentle p58 clean-core
        hue/chroma extraction when pixels share a coherent hue direction so cool slate-blue
        buildings and subtle skies don't wash out to dead grey (while avoiding artificial boost).
    """
    if chroma_percentile <= 50.5:
        return np.median(orig_lab[region_mask], axis=0).astype(np.float32)

    # Prefer interior pixels away from dark twig / border bleed when enough interior exists
    eroded = cv2.erode(region_mask.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1) > 0
    core_mask = eroded if int(eroded.sum()) >= max(24, int(region_mask.sum() * 0.25)) else region_mask
    pts = orig_lab[core_mask]
    chromas = np.hypot(pts[:, 1], pts[:, 2])

    c_hi = float(np.percentile(chromas, chroma_percentile))
    c_med = float(np.median(chromas))

    if c_hi >= 0.055:
        pct_use = chroma_percentile
        c_floor = c_med
    elif c_hi >= 0.020:
        pct_use = min(58.0, chroma_percentile)
        c_floor = float(np.percentile(chromas, 38.0))
    else:
        return np.median(pts, axis=0).astype(np.float32)

    c_target = float(np.percentile(chromas, pct_use))
    top_pts = pts[chromas >= c_floor]
    if len(top_pts) >= 8:
        L_rep = float(np.median(top_pts[:, 0]))
        th_c = np.hypot(top_pts[:, 1], top_pts[:, 2])
        w = np.maximum(th_c, 1e-4)
        mean_a = float(np.sum(top_pts[:, 1] * w) / np.sum(w))
        mean_b = float(np.sum(top_pts[:, 2] * w) / np.sum(w))
        hue_norm = math.hypot(mean_a, mean_b)
        # Coherence guard: only preserve chroma when interior pixels agree on hue direction
        coherence = hue_norm / (float(np.sum(th_c * w) / np.sum(w)) + 1e-6)
        if hue_norm > 1e-5 and coherence >= 0.55:
            final_c = min(c_target * min(1.0, coherence / 0.72), max_chroma_cap)
            return np.array(
                [L_rep, mean_a / hue_norm * final_c, mean_b / hue_norm * final_c],
                dtype=np.float32,
            )

    # Quiet neutral/incoherent clusters stay true to their calm median colour
    return np.median(pts, axis=0).astype(np.float32)


def finalize_pbn_result(
    *,
    engine_name: str,
    orig_rgb: np.ndarray,
    color_idx_map: np.ndarray,
    valid_mask: np.ndarray,
    line_barrier: np.ndarray | None,
    elapsed_ms: int,
    chroma_percentile: float = 50.0,
) -> PbnResult:
    """
    Recompute exact palette colours from original pixels, sort Light -> Dark, extract connected
    regions with Pole-of-Inaccessibility labels, and compute fidelity/simplicity/vibrancy metrics.
    """
    h, w = color_idx_map.shape
    orig_lab = srgb_to_oklab(orig_rgb)
    valid_orig = orig_lab[valid_mask] if valid_mask.any() else orig_lab.reshape(-1, 3)
    orig_p99_c = float(np.percentile(np.hypot(valid_orig[:, 1], valid_orig[:, 2]), 99.0)) + 1e-4

    # Keep only active palette colours and compute their true OKLab colour
    active_ids = [int(c) for c in np.unique(color_idx_map) if c > 0]
    color_stats: list[tuple[int, float, np.ndarray, np.ndarray, int]] = []
    for old_c in active_ids:
        m = (color_idx_map == old_c) & valid_mask
        area = int(m.sum())
        if area == 0:
            continue
        rep_lab = _extract_swatch_oklab(
            orig_lab, m, chroma_percentile=chroma_percentile, max_chroma_cap=orig_p99_c
        )
        rep_rgb = oklab_to_srgb(rep_lab)
        color_stats.append((old_c, float(rep_lab[0]), rep_lab, rep_rgb, area))

    # Sort palette cleanly from Lightest (1) -> Darkest (K)
    color_stats.sort(key=lambda item: -item[1])
    remap = np.zeros(int(color_idx_map.max()) + 1, dtype=np.uint8)
    palette_rgb_list: list[np.ndarray] = []
    palette_meta: list[dict[str, Any]] = []
    total_valid = max(1, int(valid_mask.sum()))

    for new_idx, (old_c, _, med_lab, med_rgb, area) in enumerate(color_stats, start=1):
        remap[old_c] = new_idx
        palette_rgb_list.append(med_rgb)
        L, C, H = oklab_to_oklch_scalar(float(med_lab[0]), float(med_lab[1]), float(med_lab[2]))
        palette_meta.append(
            {
                "index": new_idx,
                "hex": rgb_to_hex(med_rgb),
                "rgb": [int(med_rgb[0]), int(med_rgb[1]), int(med_rgb[2])],
                "oklch": {"L": round(L, 4), "C": round(C, 4), "H": round(H, 1)},
                "value_step": value_step(L),
                "value_label": value_label(L),
                "chroma_label": chroma_label(C),
                "area_pct": round(area / total_valid * 100.0, 1),
                "region_count": 0,
            }
        )

    sorted_color_map = remap[color_idx_map]
    sorted_color_map[~valid_mask] = 0
    palette_rgb = (
        np.stack(palette_rgb_list, axis=0).astype(np.uint8)
        if palette_rgb_list
        else np.zeros((0, 3), dtype=np.uint8)
    )

    # Extract connected regions + Pole-of-Inaccessibility (EDT peak)
    region_id_map = np.zeros((h, w), dtype=np.int32)
    regions: list[dict[str, Any]] = []
    next_rid = 1

    for c_idx in range(1, len(palette_meta) + 1):
        mask_c = (sorted_color_map == c_idx).astype(np.uint8)
        n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(mask_c, connectivity=4)
        palette_meta[c_idx - 1]["region_count"] = max(0, n_cc - 1)
        for i in range(1, n_cc):
            area = int(stats[i, cv2.CC_STAT_AREA])
            x = int(stats[i, cv2.CC_STAT_LEFT])
            y = int(stats[i, cv2.CC_STAT_TOP])
            bw = int(stats[i, cv2.CC_STAT_WIDTH])
            bh = int(stats[i, cv2.CC_STAT_HEIGHT])

            sub_bool = labels[y : y + bh, x : x + bw] == i
            region_id_map[y : y + bh, x : x + bw][sub_bool] = next_rid

            # Pole of Inaccessibility via Euclidean Distance Transform inside padded bbox
            padded = np.pad(sub_bool, 1, mode="constant", constant_values=False)
            edt = distance_transform_edt(padded)[1:-1, 1:-1]
            # Slightly prefer keeping labels off direct ink lines if an interior spot exists
            if line_barrier is not None:
                sub_line = line_barrier[y : y + bh, x : x + bw]
                score = edt * (1.0 - 0.35 * sub_line)
            else:
                score = edt
            peak_flat = int(np.argmax(score))
            py, px = divmod(peak_flat, bw)
            radius = float(edt[py, px])

            regions.append(
                {
                    "id": next_rid,
                    "color_index": c_idx,
                    "area_px": area,
                    "area_pct": round(area / total_valid * 100.0, 2),
                    "label_x": int(x + px),
                    "label_y": int(y + py),
                    "label_radius": round(radius, 1),
                    "bbox": [x, y, x + bw, y + bh],
                }
            )
            next_rid += 1

    metrics = compute_pbn_metrics(
        orig_rgb=orig_rgb,
        orig_lab=orig_lab,
        color_idx_map=sorted_color_map,
        regions=regions,
        palette_rgb=palette_rgb,
        valid_mask=valid_mask,
        line_barrier=line_barrier,
    )

    return PbnResult(
        engine=engine_name,
        width=w,
        height=h,
        elapsed_ms=elapsed_ms,
        color_idx_map=sorted_color_map,
        region_id_map=region_id_map,
        palette=palette_meta,
        regions=regions,
        palette_rgb=palette_rgb,
        metrics=metrics,
    )


def compute_pbn_metrics(
    *,
    orig_rgb: np.ndarray,
    orig_lab: np.ndarray,
    color_idx_map: np.ndarray,
    regions: list[dict[str, Any]],
    palette_rgb: np.ndarray,
    valid_mask: np.ndarray,
    line_barrier: np.ndarray | None,
) -> dict[str, Any]:
    """Compute quantitative painterly fidelity, simplicity, and line-alignment metrics."""
    h, w = color_idx_map.shape
    recon_rgb = np.full((h, w, 3), 255, dtype=np.uint8)
    if len(palette_rgb) > 0:
        lut = np.vstack([np.array([[255, 255, 255]], dtype=np.uint8), palette_rgb])
        recon_rgb = lut[color_idx_map]

    recon_lab = srgb_to_oklab(recon_rgb)
    valid = valid_mask & (color_idx_map > 0)
    if not valid.any():
        return {
            "mean_oklab_de": 1.0,
            "p90_oklab_de": 1.0,
            "value_corr": 0.0,
            "chroma_retention": 0.0,
            "p95_chroma_retention": 0.0,
            "vibrant_de": 1.0,
            "vibrant_hue_recall": 0.0,
            "restrained_de": 1.0,
            "restrained_chroma_retention": 0.0,
            "restrained_hue_accuracy": 0.0,
            "max_chroma_ratio": 0.0,
            "region_count": 0,
            "labeled_count": 0,
            "top85_region_count": 0,
            "line_alignment_pct": 0.0,
        }

    diff = orig_lab[valid] - recon_lab[valid]
    de = np.sqrt(np.sum(diff * diff, axis=-1))

    oL = orig_lab[valid, 0]
    rL = recon_lab[valid, 0]
    if float(oL.std()) > 1e-5 and float(rL.std()) > 1e-5:
        v_corr = float(np.corrcoef(oL, rL)[0, 1])
    else:
        v_corr = 1.0

    oC = np.hypot(orig_lab[valid, 1], orig_lab[valid, 2])
    rC = np.hypot(recon_lab[valid, 1], recon_lab[valid, 2])
    chroma_ret = float(np.percentile(rC, 90) / (np.percentile(oC, 90) + 1e-5))
    p95_chroma_ret = float(np.percentile(rC, 95) / (np.percentile(oC, 95) + 1e-5))

    # Vibrancy fidelity specifically on the top 15% highest-chroma focal pixels
    c_p85 = float(np.percentile(oC, 85))
    vib_top = oC >= c_p85
    vibrant_de = float(de[vib_top].mean()) if vib_top.any() else float(de.mean())

    # Vibrant hue family recall: check every significant vibrant family (C >= 0.075, >= 1.0% area)
    # across 8 hue sectors x 2 value bands (Light L>=0.62, MidDark L<0.62)
    pal_lab = srgb_to_oklab(palette_rgb) if len(palette_rgb) > 0 else np.zeros((0, 3), dtype=np.float32)
    pal_C = np.hypot(pal_lab[:, 1], pal_lab[:, 2]) if len(pal_lab) > 0 else np.zeros(0, dtype=np.float32)
    orig_p99_c = float(np.percentile(oC, 99)) + 1e-5
    max_chroma_ratio = float((pal_C.max() if len(pal_C) else 0.0) / orig_p99_c)

    oH = (np.degrees(np.arctan2(orig_lab[valid, 2], orig_lab[valid, 1])) + 360.0) % 360.0
    rH = (np.degrees(np.arctan2(recon_lab[valid, 2], recon_lab[valid, 1])) + 360.0) % 360.0
    o_pts = orig_lab[valid]

    # Non-vibrant / restrained coloured-grey fidelity (0.024 <= oC < 0.075):
    # ensures cool slate-blue walls, overcast skies, and warm canopies keep their authentic
    # temperature & subtle chroma rather than collapsing into dead neutral grey!
    rest_band = (oC >= 0.024) & (oC < 0.075)
    restrained_de = float(de[rest_band].mean()) if rest_band.any() else float(de.mean())
    restrained_chroma_ret = (
        float(np.median(rC[rest_band]) / (np.median(oC[rest_band]) + 1e-5))
        if rest_band.any()
        else 1.0
    )
    rest_hue_band = (oC >= 0.030) & (oC < 0.075)
    if rest_hue_band.any():
        dh = np.abs(((oH[rest_hue_band] - rH[rest_hue_band] + 180.0) % 360.0) - 180.0)
        rest_ok = (rC[rest_hue_band] >= oC[rest_hue_band] * 0.50) & (dh <= 50.0)
        restrained_hue_accuracy = float(rest_ok.mean())
    else:
        restrained_hue_accuracy = 1.0

    vib_mask = oC >= 0.075
    fam_total = 0
    fam_matched = 0
    for hb in range(0, 360, 45):
        for is_light in (True, False):
            vcond = (oL >= 0.62) if is_light else (oL < 0.62)
            fm = vib_mask & vcond & (oH >= hb) & (oH < hb + 45)
            if float(fm.mean()) < 0.01:
                continue
            fam_total += 1
            fam_med = np.median(o_pts[fm], axis=0)
            fam_c = float(math.hypot(float(fam_med[1]), float(fam_med[2])))
            if len(pal_lab) > 0:
                dists = np.sqrt(np.sum((pal_lab - fam_med[None, :]) ** 2, axis=1))
                # Matched if any palette swatch is close in OKLab AND retains >= 68% of family chroma
                ok = (dists <= 0.095) & (pal_C >= fam_c * 0.68)
                if bool(ok.any()):
                    fam_matched += 1
    vibrant_hue_recall = float(fam_matched / fam_total) if fam_total > 0 else 1.0

    # Count how few big regions account for 85% of the painted area
    areas = sorted((r["area_px"] for r in regions), reverse=True)
    tot_area = max(1, sum(areas))
    cum = 0
    top85 = 0
    for a in areas:
        cum += a
        top85 += 1
        if cum >= 0.85 * tot_area:
            break

    labeled_count = sum(1 for r in regions if r["label_radius"] >= 7.0)

    # Line alignment: % of strong user line pixels within 3px of a PBN colour boundary
    line_align = 0.0
    if line_barrier is not None:
        ink = (line_barrier >= 0.5) & valid_mask
        if ink.any():
            # Boundary between different colour indices
            bnd = np.zeros((h, w), dtype=bool)
            bnd[:-1, :] |= color_idx_map[:-1, :] != color_idx_map[1:, :]
            bnd[:, :-1] |= color_idx_map[:, :-1] != color_idx_map[:, 1:]
            bnd_dil = cv2.dilate(bnd.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 0
            line_align = float((ink & bnd_dil).sum() / ink.sum() * 100.0)

    return {
        "mean_oklab_de": round(float(de.mean()), 4),
        "p90_oklab_de": round(float(np.percentile(de, 90)), 4),
        "value_corr": round(v_corr, 4),
        "chroma_retention": round(chroma_ret, 3),
        "p95_chroma_retention": round(p95_chroma_ret, 3),
        "vibrant_de": round(vibrant_de, 4),
        "vibrant_hue_recall": round(vibrant_hue_recall, 3),
        "restrained_de": round(restrained_de, 4),
        "restrained_chroma_retention": round(restrained_chroma_ret, 3),
        "restrained_hue_accuracy": round(restrained_hue_accuracy, 3),
        "max_chroma_ratio": round(max_chroma_ratio, 3),
        "region_count": len(regions),
        "labeled_count": labeled_count,
        "top85_region_count": top85,
        "line_alignment_pct": round(line_align, 1),
    }


# ----- Image & JSON Serializers -----


def _pil_to_png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def encode_label_map_png(region_id_map: np.ndarray, color_idx_map: np.ndarray) -> bytes:
    """Lossless RGB PNG encoding (R=rid_lo, G=rid_hi, B=color_idx) for instant browser hover."""
    r = (region_id_map & 255).astype(np.uint8)
    g = ((region_id_map >> 8) & 255).astype(np.uint8)
    b = color_idx_map.astype(np.uint8)
    rgb = np.stack([r, g, b], axis=-1)
    return _pil_to_png_bytes(Image.fromarray(rgb, mode="RGB"))


def render_painted_preview_png(
    color_idx_map: np.ndarray, palette_rgb: np.ndarray
) -> bytes:
    """Render pure, borderless flat-painted colour masses (no lines visible by default)."""
    h, w = color_idx_map.shape
    if len(palette_rgb) == 0:
        canvas = np.full((h, w, 3), 255, dtype=np.uint8)
    else:
        lut = np.vstack([np.array([[255, 255, 255]], dtype=np.uint8), palette_rgb])
        canvas = lut[color_idx_map]
    return _pil_to_png_bytes(Image.fromarray(canvas, mode="RGB"))


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in (
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/SFNS.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        try:
            return ImageFont.truetype(path, size=size)
        except OSError:
            continue
    return ImageFont.load_default()


def render_numbered_sheet_png(
    color_idx_map: np.ndarray,
    regions: list[dict[str, Any]],
    *,
    show_borders: bool = True,
    border_gray: int = 195,
    number_gray: int = 105,
    min_label_radius: float = 7.0,
) -> bytes:
    """Render clean grayscale printable PBN sheet with Pole-of-Inaccessibility numbers."""
    h, w = color_idx_map.shape
    sheet = np.full((h, w), 255, dtype=np.uint8)

    if show_borders:
        bnd = np.zeros((h, w), dtype=bool)
        bnd[:-1, :] |= color_idx_map[:-1, :] != color_idx_map[1:, :]
        bnd[:, :-1] |= color_idx_map[:, :-1] != color_idx_map[:, 1:]
        sheet[bnd] = border_gray

    img = Image.fromarray(sheet, mode="L")
    draw = ImageDraw.Draw(img)
    font_cache: dict[int, Any] = {}

    for reg in regions:
        rad = float(reg["label_radius"])
        if rad < min_label_radius:
            continue
        fsize = int(max(9, min(20, round(rad * 0.72))))
        font = font_cache.get(fsize)
        if font is None:
            font = _load_font(fsize)
            font_cache[fsize] = font
        text = str(reg["color_index"])
        cx, cy = int(reg["label_x"]), int(reg["label_y"])
        bbox = draw.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        draw.text((cx - tw / 2 - bbox[0], cy - th / 2 - bbox[1]), text, fill=number_gray, font=font)

    return _pil_to_png_bytes(img)


def serialize_pbn_result(result: PbnResult) -> dict[str, Any]:
    """Serialize PbnResult into the API JSON payload."""
    label_png = encode_label_map_png(result.region_id_map, result.color_idx_map)
    painted_png = render_painted_preview_png(result.color_idx_map, result.palette_rgb)
    sheet_png = render_numbered_sheet_png(result.color_idx_map, result.regions, show_borders=True)
    return {
        "engine": result.engine,
        "width": result.width,
        "height": result.height,
        "elapsed_ms": result.elapsed_ms,
        "region_count": len(result.regions),
        "labeled_count": result.metrics["labeled_count"],
        "palette": result.palette,
        "regions": result.regions,
        "metrics": result.metrics,
        "label_map_png_b64": base64.b64encode(label_png).decode("ascii"),
        "painted_preview_png_b64": base64.b64encode(painted_png).decode("ascii"),
        "numbered_sheet_png_b64": base64.b64encode(sheet_png).decode("ascii"),
    }
