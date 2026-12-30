"""
Paint-by-Numbers Engine — Approach 2 (Branch: exp/pbn-oklab-rag):
Painterly OKLab SLIC Superpixels + Edge-Guided Ward Hierarchical RAG Merge Tree +
Form-Level Palette Grouping.

Unlike Approach 1 (colour-first pixel quantization + edge-snapped watershed), Approach 2
works **form-first** like an oil painter blocking in big shapes before assigning mixes:
  1. Reuse cached working artwork RGB, TEED soft edge map, and optional subject mask.
  2. Smooth impasto chatter gently in RGB/OKLab (preserving crisp structural planes).
  3. Partition directly in perceptual OKLab via compact SLIC superpixels (~450-650 organic
     brushstroke-sized tiles) — prevents thin branches from shattering skies into jagged veins.
  4. Build an Edge-Guided Region Adjacency Graph (RAG) recording shared border length and
     mean user-line / TEED edge barrier between every adjacent tile pair.
  5. Run a fast Ward-weighted hierarchical merge tree (WardArea * OKLab_dE^2 * LineBarrier)
     bottom-up until only the big readable painterly forms remain (~45-120 forms driven by
     `simplicity`), automatically absorbing leaves/twigs/specks BEFORE palette assignment.
  6. Adjudicate N common-sense distinct colours across the merged major forms in OKLab,
     unifying adjacent forms of the same colour, polishing borders gently, and labeling via
     Pole of Inaccessibility.
"""

from __future__ import annotations

import heapq
import time
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
from skimage.segmentation import slic

from backend.line_drawing_engine import get_line_drawing_engine
from backend.pbn_common import (
    PbnResult,
    adjudicate_distinct_palette,
    build_valid_mask,
    decode_line_drawing_barrier,
    finalize_pbn_result,
    majority_smooth_labels,
    reduce_small_facets,
    srgb_to_oklab,
)

ENGINE_NAME = "oklab-rag"


def _build_edge_guided_rag_and_merge(
    sp_labels: np.ndarray,
    lab_img: np.ndarray,
    line_barrier: np.ndarray,
    valid_mask: np.ndarray,
    target_forms: int,
) -> tuple[np.ndarray, list[int], np.ndarray, np.ndarray]:
    """
    Build a Region Adjacency Graph over superpixels inside valid_mask and merge bottom-up
    using Ward area * OKLab perceptual distance * line-drawing barrier until `target_forms`
    major painterly masses remain.
    """
    h, w = sp_labels.shape
    max_sp = int(sp_labels.max())

    # Vectorized per-superpixel statistics inside valid_mask
    flat_sp = sp_labels[valid_mask]
    flat_lab = lab_img[valid_mask]
    counts = np.bincount(flat_sp, minlength=max_sp + 1).astype(np.float64)
    sum_L = np.bincount(flat_sp, weights=flat_lab[:, 0], minlength=max_sp + 1)
    sum_a = np.bincount(flat_sp, weights=flat_lab[:, 1], minlength=max_sp + 1)
    sum_b = np.bincount(flat_sp, weights=flat_lab[:, 2], minlength=max_sp + 1)

    # Extract all 4-connected inter-superpixel border pixels + their line barrier strength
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
        # Pack (lo, hi) into int64 key for vectorized bincount/unique aggregation
        keys = lo.astype(np.int64) * (max_sp + 1) + hi.astype(np.int64)
        uniq_k, inv, cnts = np.unique(keys, return_inverse=True, return_counts=True)
        bar_sums = np.bincount(inv, weights=bars, minlength=len(uniq_k))
        for k_val, cnt, bsum in zip(uniq_k, cnts, bar_sums):
            i_u = int(k_val // (max_sp + 1))
            i_v = int(k_val % (max_sp + 1))
            pair = (i_u, i_v)
            edge_len[pair] += int(cnt)
            edge_bar[pair] += float(bsum)

    bar_dil = cv2.dilate(line_barrier.astype(np.float32), np.ones((3, 3), np.uint8))
    vm_h = valid_mask[:, :-1] & valid_mask[:, 1:]
    _accum_pairs(sp_labels[:, :-1], sp_labels[:, 1:], np.maximum(bar_dil[:, :-1], bar_dil[:, 1:]), vm_h)
    vm_v = valid_mask[:-1, :] & valid_mask[1:, :]
    _accum_pairs(sp_labels[:-1, :], sp_labels[1:, :], np.maximum(bar_dil[:-1, :], bar_dil[1:, :]), vm_v)

    # Disjoint-set union & adjacency tracking for fast lazy-heap Ward merging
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
        au = node_area[u]
        av = node_area[v]
        mu = node_sum[u] / au
        mv = node_sum[v] / av
        dL = mu[0] - mv[0]
        da = mu[1] - mv[1]
        db = mu[2] - mv[2]
        # Strong perceptual colour + value distance
        color_d2 = dL * dL + 2.6 * (da * da + db * db)
        ward = (au * av) / (au + av)
        ln, bs = adj[u][v]
        mean_bar = bs / max(1.0, ln)
        # Strong line barrier respects user's line drawing while open edges (mean_bar ~ 0) merge freely
        bar_factor = 1.0 + 2.8 * mean_bar
        return float(ward * (color_d2 + 1e-5) * bar_factor)

    heap: list[tuple[float, int, int]] = []
    for u in active:
        for v in adj[u]:
            if u < v:
                heapq.heappush(heap, (merge_cost(u, v), u, v))

    alive_count = len(active)
    alive = set(active)

    while alive_count > target_forms and heap:
        cost, u, v = heapq.heappop(heap)
        if u not in alive or v not in alive:
            continue
        if v not in adj[u]:
            continue
        # Verify lazy heap entry isn't stale
        cur_cost = merge_cost(u, v)
        if abs(cur_cost - cost) > 1e-6 * max(1.0, cur_cost):
            heapq.heappush(heap, (cur_cost, u, v))
            continue

        # Merge smaller node into larger node u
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

        # Push updated merge costs for all neighbours of merged form u
        for nb in adj[u]:
            heapq.heappush(heap, (merge_cost(u, nb), min(u, nb), max(u, nb)))

    # Relabel superpixels -> surviving merged painterly form IDs (1..F)
    surviving = sorted(alive)
    sp_to_form = np.zeros(max_sp + 1, dtype=np.int32)
    root_to_fid = {root: idx for idx, root in enumerate(surviving, start=1)}
    for sp_id in active:
        sp_to_form[sp_id] = root_to_fid[find(sp_id)]

    form_map = sp_to_form[sp_labels]
    form_map[~valid_mask] = 0

    form_labs = np.stack([node_sum[r] / node_area[r] for r in surviving], axis=0).astype(np.float32)
    form_areas = np.array([node_area[r] for r in surviving], dtype=np.float64)
    return form_map, list(range(1, len(surviving) + 1)), form_labs, form_areas


def generate_paint_by_numbers(
    image_bytes: bytes,
    *,
    models_dir: Path,
    line_drawing_bytes: bytes | None = None,
    num_colors: int = 10,
    simplicity: int = 55,
    subject_prompt: str = "",
) -> PbnResult:
    """Run Painterly OKLab SLIC + Edge-Guided Ward RAG Paint-by-Numbers extraction."""
    t0 = time.perf_counter()
    num_colors = max(4, min(24, int(num_colors)))
    simplicity = max(0, min(100, int(simplicity)))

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

    # 1. Gentle chroma-preserving bilateral smooth in RGB -> convert to OKLab
    med = cv2.medianBlur(rgb, 3)
    sigma_c = float(22.0 + (simplicity / 100.0) * 22.0)
    sigma_s = float(18.0 + (simplicity / 100.0) * 20.0)
    smooth_rgb = cv2.bilateralFilter(med, d=7, sigmaColor=sigma_c, sigmaSpace=sigma_s)
    smooth_lab = srgb_to_oklab(smooth_rgb)

    # 2. Native OKLab SLIC superpixels (compact organic brush tiles, weighted for hue sensitivity)
    # Run SLIC at <=512px for crisp speed (~160ms) then nearest-upsample cleanly to working res
    slic_scale = min(1.0, 512.0 / float(max(h, w)))
    if slic_scale < 1.0:
        sw, sh = max(32, int(round(w * slic_scale))), max(32, int(round(h * slic_scale)))
        lab_small = cv2.resize(smooth_lab, (sw, sh), interpolation=cv2.INTER_AREA)
    else:
        lab_small = smooth_lab

    # Scale chroma channels slightly so SLIC respects warm-vs-cool borders at equal luminance
    slic_input = np.stack(
        [lab_small[..., 0], lab_small[..., 1] * 1.8, lab_small[..., 2] * 1.8], axis=-1
    )
    n_segments = int(round(680 - (simplicity / 100.0) * 240))  # 680 (detail) -> 440 (simple)
    sp_small = slic(
        slic_input,
        n_segments=n_segments,
        compactness=0.14,
        sigma=0.6,
        channel_axis=-1,
        convert2lab=False,
        start_label=1,
        enforce_connectivity=True,
    ).astype(np.int32)

    if slic_scale < 1.0:
        sp_labels = cv2.resize(sp_small, (w, h), interpolation=cv2.INTER_NEAREST).astype(np.int32)
    else:
        sp_labels = sp_small

    # 3. Edge-Guided Ward Hierarchical RAG Merge Tree -> coherent painterly forms
    # Simplicity=0 -> ~145 forms; Simplicity=55 -> ~80 forms; Simplicity=100 -> ~26 big forms
    target_forms = max(
        num_colors + 4,
        int(round(145 - (simplicity / 100.0) * 119)),
    )
    form_map, form_ids, form_labs, form_areas = _build_edge_guided_rag_and_merge(
        sp_labels, smooth_lab, line_guide, valid_mask, target_forms=target_forms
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

    # 4. Form-level common-sense distinct palette adjudication in OKLab
    centers_lab, assignments = adjudicate_distinct_palette(
        form_labs, form_areas, num_colors, chroma_metric_weight=1.9
    )

    fid_to_color = np.zeros(len(form_ids) + 1, dtype=np.uint8)
    for fid, ci in zip(form_ids, assignments):
        fid_to_color[fid] = int(ci) + 1
    color_map = fid_to_color[form_map]
    color_map[~valid_mask] = 0

    # 5. Light boundary polish + sliver cleanup (much lighter than Approach 1 since Ward RAG
    # already merged micro-specks into cohesive painterly forms!)
    total_valid = max(1, int(valid_mask.sum()))
    min_area_px = max(32, int(round(total_valid * (0.00025 + 0.0028 * ((simplicity / 100.0) ** 1.5)))))
    color_map = majority_smooth_labels(color_map, valid_mask, radius=2 if simplicity >= 35 else 1)
    color_map = reduce_small_facets(
        color_map,
        centers_lab,
        valid_mask,
        user_line if user_line is not None else teed_norm,
        min_area_px=min_area_px,
        min_radius_px=1.6 + 1.4 * (simplicity / 100.0),
        passes=2,
    )

    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return finalize_pbn_result(
        engine_name=ENGINE_NAME,
        orig_rgb=rgb,
        color_idx_map=color_map,
        valid_mask=valid_mask,
        line_barrier=user_line if user_line is not None else teed_norm,
        elapsed_ms=elapsed_ms,
    )
