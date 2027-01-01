"""
Paint-by-Numbers Engine — Vibrancy Branch B (exp/pbn-vib-gamut-extrema):
Painter's Hue-Value Wheel Gamut-Extrema Palette + OKLab SLIC/Ward RAG + Vibrant Accent Rescue.

Unlike Branch A (explicit 60/40 Main-vs-Spark budget split), Branch B avoids K-Means
centroid grey-collapse mathematically via a painter's colour wheel + farthest-point gamut
sampling + coherent vibrant pixel rescue:
  1. Decompose the painting into big sculptural forms with chroma-aware OKLab SLIC +
     Edge-Guided Ward RAG (same ~200ms core).
  2. Bin clean original pixels into a Painter's Colour Wheel:
       - Neutral column (C < 0.032) x 4 value bands (Deep Dark / Dark Mid / Light Mid / High Light)
       - 12 Hue sectors (30 deg each) x 3 value bands (Dark / Mid / Light)
     Each populated bin stores its true un-muddied paint colour (median L/Hue, p75 Chroma).
  3. Select K swatches via Area-Tempered Farthest-Point Gamut Sampling in OKLab:
       - Automatically spans dark -> light values AND hits the extreme vibrant corners of the
         painting's gamut (sunlit pink, cold winter blue, deep terracotta, vivid olive/gold)
         without wasting 3-4 slots on near-identical sky blues or dull greys!
  4. Assign RAG forms to their closest gamut swatch, THEN run a clean Vibrant Accent Rescue
     pass that promotes coherent high-chroma patches peeking through branches (e.g., pink wall
     behind winter twigs, narrow pink centre building) to their matching vibrant swatch.
  5. Spark-protected facet cleanup + clean-core swatch calibration (`chroma_percentile=76`).
"""

from __future__ import annotations

import heapq
import math
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from scipy.ndimage import distance_transform_edt
from skimage.segmentation import slic

from backend.line_drawing_engine import get_line_drawing_engine
from backend.pbn_common import (
    PbnResult,
    build_valid_mask,
    decode_line_drawing_barrier,
    finalize_pbn_result,
    majority_smooth_labels,
    reduce_small_facets,
    srgb_to_oklab,
)

ENGINE_NAME = "rag-gamut-extrema"


def _build_chroma_aware_rag_and_merge(
    sp_labels: np.ndarray,
    lab_img: np.ndarray,
    orig_lab: np.ndarray,
    line_barrier: np.ndarray,
    valid_mask: np.ndarray,
    target_forms: int,
) -> tuple[np.ndarray, list[int], np.ndarray, np.ndarray]:
    """Build Edge + Chroma-Barrier RAG over OKLab superpixels and merge bottom-up via Ward cost."""
    max_sp = int(sp_labels.max())
    flat_sp = sp_labels[valid_mask]
    flat_lab = lab_img[valid_mask]

    counts = np.bincount(flat_sp, minlength=max_sp + 1).astype(np.float64)
    sum_L = np.bincount(flat_sp, weights=flat_lab[:, 0], minlength=max_sp + 1)
    sum_a = np.bincount(flat_sp, weights=flat_lab[:, 1], minlength=max_sp + 1)
    sum_b = np.bincount(flat_sp, weights=flat_lab[:, 2], minlength=max_sp + 1)

    edge_len: dict[tuple[int, int], int] = defaultdict(int)
    edge_bar: dict[tuple[int, int], float] = defaultdict(float)

    def _accum_pairs(a_arr: np.ndarray, b_arr: np.ndarray, bar_arr: np.ndarray, m_arr: np.ndarray) -> None:
        diff = m_arr & (a_arr != b_arr)
        if not diff.any():
            return
        u = a_arr[diff]
        v = b_arr[diff]
        lo = np.minimum(u, v)
        hi = np.maximum(u, v)
        bars = bar_arr[diff]
        keys = lo.astype(np.int64) * (max_sp + 1) + hi.astype(np.int64)
        uniq_k, inv, cnts = np.unique(keys, return_inverse=True, return_counts=True)
        bar_sums = np.bincount(inv, weights=bars, minlength=len(uniq_k))
        for k_val, cnt, bsum in zip(uniq_k, cnts, bar_sums):
            pair = (int(k_val // (max_sp + 1)), int(k_val % (max_sp + 1)))
            edge_len[pair] += int(cnt)
            edge_bar[pair] += float(bsum)

    bar_dil = cv2.dilate(line_barrier.astype(np.float32), np.ones((3, 3), np.uint8))
    _accum_pairs(
        sp_labels[:, :-1],
        sp_labels[:, 1:],
        np.maximum(bar_dil[:, :-1], bar_dil[:, 1:]),
        valid_mask[:, :-1] & valid_mask[:, 1:],
    )
    _accum_pairs(
        sp_labels[:-1, :],
        sp_labels[1:, :],
        np.maximum(bar_dil[:-1, :], bar_dil[1:, :]),
        valid_mask[:-1, :] & valid_mask[1:, :],
    )

    active = {int(i) for i in np.where(counts > 0)[0]}
    parent = {i: i for i in active}
    node_area = {i: float(counts[i]) for i in active}
    node_sum = {i: np.array([sum_L[i], sum_a[i], sum_b[i]], dtype=np.float64) for i in active}
    adj: dict[int, dict[int, list[float]]] = {i: {} for i in active}

    for (u, v), ln in edge_len.items():
        if u in active and v in active:
            bs = edge_bar[(u, v)]
            adj[u][v] = [float(ln), float(bs)]
            adj[v][u] = [float(ln), float(bs)]

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def merge_cost(u: int, v: int) -> float:
        au, av = node_area[u], node_area[v]
        mu, mv = node_sum[u] / au, node_sum[v] / av
        dL = mu[0] - mv[0]
        da = mu[1] - mv[1]
        db = mu[2] - mv[2]
        color_d2 = dL * dL + 4.2 * (da * da + db * db)
        cu = math.hypot(mu[1], mu[2])
        cv_ = math.hypot(mv[1], mv[2])
        chroma_barrier = 1.0 + 26.0 * ((cu - cv_) ** 2)
        ward = (au * av) / (au + av)
        ln, bs = adj[u][v]
        bar_factor = 1.0 + 2.6 * (bs / max(1.0, ln))
        return float(ward * (color_d2 + 1e-5) * chroma_barrier * bar_factor)

    heap: list[tuple[float, int, int]] = []
    for u in active:
        for v in adj[u]:
            if u < v:
                heapq.heappush(heap, (merge_cost(u, v), u, v))

    alive = set(active)
    alive_count = len(alive)

    while alive_count > target_forms and heap:
        cost, u, v = heapq.heappop(heap)
        if u not in alive or v not in alive or v not in adj[u]:
            continue
        cur_cost = merge_cost(u, v)
        if abs(cur_cost - cost) > 1e-6 * max(1.0, cur_cost):
            heapq.heappush(heap, (cur_cost, u, v))
            continue

        if node_area[u] < node_area[v]:
            u, v = v, u
        parent[v] = u
        alive.remove(v)
        alive_count -= 1
        node_area[u] += node_area[v]
        node_sum[u] += node_sum[v]

        del adj[u][v]
        for nb, (ln, bs) in list(adj[v].items()):
            if nb == u:
                continue
            adj[nb].pop(v, None)
            if nb in adj[u]:
                adj[u][nb][0] += ln
                adj[u][nb][1] += bs
                adj[nb][u][0] += ln
                adj[nb][u][1] += bs
            else:
                adj[u][nb] = [ln, bs]
                adj[nb][u] = [ln, bs]
        del adj[v]

        for nb in adj[u]:
            heapq.heappush(heap, (merge_cost(u, nb), min(u, nb), max(u, nb)))

    surviving = sorted(alive)
    sp_to_form = np.zeros(max_sp + 1, dtype=np.int32)
    root_to_fid = {root: idx for idx, root in enumerate(surviving, start=1)}
    for sp_id in active:
        sp_to_form[sp_id] = root_to_fid[find(sp_id)]

    form_map = sp_to_form[sp_labels]
    form_map[~valid_mask] = 0

    # Chroma-weighted form representation prevents twigs/mortar from dragging forms to grey
    n_forms = len(surviving)
    flat_fm = form_map[valid_mask]
    flat_orig = orig_lab[valid_mask]
    flat_c = np.hypot(flat_orig[:, 1], flat_orig[:, 2])
    pix_w = 1.0 + 16.0 * (flat_c ** 2)

    f_area = np.bincount(flat_fm, minlength=n_forms + 1).astype(np.float64)
    f_wsum = np.bincount(flat_fm, weights=pix_w, minlength=n_forms + 1) + 1e-8
    f_L = np.bincount(flat_fm, weights=flat_orig[:, 0] * pix_w, minlength=n_forms + 1) / f_wsum
    f_a = np.bincount(flat_fm, weights=flat_orig[:, 1] * pix_w, minlength=n_forms + 1) / f_wsum
    f_b = np.bincount(flat_fm, weights=flat_orig[:, 2] * pix_w, minlength=n_forms + 1) / f_wsum

    form_areas = f_area[1:]
    form_labs = np.stack([f_L[1:], f_a[1:], f_b[1:]], axis=-1).astype(np.float32)
    return form_map, list(range(1, n_forms + 1)), form_labs, form_areas


def _select_gamut_wheel_palette(
    orig_lab: np.ndarray,
    valid_mask: np.ndarray,
    num_colors: int,
) -> np.ndarray:
    """
    Build a 3-Ring Painter's Colour Wheel from clean original pixels:
      - Ring 1 (True neutrals, C < 0.012) x 3 value bands
      - Ring 2 (Restrained / coloured greys, 0.012 <= C < 0.058) x 6 temperature sectors x 3 value bands
      - Ring 3 (Vibrant accents, C >= 0.058) x 12 hue sectors x 3 value bands

    Selects K distinct mixes via Weighted Facility-Location Gain with a per-hue-family budget cap,
    so BOTH large restrained coloured-grey masses (cool slate-blue shadows, warm canopies, skies)
    AND vibrant ~10% focal accents (sunlit pink, cold blue, deep terracotta) are accurately kept!
    """
    pts = orig_lab[valid_mask]
    n_tot = len(pts)
    if n_tot == 0:
        return np.zeros((0, 3), dtype=np.float32)

    # Subsample cleanly to ~24,000 pixels for fast (<15ms) wheel binning
    step = max(1, n_tot // 24000)
    s = pts[::step]
    L = s[:, 0]
    a = s[:, 1]
    b = s[:, 2]
    C = np.hypot(a, b)
    H = (np.degrees(np.arctan2(b, a)) + 360.0) % 360.0
    n_s = float(len(s))

    # Keep <=16 behaviour identical; refine wheel granularity when user requests 17..30 mixes
    fine_t = max(0.0, min(1.0, (num_colors - 16) / 14.0))
    share_scale = 1.0 - 0.55 * fine_t
    high_res_wheel = num_colors > 20

    bins: list[dict[str, Any]] = []

    def _add_bin(mask: np.ndarray, ring: str) -> None:
        cnt = int(mask.sum())
        share = cnt / n_s
        base_min = 0.008 if ring == "neutral" else (0.007 if ring == "restrained" else 0.0045)
        min_share = base_min * share_scale
        min_cnt = 10 if high_res_wheel else 14
        if cnt < min_cnt or share < min_share:
            return
        bp = s[mask]
        bc = C[mask]
        L_med = float(np.median(bp[:, 0]))
        if ring == "neutral":
            rep = np.median(bp, axis=0).astype(np.float32)
        else:
            # Restrained uses gentle p60 chroma so subtle blues/greys stay authentic;
            # vibrant uses p75 chroma so sunlit accents keep un-muddied punch
            pct = 60.0 if ring == "restrained" else 75.0
            c_hi = float(np.percentile(bc, pct))
            w = np.maximum(bc, 1e-4)
            ma = float(np.sum(bp[:, 1] * w) / np.sum(w))
            mb = float(np.sum(bp[:, 2] * w) / np.sum(w))
            hn = math.hypot(ma, mb) + 1e-6
            rep = np.array([L_med, ma / hn * c_hi, mb / hn * c_hi], dtype=np.float32)
        bins.append(
            {
                "lab": rep,
                "share": share,
                "chroma": float(math.hypot(float(rep[1]), float(rep[2]))),
                "L": float(rep[0]),
                "H": float((math.degrees(math.atan2(float(rep[2]), float(rep[1]))) + 360.0) % 360.0),
                "ring": ring,
            }
        )

    # Ring 1: True achromatic neutrals (C < 0.012)
    r1 = C < 0.012
    r1_bands = (
        ((0.0, 0.28), (0.28, 0.50), (0.50, 0.72), (0.72, 1.01))
        if high_res_wheel
        else ((0.0, 0.36), (0.36, 0.66), (0.66, 1.01))
    )
    for lo_L, hi_L in r1_bands:
        _add_bin(r1 & (L >= lo_L) & (L < hi_L), "neutral")

    # Ring 2: Restrained / coloured greys (0.012 <= C < 0.058)
    # Separating cool slate-blue/violet from warm ochre/umber prevents them cancelling to dead grey!
    r2 = (C >= 0.012) & (C < 0.058)
    r2_bands = (
        ((0.0, 0.34), (0.34, 0.54), (0.54, 0.73), (0.73, 1.01))
        if high_res_wheel
        else ((0.0, 0.42), (0.42, 0.67), (0.67, 1.01))
    )
    r2_step = 30 if high_res_wheel else 60
    r2_starts = range(0, 360, 30) if high_res_wheel else (330, 30, 90, 150, 210, 270)
    for h0 in r2_starts:
        h1 = (h0 + r2_step) % 360
        hm = r2 & ((H >= h0) | (H < h1) if h0 > h1 else (H >= h0) & (H < h1))
        if not hm.any():
            continue
        for lo_L, hi_L in r2_bands:
            _add_bin(hm & (L >= lo_L) & (L < hi_L), "restrained")

    # Ring 3: Vibrant chromatic (C >= 0.058) x 12 hue sectors (30 deg)
    r3 = C >= 0.058
    r3_bands = (
        ((0.0, 0.38), (0.38, 0.56), (0.56, 0.74), (0.74, 1.01))
        if high_res_wheel
        else ((0.0, 0.46), (0.46, 0.69), (0.69, 1.01))
    )
    for h0 in range(0, 360, 30):
        hm = r3 & (H >= h0) & (H < h0 + 30)
        if not hm.any():
            continue
        for lo_L, hi_L in r3_bands:
            _add_bin(hm & (L >= lo_L) & (L < hi_L), "vibrant")

    if len(bins) <= num_colors:
        return np.stack([bn["lab"] for bn in bins], axis=0).astype(np.float32)

    b_labs = np.stack([bn["lab"] for bn in bins], axis=0)
    b_shares = np.array([bn["share"] for bn in bins], dtype=np.float64)
    b_chromas = np.array([bn["chroma"] for bn in bins], dtype=np.float64)
    b_L = np.array([bn["L"] for bn in bins], dtype=np.float64)
    b_H = np.array([bn["H"] for bn in bins], dtype=np.float64)

    # Strong chromaticity weighting so cool blue-grey != warm brown-grey of identical value
    scale = np.array([1.0, math.sqrt(3.8), math.sqrt(3.8)], dtype=np.float32)
    b_s = b_labs * scale[None, :]
    d_mat = np.sqrt(np.sum((b_s[:, None, :] - b_s[None, :, :]) ** 2, axis=2)).astype(np.float64)
    raw_d = np.sqrt(np.sum((b_labs[:, None, :] - b_labs[None, :, :]) ** 2, axis=2)).astype(np.float64)

    dh_mat = np.abs(((b_H[:, None] - b_H[None, :] + 180.0) % 360.0) - 180.0)
    dL_mat = np.abs(b_L[:, None] - b_L[None, :])
    dC_mat = np.abs(b_chromas[:, None] - b_chromas[None, :])

    # Painterly importance weight: balances big restrained forms AND vibrant focal colours
    b_weights = np.power(np.maximum(b_shares, 1e-4), 0.56) * (1.0 + 4.5 * b_chromas)

    chosen: list[int] = []
    # Seed 1: Deepest substantial dark anchor (value floor)
    dark_cands = [i for i in range(len(bins)) if b_L[i] < 0.36 and b_shares[i] >= 0.010]
    if dark_cands:
        chosen.append(min(dark_cands, key=lambda i: b_L[i]))

    cur_d = d_mat[:, chosen].min(axis=1) if chosen else np.full(len(bins), 10.0, dtype=np.float64)
    cur_raw_d = raw_d[:, chosen].min(axis=1) if chosen else np.full(len(bins), 10.0, dtype=np.float64)
    min_sep = 0.13 - 0.045 * fine_t
    min_raw_sep = 0.075 - 0.030 * fine_t
    hue_family_cap = 2 if num_colors <= 18 else (3 if num_colors <= 24 else 4)

    # Facility-Location Greedy Selection: each added swatch maximizes total weighted error reduction
    # across all bins while enforcing distinct-mix spacing and per-hue-family diversity!
    while len(chosen) < num_colors:
        improv = np.maximum(0.0, cur_d[:, None] - d_mat)
        gains = (b_weights[:, None] * improv).sum(axis=0)
        gains[chosen] = -1.0

        if chosen:
            too_close = (cur_d < min_sep) | (cur_raw_d < min_raw_sep)
            penalty = np.ones(len(bins), dtype=np.float64)

            for i in range(len(bins)):
                if b_chromas[i] < 0.016:
                    continue
                same_hue_chosen = [
                    c for c in chosen
                    if b_chromas[c] >= 0.016 and dh_mat[i, c] < 36.0
                ]
                if not same_hue_chosen:
                    continue
                min_dL = min(dL_mat[i, c] for c in same_hue_chosen)
                min_dC = min(dC_mat[i, c] for c in same_hue_chosen)
                if len(same_hue_chosen) >= hue_family_cap:
                    penalty[i] = 0.03
                elif min_dL < (0.12 - 0.04 * fine_t) and min_dC < (0.055 - 0.02 * fine_t):
                    too_close[i] = True
                elif min_dL < 0.10:
                    penalty[i] = 0.40
                else:
                    penalty[i] = 0.65

            gains *= penalty
            if not bool(np.all(too_close | (gains <= 0.0))):
                gains[too_close] = -1.0
            else:
                gains[too_close] *= 0.02

        nxt = int(np.argmax(gains))
        if gains[nxt] <= 0.0:
            break
        chosen.append(nxt)
        cur_d = np.minimum(cur_d, d_mat[:, nxt])
        cur_raw_d = np.minimum(cur_raw_d, raw_d[:, nxt])

    return b_labs[chosen].astype(np.float32)


def _rescue_vibrant_patches(
    color_map: np.ndarray,
    orig_lab: np.ndarray,
    centers_lab: np.ndarray,
    valid_mask: np.ndarray,
    min_patch_px: int,
) -> np.ndarray:
    """
    Rescue coherent high-chroma focal areas that were blurred into a dull neighbour form
    (e.g., glowing pink wall peeking between winter branches, or narrow pink centre terrace).
    """
    if len(centers_lab) == 0:
        return color_map

    c_chromas = np.hypot(centers_lab[:, 1], centers_lab[:, 2])
    vib_swatch_idxs = np.where(c_chromas >= 0.058)[0]
    if len(vib_swatch_idxs) == 0:
        return color_map

    h, w = color_map.shape
    orig_c = np.hypot(orig_lab[..., 1], orig_lab[..., 2])
    # Only inspect genuinely vibrant original pixels
    cand_pix = valid_mask & (orig_c >= 0.068)
    if not cand_pix.any():
        return color_map

    scale = np.array([1.0, math.sqrt(3.2), math.sqrt(3.2)], dtype=np.float32)
    cen_s = centers_lab * scale[None, :]
    vib_cen_s = cen_s[vib_swatch_idxs]

    ys, xs = np.where(cand_pix)
    pts_s = orig_lab[ys, xs] * scale[None, :]
    cur_c = color_map[ys, xs].astype(np.int32) - 1
    valid_cur = cur_c >= 0

    # Distance to currently assigned swatch vs closest vibrant swatch
    cur_cen_s = cen_s[np.clip(cur_c, 0, len(cen_s) - 1)]
    d_cur = np.sqrt(np.sum((pts_s - cur_cen_s) ** 2, axis=1))

    d_vib_mat = np.sqrt(np.sum((pts_s[:, None, :] - vib_cen_s[None, :, :]) ** 2, axis=2))
    best_vib_local = np.argmin(d_vib_mat, axis=1)
    d_vib = d_vib_mat[np.arange(len(ys)), best_vib_local]
    best_vib_global = vib_swatch_idxs[best_vib_local] + 1

    # Promote pixels where the vibrant swatch is a dramatically truer match (by >= 0.048)
    improve = valid_cur & (best_vib_global != (cur_c + 1)) & ((d_cur - d_vib) >= 0.048)
    if not improve.any():
        return color_map

    out = color_map.copy()
    open_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    for sw_id in (vib_swatch_idxs + 1):
        sel = improve & (best_vib_global == sw_id)
        if not sel.any():
            continue
        mask = np.zeros((h, w), dtype=np.uint8)
        mask[ys[sel], xs[sel]] = 255
        # Remove isolated 1-2px noise; keep only coherent brush-sized vibrant strokes!
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, open_k)
        n_cc, cc_lbl, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=4)
        for i in range(1, n_cc):
            if int(stats[i, cv2.CC_STAT_AREA]) >= min_patch_px:
                out[cc_lbl == i] = int(sw_id)
    return out


def _rescue_contrast_details(
    color_map: np.ndarray,
    orig_lab: np.ndarray,
    centers_lab: np.ndarray,
    valid_mask: np.ndarray,
    *,
    min_patch_px: int,
    improve_margin: float,
    min_radius_px: float = 1.3,
) -> np.ndarray:
    """
    At detailed settings (low simplicity), rescue compact high-contrast shapes
    (e.g., upper-story windows, mullions, dark/light openings on brick facades) where
    another palette swatch fits the original pixels substantially better than the current form.

    Evaluates connected-component coherence on the combined contrasting-detail mask so bi-tone
    windows (e.g., pale upper pane + dark lower sash) count as one coherent window rather than
    getting rejected as two tiny halves, while strictly filtering 1px twig hairlines.
    """
    if len(centers_lab) == 0:
        return color_map

    h, w = color_map.shape
    ys, xs = np.where(valid_mask & (color_map > 0))
    if len(ys) == 0:
        return color_map

    scale = np.array([1.15, math.sqrt(2.8), math.sqrt(2.8)], dtype=np.float32)
    cen_s = centers_lab * scale[None, :]
    pts_s = orig_lab[ys, xs] * scale[None, :]
    cur_c = color_map[ys, xs].astype(np.int32) - 1

    cur_cen_s = cen_s[np.clip(cur_c, 0, len(cen_s) - 1)]
    d_cur = np.sqrt(np.sum((pts_s - cur_cen_s) ** 2, axis=1))

    # Fast pre-filter: only inspect pixels with a strong contrast mismatch right now
    bad = d_cur >= (improve_margin + 0.045)
    if not bad.any():
        return color_map

    ys_b = ys[bad]
    xs_b = xs[bad]
    pts_b = pts_s[bad]
    d_cur_b = d_cur[bad]
    cur_c_b = cur_c[bad]

    d_mat = np.sqrt(np.sum((pts_b[:, None, :] - cen_s[None, :, :]) ** 2, axis=2))
    best_idx = np.argmin(d_mat, axis=1)
    d_best = d_mat[np.arange(len(ys_b)), best_idx]

    improve = (best_idx != cur_c_b) & ((d_cur_b - d_best) >= improve_margin)
    if not improve.any():
        return color_map

    out = color_map.copy()
    best_map = np.zeros((h, w), dtype=np.uint8)
    best_map[ys_b[improve], xs_b[improve]] = (best_idx[improve] + 1).astype(np.uint8)

    # Symmetric 3x3 cross open removes 1px twig noise without shifting coordinates
    k3 = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
    comb_mask = cv2.morphologyEx((best_map > 0).astype(np.uint8) * 255, cv2.MORPH_OPEN, k3)
    n_cc, cc_lbl, stats, _ = cv2.connectedComponentsWithStats(comb_mask, connectivity=4)

    for i in range(1, n_cc):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area < min_patch_px:
            continue
        x = int(stats[i, cv2.CC_STAT_LEFT])
        y = int(stats[i, cv2.CC_STAT_TOP])
        bw = int(stats[i, cv2.CC_STAT_WIDTH])
        bh = int(stats[i, cv2.CC_STAT_HEIGHT])
        sub = cc_lbl[y : y + bh, x : x + bw] == i
        max_r = float(distance_transform_edt(np.pad(sub, 1, mode="constant", constant_values=False)).max())
        if max_r < min_radius_px:
            continue

        vals = best_map[y : y + bh, x : x + bw][sub]
        vals = vals[vals > 0]
        if len(vals) == 0:
            continue
        uniq, cnts = np.unique(vals, return_counts=True)
        dom = int(uniq[int(np.argmax(cnts))])
        out[y : y + bh, x : x + bw][sub] = dom
    return out


def generate_paint_by_numbers(
    image_bytes: bytes,
    *,
    models_dir: Path,
    line_drawing_bytes: bytes | None = None,
    num_colors: int = 10,
    simplicity: int = 55,
    subject_prompt: str = "",
    on_progress: Any = None,
) -> PbnResult:
    """Run Painter's Gamut-Extrema Hue Wheel + OKLab RAG + Vibrant Rescue PBN extraction."""
    t0 = time.perf_counter()
    num_colors = max(4, min(30, int(num_colors)))
    simplicity = max(0, min(100, int(simplicity)))

    if on_progress:
        on_progress(12, "Extracting edge & subject barriers…")

    ld_engine = get_line_drawing_engine(models_dir)
    rgb, teed_edges_u8, soft_mask = ld_engine.get_cached_context(
        image_bytes, subject_prompt=subject_prompt
    )
    h, w = rgb.shape[:2]
    valid_mask = build_valid_mask(soft_mask, (h, w))

    user_line = decode_line_drawing_barrier(line_drawing_bytes, (h, w))
    teed_norm = teed_edges_u8.astype(np.float32) / 255.0
    if user_line is not None:
        line_guide = np.clip(0.80 * user_line + 0.25 * teed_norm, 0.0, 1.0)
    else:
        line_guide = teed_norm

    if on_progress:
        on_progress(32, "Smoothing brushwork & building OKLab superpixels…")

    # Smooth detail boost for simplicity < 45 (0 at Studio Study 55 / Big Block-In 75)
    detail = max(0.0, (45.0 - simplicity) / 45.0)

    # 1. Detail-aware bilateral smooth (preserves crisp window frames at low simplicity)
    bilat_d = 3 if simplicity <= 20 else 5
    sigma_c = float(7.0 + (simplicity / 100.0) * 29.0)
    sigma_s = float(6.0 + (simplicity / 100.0) * 22.0)
    smooth_rgb = cv2.bilateralFilter(rgb, d=bilat_d, sigmaColor=sigma_c, sigmaSpace=sigma_s)
    smooth_lab = srgb_to_oklab(smooth_rgb)
    orig_lab = srgb_to_oklab(rgb)

    # 2. High-chroma OKLab SLIC superpixels (scales resolution & density cleanly for high detail)
    slic_max_dim = 512.0 + detail * 288.0
    slic_scale = min(1.0, slic_max_dim / float(max(h, w)))
    if slic_scale < 1.0:
        sw, sh = max(32, int(round(w * slic_scale))), max(32, int(round(h * slic_scale)))
        lab_small = cv2.resize(smooth_lab, (sw, sh), interpolation=cv2.INTER_AREA)
    else:
        lab_small = smooth_lab

    slic_input = np.stack(
        [lab_small[..., 0], lab_small[..., 1] * 2.4, lab_small[..., 2] * 2.4], axis=-1
    )
    n_segments = int(round(760 - (simplicity / 100.0) * 260 + (detail ** 1.35) * 1150))
    sp_small = slic(
        slic_input,
        n_segments=n_segments,
        compactness=0.14 if simplicity >= 35 else 0.11,
        sigma=0.5 if simplicity >= 30 else 0.25,
        channel_axis=-1,
        convert2lab=False,
        start_label=1,
        enforce_connectivity=True,
    ).astype(np.int32)

    sp_labels = (
        cv2.resize(sp_small, (w, h), interpolation=cv2.INTER_NEAREST).astype(np.int32)
        if slic_scale < 1.0
        else sp_small
    )

    # 3. Edge + Chroma-Barrier Ward RAG -> coherent painterly forms
    if on_progress:
        on_progress(54, "Grouping painterly main forms…")
    target_forms = max(
        num_colors + 6,
        int(round(155 - (simplicity / 100.0) * 124 + (detail ** 1.3) * 320)),
    )
    form_map, form_ids, form_labs, _ = _build_chroma_aware_rag_and_merge(
        sp_labels, smooth_lab, orig_lab, line_guide, valid_mask, target_forms=target_forms
    )

    if len(form_ids) == 0:
        empty = np.zeros((h, w), dtype=np.uint8)
        return finalize_pbn_result(
            engine_name=ENGINE_NAME,
            orig_rgb=rgb,
            color_idx_map=empty,
            valid_mask=valid_mask,
            line_barrier=user_line,
            elapsed_ms=int(round((time.perf_counter() - t0) * 1000)),
        )

    # 4. Painter's Hue-Value Wheel Gamut-Extrema Palette Selection (directly from clean pixels!)
    if on_progress:
        on_progress(72, f"Selecting {num_colors} distinct colour mixes…")
    centers_lab = _select_gamut_wheel_palette(orig_lab, valid_mask, num_colors)

    # Assign each RAG form to its closest palette swatch using strong chromaticity/temperature fidelity
    scale = np.array([1.0, math.sqrt(3.8), math.sqrt(3.8)], dtype=np.float32)
    pts_s = form_labs * scale[None, :]
    cen_s = centers_lab * scale[None, :]
    d2 = np.sum((pts_s[:, None, :] - cen_s[None, :, :]) ** 2, axis=2)
    assignments = np.argmin(d2, axis=1).astype(np.int32)

    fid_to_color = np.zeros(len(form_ids) + 1, dtype=np.uint8)
    for fid, ci in zip(form_ids, assignments):
        fid_to_color[fid] = int(ci) + 1
    color_map = fid_to_color[form_map]
    color_map[~valid_mask] = 0

    # 5. Coherent Vibrant Accent Rescue + High-Contrast Detail Rescue (windows/openings at low simplicity!)
    if on_progress:
        on_progress(86, "Rescuing vibrant accents & refining edges…")
    total_valid = max(1, int(valid_mask.sum()))
    rescue_min_px = max(28, int(round(total_valid * (0.00018 + 0.0017 * (simplicity / 100.0)))))
    color_map = _rescue_vibrant_patches(
        color_map, orig_lab, centers_lab, valid_mask, min_patch_px=rescue_min_px
    )
    if simplicity <= 35:
        t_det = simplicity / 35.0
        detail_min_px = max(20, int(round(total_valid * (0.000055 + 0.00030 * t_det))))
        detail_margin = 0.072 + 0.045 * t_det
        detail_min_r = 1.25 + 0.55 * t_det
        color_map = _rescue_contrast_details(
            color_map,
            orig_lab,
            centers_lab,
            valid_mask,
            min_patch_px=detail_min_px,
            improve_margin=detail_margin,
            min_radius_px=detail_min_r,
        )

    # 6. Gentle boundary polish + spark & high-contrast protected facet cleanup
    min_area_px = max(18, int(round(total_valid * (0.00007 + 0.0033 * ((simplicity / 100.0) ** 1.55)))))
    if simplicity >= 15:
        color_map = majority_smooth_labels(color_map, valid_mask, radius=2 if simplicity >= 40 else 1)
    color_map = reduce_small_facets(
        color_map,
        centers_lab,
        valid_mask,
        user_line if user_line is not None else teed_norm,
        min_area_px=min_area_px,
        min_radius_px=1.25 + 1.75 * (simplicity / 100.0),
        passes=2,
        spark_chroma_threshold=0.058,
        spark_area_scale=0.38,
        contrast_protect_de=0.14 + 0.12 * (simplicity / 100.0),
        contrast_min_area_px=max(16, int(round(total_valid * (0.000045 + 0.00025 * (simplicity / 100.0))))),
    )

    if on_progress:
        on_progress(95, "Numbering regions & encoding map…")
    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return finalize_pbn_result(
        engine_name=ENGINE_NAME,
        orig_rgb=rgb,
        color_idx_map=color_map,
        valid_mask=valid_mask,
        line_barrier=user_line if user_line is not None else teed_norm,
        elapsed_ms=elapsed_ms,
        chroma_percentile=76.0,
    )
