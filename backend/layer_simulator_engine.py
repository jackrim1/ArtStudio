"""
Layered Painting Simulator Engine — Option 3:
  Phase 1: Frontier Gemini Vision Master Painter Strategist (structured JSON PaintingLayerPlan)
  Phase 2: Geometry-Locked Reverse Image-Editing Chain (aspect-ratio pad/un-pad + OpenCV ECC lock)
  + Procedural Toned Linen Ground (Stage 0, $0)
  + Bundled London · Sunset Terrace pre-rendered demo ($0)
"""

from __future__ import annotations

import base64
import io
import json
import math
import random
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import httpx
import numpy as np
from PIL import Image

from backend.config import ROOT_DIR
from backend.observability import (
    CV_STEP_DURATION,
    GEMINI_CALL_DURATION,
    GEMINI_CALLS_TOTAL,
    add_server_timing,
    get_logger,
    get_rss_mb,
    timed_step,
)
from backend.pbn_common import (
    chroma_label,
    oklab_to_oklch_scalar,
    oklab_to_srgb,
    rgb_to_hex,
    srgb_to_oklab,
    value_step,
)
from backend.pbn_engine import _select_gamut_wheel_palette

_log = get_logger("layer_sim")

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
MAX_LAYER_SIM_DIM = 1408
_RETRYABLE_HTTP_CODES = frozenset({429, 500, 502, 503, 504})
_SAFETY_FINISH_REASONS = frozenset({"SAFETY", "PROHIBITED_CONTENT", "RECITATION", "BLOCKLIST", "IMAGE_SAFETY"})

NATIVE_ASPECT_RATIOS: tuple[tuple[str, float], ...] = (
    ("1:1", 1.0),
    ("4:3", 4.0 / 3.0),
    ("3:4", 3.0 / 4.0),
    ("3:2", 3.0 / 2.0),
    ("2:3", 2.0 / 3.0),
    ("16:9", 16.0 / 9.0),
    ("9:16", 9.0 / 16.0),
)

VALID_DRYING_STATES = {"wet_on_wet", "tacky_lean", "let_dry"}
VALID_TECHNIQUES = {
    "toned_ground",
    "underdrawing_wash",
    "thin_wash",
    "wet_on_wet",
    "dry_brush_scumble",
    "opaque_block_in",
    "linear_overstroke",
    "impasto_accent",
}

VALID_GENRES = {
    "portrait",
    "figure",
    "interior",
    "still_life",
    "landscape",
    "streetscape",
    "seascape",
    "wildlife",
    "abstract",
    "painting",
}

VALID_SPATIAL_SCHEMES = {
    "back_to_front",
    "left_to_right",
    "right_to_left",
    "top_to_bottom",
    "surroundings_to_focal",
}

SPATIAL_SCHEME_LABELS: dict[str, str] = {
    "back_to_front": "Background → Middle Ground → Foreground",
    "left_to_right": "Left Area → Middle Area → Right Area",
    "right_to_left": "Right Area → Middle Area → Left Area",
    "top_to_bottom": "Upper Area → Middle Area → Lower Area",
    "surroundings_to_focal": "Background Surroundings → Supporting Area → Primary Focal Area",
}

_HEX_RE = re.compile(r"^#([0-9a-fA-F]{6})$")


class LayerSimError(RuntimeError):
    """Structured domain error for Gemini API, timeout, cancellation, or CV failures."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "layer_sim_error",
        http_status: int | None = None,
        retryable: bool = False,
        model: str | None = None,
        stage_index: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.http_status = http_status
        self.retryable = retryable
        self.model = model
        self.stage_index = stage_index


def cap_working_resolution(rgb: np.ndarray, max_dim: int = MAX_LAYER_SIM_DIM) -> np.ndarray:
    """Downscale oversized uploads so CV/OKLab/TEED never burn 12 MP RAM/CPU unnecessarily."""
    h, w = rgb.shape[:2]
    longest = max(h, w)
    if max_dim <= 0 or longest <= max_dim:
        return rgb
    scale = max_dim / float(longest)
    new_w = max(32, int(round(w * scale)))
    new_h = max(32, int(round(h * scale)))
    return cv2.resize(rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)


@dataclass(frozen=True)
class PadMeta:
    orig_w: int
    orig_h: int
    pad_w: int
    pad_h: int
    pad_left: int
    pad_top: int
    aspect_ratio: str


def _sanitize_hex(value: Any, fallback: str = "#8C857B") -> str:
    if isinstance(value, str):
        s = value.strip()
        if not s.startswith("#"):
            s = f"#{s}"
        if _HEX_RE.match(s):
            return s.upper()
    return fallback


def pad_to_native_aspect(rgb: np.ndarray) -> tuple[np.ndarray, PadMeta]:
    """Pad an RGB image minimally to the closest Gemini native aspect ratio using reflected borders."""
    h, w = rgb.shape[:2]
    src_ar = w / max(1.0, float(h))

    best_label, best_ar = min(
        NATIVE_ASPECT_RATIOS,
        key=lambda item: abs(math.log(max(1e-6, src_ar) / item[1])),
    )

    if src_ar < best_ar:
        target_w = int(round(h * best_ar))
        target_h = h
    else:
        target_w = w
        target_h = int(round(w / best_ar))

    pad_w_total = max(0, target_w - w)
    pad_h_total = max(0, target_h - h)
    pad_left = pad_w_total // 2
    pad_right = pad_w_total - pad_left
    pad_top = pad_h_total // 2
    pad_bottom = pad_h_total - pad_top

    if pad_w_total == 0 and pad_h_total == 0:
        padded = rgb.copy()
    else:
        padded = cv2.copyMakeBorder(
            rgb,
            pad_top,
            pad_bottom,
            pad_left,
            pad_right,
            borderType=cv2.BORDER_REFLECT_101,
        )

    return padded, PadMeta(
        orig_w=w,
        orig_h=h,
        pad_w=int(padded.shape[1]),
        pad_h=int(padded.shape[0]),
        pad_left=pad_left,
        pad_top=pad_top,
        aspect_ratio=best_label,
    )


def unpad_to_original(edited_rgb: np.ndarray, meta: PadMeta) -> np.ndarray:
    """Resize Gemini's edited frame back to padded dims and crop out the reflected padding."""
    h, w = edited_rgb.shape[:2]
    if (w, h) != (meta.pad_w, meta.pad_h):
        interp = cv2.INTER_AREA if (w > meta.pad_w or h > meta.pad_h) else cv2.INTER_CUBIC
        edited_rgb = cv2.resize(edited_rgb, (meta.pad_w, meta.pad_h), interpolation=interp)

    cropped = edited_rgb[
        meta.pad_top : meta.pad_top + meta.orig_h,
        meta.pad_left : meta.pad_left + meta.orig_w,
    ]
    if cropped.shape[:2] != (meta.orig_h, meta.orig_w):
        cropped = cv2.resize(cropped, (meta.orig_w, meta.orig_h), interpolation=cv2.INTER_CUBIC)
    return cropped


def _edge_map(rgb: np.ndarray, max_dim: int = 640) -> tuple[np.ndarray, float]:
    h, w = rgb.shape[:2]
    scale = min(1.0, max_dim / max(1, max(w, h)))
    if scale < 1.0:
        small = cv2.resize(rgb, (max(32, int(round(w * scale))), max(32, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    else:
        small = rgb
    gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gray = cv2.GaussianBlur(gray, (5, 5), 1.2)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    mag_max = float(mag.max())
    if mag_max > 1e-5:
        mag /= mag_max
    return mag, scale


def align_stage_to_reference(
    stage_rgb: np.ndarray,
    ref_rgb: np.ndarray,
    *,
    allow_affine: bool = False,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Sub-pixel OpenCV ECC registration of a generated stage against its reference frame.
    Rejects wild warps safely so removed objects never drag background architecture.
    """
    ref_h, ref_w = ref_rgb.shape[:2]
    if stage_rgb.shape[:2] != (ref_h, ref_w):
        interp = cv2.INTER_AREA if (stage_rgb.shape[1] > ref_w or stage_rgb.shape[0] > ref_h) else cv2.INTER_CUBIC
        stage_rgb = cv2.resize(stage_rgb, (ref_w, ref_h), interpolation=interp)

    ref_edge, scale = _edge_map(ref_rgb)
    mov_edge, _ = _edge_map(stage_rgb)
    inv_scale = 1.0 / max(1e-6, scale)

    motion_type = cv2.MOTION_AFFINE if allow_affine else cv2.MOTION_EUCLIDEAN
    warp = np.eye(2, 3, dtype=np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-4)

    try:
        cc, warp = cv2.findTransformECC(
            ref_edge,
            mov_edge,
            warp,
            motion_type,
            criteria,
            None,
            5,
        )
    except cv2.error as exc:
        return stage_rgb.copy(), {"applied": False, "reason": f"ecc_failed:{exc.code}", "dx": 0.0, "dy": 0.0}

    dx_full = float(warp[0, 2]) * inv_scale
    dy_full = float(warp[1, 2]) * inv_scale
    a00, a01, a10, a11 = float(warp[0, 0]), float(warp[0, 1]), float(warp[1, 0]), float(warp[1, 1])

    if (
        abs(dx_full) > 14.0
        or abs(dy_full) > 14.0
        or abs(a00 - 1.0) > 0.04
        or abs(a11 - 1.0) > 0.04
        or abs(a01) > 0.035
        or abs(a10) > 0.035
        or not math.isfinite(float(cc))
    ):
        return stage_rgb.copy(), {
            "applied": False,
            "reason": "warp_out_of_bounds",
            "dx": round(dx_full, 2),
            "dy": round(dy_full, 2),
            "cc": round(float(cc), 4) if math.isfinite(float(cc)) else None,
        }

    # Scale translation back to full resolution; linear part stays dimensionless
    full_warp = warp.copy()
    full_warp[0, 2] = dx_full
    full_warp[1, 2] = dy_full

    aligned = cv2.warpAffine(
        stage_rgb,
        full_warp,
        (ref_w, ref_h),
        flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
        borderMode=cv2.BORDER_REFLECT_101,
    )
    return aligned, {
        "applied": True,
        "dx": round(dx_full, 2),
        "dy": round(dy_full, 2),
        "cc": round(float(cc), 4),
    }


def render_toned_linen_ground(width: int, height: int, ground_hex: str = "#C99A6E") -> np.ndarray:
    """Procedurally render a realistic woven oil-linen ground tinted to ground_hex ($0, deterministic)."""
    hex_clean = _sanitize_hex(ground_hex, "#C99A6E").lstrip("#")
    base_rgb = np.array(
        [int(hex_clean[0:2], 16), int(hex_clean[2:4], 16), int(hex_clean[4:6], 16)],
        dtype=np.float32,
    )

    rng = np.random.default_rng(42)
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)

    # Fine warp/weft canvas weave
    warp = np.sin(xx * (2.0 * math.pi / 4.3)) * 0.5 + np.sin(xx * (2.0 * math.pi / 9.7) + 0.7) * 0.3
    weft = np.sin(yy * (2.0 * math.pi / 4.1)) * 0.5 + np.sin(yy * (2.0 * math.pi / 10.3) + 1.2) * 0.3
    weave = (warp * weft) * 5.0 + (warp + weft) * 2.2

    # Broad rag-wiped imprimatura transparency variation
    low_h = max(8, height // 24)
    low_w = max(8, width // 24)
    wipe_noise = rng.normal(0.0, 1.0, size=(low_h, low_w)).astype(np.float32)
    wipe_field = cv2.resize(wipe_noise, (width, height), interpolation=cv2.INTER_CUBIC)
    wipe_field = cv2.GaussianBlur(wipe_field, (0, 0), sigmaX=max(8.0, width * 0.035), sigmaY=max(4.0, height * 0.015))
    wipe_field *= 9.0

    # Subtle diagonal brush/rag sweep streaks
    streak_noise = rng.normal(0.0, 1.0, size=(max(6, height // 12), max(6, width // 4))).astype(np.float32)
    streaks = cv2.resize(streak_noise, (width, height), interpolation=cv2.INTER_LINEAR)
    streaks = cv2.GaussianBlur(streaks, (21, 5), sigmaX=9.0, sigmaY=1.2) * 3.8

    # Gentle edge darkening for easel realism
    nx = (xx / max(1.0, width - 1)) * 2.0 - 1.0
    ny = (yy / max(1.0, height - 1)) * 2.0 - 1.0
    vignette = -7.5 * (nx * nx * 0.45 + ny * ny * 0.55)

    # Fine tooth grain
    tooth = rng.normal(0.0, 2.2, size=(height, width)).astype(np.float32)

    lum_delta = (weave + wipe_field + streaks + vignette + tooth)[..., None]
    # Slightly warmer variation where imprimatura is thicker/thinner
    warm_shift = np.array([1.06, 0.99, 0.88], dtype=np.float32)
    out = base_rgb[None, None, :] + lum_delta * warm_shift[None, None, :]
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def _prepare_coarse_mass_rgb(rgb: np.ndarray) -> np.ndarray:
    """Erase thin dark branches, twigs, railings, poles, and window lines while keeping major mass edges."""
    h, w = rgb.shape[:2]
    k = max(7, int(round(min(h, w) * 0.018)) | 1)
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    closed = cv2.morphologyEx(rgb, cv2.MORPH_CLOSE, kern)
    return cv2.bilateralFilter(closed, d=9, sigmaColor=50, sigmaSpace=50)


def preserve_persistent_ground_oklab(
    peeled_rgb: np.ndarray,
    source_stage_rgb: np.ndarray,
    ground_hex: str = "#C99A6E",
    *,
    finished_rgb: np.ndarray | None = None,
) -> np.ndarray:
    """
    Lock coherent bare toned-ground patches in perceptual OKLab so early reverse peels
    never accidentally overpaint persistent bare linen with bold opaque blocks.
    Peeling bright paint *off* toward ground_hex is never blocked.
    """
    h, w = source_stage_rgb.shape[:2]
    if peeled_rgb.shape[:2] != (h, w):
        peeled_rgb = cv2.resize(peeled_rgb, (w, h), interpolation=cv2.INTER_CUBIC)
    hex_clean = _sanitize_hex(ground_hex, "#C99A6E").lstrip("#")
    g_rgb = np.array(
        [[[int(hex_clean[0:2], 16), int(hex_clean[2:4], 16), int(hex_clean[4:6], 16)]]],
        dtype=np.uint8,
    )
    ground_lab = srgb_to_oklab(g_rgb)
    src_lab = srgb_to_oklab(source_stage_rgb)
    peel_lab = srgb_to_oklab(peeled_rgb)

    de_src = np.linalg.norm(src_lab - ground_lab, axis=-1)
    de_peel = np.linalg.norm(peel_lab - ground_lab, axis=-1)
    candidate = de_src < 0.062

    if finished_rgb is not None:
        fin_arr = (
            cv2.resize(finished_rgb, (w, h), interpolation=cv2.INTER_AREA)
            if finished_rgb.shape[:2] != (h, w)
            else finished_rgb
        )
        fin_lab = srgb_to_oklab(fin_arr)
        de_fin = np.linalg.norm(fin_lab - ground_lab, axis=-1)
        candidate = candidate & (de_fin < 0.068)

    open_kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    opened = cv2.morphologyEx(candidate.astype(np.uint8), cv2.MORPH_OPEN, open_kern)
    min_area = max(120, int(round(0.0025 * h * w)))
    n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(opened, connectivity=8)
    persistent_ground = np.zeros((h, w), dtype=bool)
    for i in range(1, n_cc):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            persistent_ground[labels == i] = True

    overpainted = persistent_ground & (de_peel > de_src + 0.032)
    if not overpainted.any():
        return peeled_rgb

    alpha = np.clip(
        cv2.GaussianBlur(overpainted.astype(np.float32), (0, 0), sigmaX=5.0),
        0.0,
        1.0,
    )[..., None]
    out_lab = peel_lab * (1.0 - alpha) + src_lab * alpha
    return oklab_to_srgb(out_lab)


def _fallback_structural_lines_bw(blockin_rgb: np.ndarray) -> np.ndarray:
    """Offline deterministic bilateral + Sobel + cleanup fallback when ONNX weights are absent."""
    h, w = blockin_rgb.shape[:2]
    smoothed = cv2.bilateralFilter(blockin_rgb, d=9, sigmaColor=55, sigmaSpace=55)
    gray = cv2.cvtColor(smoothed, cv2.COLOR_RGB2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 1.1)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    nonzero = mag[mag > 1e-3]
    thresh = float(np.percentile(nonzero, 86.0)) if nonzero.size else 20.0
    thresh = max(12.0, thresh)
    binary = (mag >= thresh).astype(np.uint8) * 255

    # Remove tiny isolated specks
    area_scale = (h * w) / float(768 * 576)
    min_area = max(10, int(round(48 * area_scale)))
    n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    cleaned = np.zeros_like(binary)
    for i in range(1, n_cc):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            cleaned[labels == i] = 255

    # Mild thinning for pen-like structural strokes without breaking lines
    if int(cleaned.any()):
        try:
            from skimage.morphology import skeletonize

            eroded = cv2.erode(
                cleaned, cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3)), iterations=1
            )
            skel = (skeletonize(cleaned > 0) * 255).astype(np.uint8)
            cleaned = cv2.bitwise_or(eroded, skel)
        except Exception:
            pass

    return cv2.bitwise_not(cleaned)


def _encode_gray_png_bytes(gray_u8: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(gray_u8, mode="L").save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def extract_blockin_line_drawing(
    blockin_rgb: np.ndarray,
    models_dir: Path | None = None,
    *,
    edge_threshold: int = 75,
    feature_focus: int = 48,
) -> tuple[np.ndarray, bytes]:
    """
    Extract coarse main-object outlines ONLY (black ink on white paper) from the
    simplified Stage 2 block-in frame ($0, local ONNX TEED with OpenCV fallback).
    Pre-filters out thin dark branches, twigs, railings, poles, and window lines.
    """
    h, w = blockin_rgb.shape[:2]
    coarse_rgb = _prepare_coarse_mass_rgb(blockin_rgb)
    effective_models_dir: Path | None = None
    if models_dir is not None and (models_dir / "teed" / "teed.onnx").is_file():
        effective_models_dir = models_dir
    else:
        default_dir = ROOT_DIR / "data" / "models"
        if (default_dir / "teed" / "teed.onnx").is_file():
            effective_models_dir = default_dir

    def _run_teed(edge_thr: int, focus: int, floor: float) -> np.ndarray | None:
        if effective_models_dir is None:
            return None
        try:
            from backend.line_drawing_engine import get_line_drawing_engine

            buf = io.BytesIO()
            Image.fromarray(coarse_rgb).save(buf, format="PNG")
            raw_bytes = buf.getvalue()
            engine = get_line_drawing_engine(effective_models_dir)
            png_out, _ = engine.generate(
                raw_bytes,
                edge_threshold=edge_thr,
                feature_focus=focus,
                subject_prompt="",
                thin_lines=False,
            )
            decoded = np.array(Image.open(io.BytesIO(png_out)).convert("L"), dtype=np.uint8)
            ink = 255 - decoded
            if decoded.shape[:2] != (h, w):
                ratio = max(decoded.shape[1] / float(w), decoded.shape[0] / float(h))
                if ratio > 1.15:
                    dk = max(2, int(round(ratio)))
                    ink = cv2.dilate(ink, np.ones((dk, dk), dtype=np.uint8))
                interp = cv2.INTER_AREA if ratio > 1.0 else cv2.INTER_CUBIC
                ink = cv2.resize(ink, (w, h), interpolation=interp)
            ink = np.clip((ink.astype(np.float32) - floor) * (255.0 / max(1.0, 165.0 - floor)), 0.0, 255.0).astype(
                np.uint8
            )
            return 255 - ink
        except Exception as exc:
            _log.warning("stage1_teed_fallback_to_sobel", extra={"err": str(exc), "dims": f"{w}x{h}"})
            return None

    lines_bw: np.ndarray | None = _run_teed(edge_threshold, feature_focus, 35.0)
    if lines_bw is not None and float((lines_bw < 180).mean()) < 0.008:
        soft_lines = _run_teed(48, 62, 20.0)
        if soft_lines is not None:
            lines_bw = np.minimum(lines_bw, soft_lines)

    if lines_bw is None:
        lines_bw = _fallback_structural_lines_bw(coarse_rgb)
    elif float((lines_bw < 180).mean()) < 0.005:
        lines_bw = np.minimum(lines_bw, _fallback_structural_lines_bw(coarse_rgb))

    return lines_bw, _encode_gray_png_bytes(lines_bw)


def render_stage1_underdrawing_wash(
    blockin_rgb: np.ndarray,
    ground_rgb: np.ndarray,
    lines_bw: np.ndarray,
    *,
    wash_opacity: float = 0.26,
) -> np.ndarray:
    """
    Render Stage 1 (Underdrawing & Thin Placement Wash) in perceptual OKLab:
      - Soft bilateral-smoothed turpentine wash of Stage 2 blended onto Stage 0 toned linen
      - Crisp anti-aliased raw/burnt-umber construction lines modulated by canvas tooth
    """
    h, w = blockin_rgb.shape[:2]
    if ground_rgb.shape[:2] != (h, w):
        ground_rgb = cv2.resize(ground_rgb, (w, h), interpolation=cv2.INTER_CUBIC)
    if lines_bw.shape[:2] != (h, w):
        lines_bw = cv2.resize(lines_bw, (w, h), interpolation=cv2.INTER_AREA)

    smoothed = cv2.bilateralFilter(blockin_rgb, d=9, sigmaColor=55, sigmaSpace=55)
    smoothed = cv2.GaussianBlur(smoothed, (0, 0), sigmaX=max(1.8, w * 0.0035))

    ground_lab = srgb_to_oklab(ground_rgb)
    smooth_lab = srgb_to_oklab(smoothed)
    op = float(np.clip(wash_opacity, 0.0, 1.0))
    wash_lab = (1.0 - op) * ground_lab + op * smooth_lab

    # Canvas-tooth modulation from ground lightness around local mean
    g_L = ground_lab[..., 0]
    g_L_mean = cv2.GaussianBlur(g_L, (0, 0), sigmaX=3.5, sigmaY=3.5)
    tooth = np.clip(1.0 + (g_L - g_L_mean) * 3.2, 0.72, 1.18)

    # Anti-aliased umber ink mask from black-on-white lines
    ink = np.clip((255.0 - lines_bw.astype(np.float32)) / 255.0, 0.0, 1.0)
    ink = cv2.GaussianBlur(ink, (3, 3), 0.45)
    ink = np.clip(ink * 1.25, 0.0, 1.0)
    ink_mask = np.clip(ink * tooth, 0.0, 1.0)

    # Warm dark raw/burnt umber (#36241B); darken further on dark grounds for crisp legibility
    ink_lab = srgb_to_oklab(np.array([[[54, 36, 27]]], dtype=np.uint8))
    if float(g_L.mean()) < 0.42:
        ink_lab[0, 0, 0] = min(float(ink_lab[0, 0, 0]), 0.18)

    alpha = (ink_mask * 0.88)[..., None]
    out_lab = wash_lab * (1.0 - alpha) + ink_lab * alpha
    return oklab_to_srgb(out_lab)


def build_stage1_underdrawing_and_lines(
    blockin_rgb: np.ndarray,
    ground_rgb: np.ndarray,
    *,
    models_dir: Path | None = None,
    wash_opacity: float = 0.26,
) -> tuple[np.ndarray, bytes]:
    """Extract clean Stage 2 block-in lines and render the Stage 1 underdrawing & wash JPEG frame."""
    h, w = blockin_rgb.shape[:2]
    timings: dict[str, int] = {}
    with timed_step("stage1_teed_lines", cv_metric=True, server_timing_key="cv", timings_out=timings):
        lines_bw, png_bytes = extract_blockin_line_drawing(blockin_rgb, models_dir=models_dir)
    with timed_step("stage1_wash", cv_metric=True, server_timing_key="cv", timings_out=timings):
        stage1_rgb = render_stage1_underdrawing_wash(
            blockin_rgb,
            ground_rgb,
            lines_bw,
            wash_opacity=wash_opacity,
        )
    _log.info(
        "stage1_underdrawing_complete",
        extra={"dims": f"{w}x{h}", "timings_ms": timings, "rss_mb": get_rss_mb()},
    )
    return stage1_rgb, png_bytes


def extract_artwork_palette_swatches(rgb: np.ndarray, num_colors: int = 10) -> list[dict[str, Any]]:
    """Extract perceptual OKLab gamut-wheel swatches to anchor Phase 1 VLM colour notes."""
    h, w = rgb.shape[:2]
    scale = min(1.0, 320.0 / max(1, max(w, h)))
    small = cv2.resize(
        rgb,
        (max(32, int(round(w * scale))), max(32, int(round(h * scale)))),
        interpolation=cv2.INTER_AREA,
    )
    lab = srgb_to_oklab(small)
    valid = np.ones(small.shape[:2], dtype=bool)
    chosen_lab = _select_gamut_wheel_palette(lab, valid, num_colors)
    if len(chosen_lab) == 0:
        return []

    swatches: list[dict[str, Any]] = []
    for row in chosen_lab:
        L, C, H = oklab_to_oklch_scalar(float(row[0]), float(row[1]), float(row[2]))
        srgb = oklab_to_srgb(row)
        swatches.append(
            {
                "hex": rgb_to_hex(srgb).upper(),
                "value": value_step(L),
                "chroma": chroma_label(C),
                "hue_deg": round(H, 1),
            }
        )
    swatches.sort(key=lambda s: s["value"], reverse=True)
    return swatches


def _encode_rgb_to_jpeg_bytes(rgb: np.ndarray, quality: int = 90, max_dim: int | None = None) -> bytes:
    arr = rgb
    if max_dim is not None:
        h, w = arr.shape[:2]
        longest = max(w, h)
        if longest > max_dim:
            scale = max_dim / float(longest)
            arr = cv2.resize(arr, (int(round(w * scale)), int(round(h * scale))), interpolation=cv2.INTER_AREA)
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


def _extract_json_from_text(text: str) -> dict[str, Any]:
    raw = text.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw, flags=re.IGNORECASE)
        raw = re.sub(r"\s*```$", "", raw)
    candidates_txt = [raw]
    match = re.search(r"\{.*\}", raw, flags=re.DOTALL)
    if match:
        candidates_txt.append(match.group(0))
    for blob in candidates_txt:
        for attempt_txt in (blob, re.sub(r",\s*([}\]])", r"\1", blob)):
            try:
                parsed = json.loads(attempt_txt)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                continue
    raise LayerSimError(
        "Gemini planner did not return valid JSON.",
        code="gemini_bad_response",
        http_status=502,
        retryable=True,
    )


def _make_bridge_stage(slot: int, total_missing_idx: int) -> dict[str, Any]:
    """Create a deterministic subject-agnostic regional bridge stage when VLM returns fewer than target_stages."""
    templates = [
        {
            "key": f"bridge_area_modeling_a_{slot}",
            "title": f"Stage {slot} · Area 1 Form Modeling & Brushwork",
            "session": "Session 2: Area 1",
            "drying_before": "tacky_lean",
            "technique": "opaque_block_in",
            "brush_suggestion": "#8 flat hog bristle + #6 filbert",
            "line_drawing_aid": {
                "recommended": False,
                "opacity_pct": 30,
                "note": "Check major boundary alignment in Area 1 before adding surface brushwork.",
            },
            "artist_notes": (
                "Develop painterly form modeling, brushwork texture, and local colour variations inside Area 1 "
                "ONLY, while leaving Areas 2 and 3 in Stage 2's soft-edged foundational oil washes—still before final "
                "crisp highlights, airy top-layer dabs, and cross-area linear accents."
            ),
            "reverse_peel_prompt": (
                "Subtract ONLY the painterly surface brushwork, perforated/dabbed top-layer strokes (extending the "
                "continuous sky, water, wall, or ground wash behind them—NEVER merging sparse foliage/dabs into a "
                "solid opaque block), and localized colour variations added in Area 1, and soften solid forms "
                "inside Area 1 into Stage 2's softer-edged, loose oil underpainting washes while preserving Area 1's "
                "exact true average local hue, value, and colour temperature. Keep Areas 2 and 3 untouched in soft "
                "foundational washes and 100% colour-identical strictly inside their exact pixel boundaries—NEVER "
                "make up stuff, add stuff, move edges, sharpen blurry dabs into invented objects, make unnecessary "
                "colour changes, or change the structure in any way that would cause a wrong thing to be drawn or "
                "painted requiring fixing in later layers."
            ),
        },
        {
            "key": f"bridge_area_modeling_b_{slot}",
            "title": f"Stage {slot} · Area 2 Form Modeling & Brushwork",
            "session": "Session 3: Area 2",
            "drying_before": "tacky_lean",
            "technique": "opaque_block_in",
            "brush_suggestion": "#6 filbert + #4 flat",
            "line_drawing_aid": {
                "recommended": False,
                "opacity_pct": 35,
                "note": "Check Area 2 form transitions while leaving Area 1 untouched.",
            },
            "artist_notes": (
                "Develop painterly form modeling, mid-tone transitions, and local colour variations inside Area 2 "
                "ONLY, keeping Area 1 modeled and Area 3 in Stage 2's soft-edged foundational oil washes—still before "
                "final crisp detail strokes, airy top-layer dabs, and highlights."
            ),
            "reverse_peel_prompt": (
                "Subtract ONLY the painterly surface brushwork, perforated/dabbed top-layer strokes (extending the "
                "continuous underlying sky, water, wall, or ground wash—NEVER merging sparse foliage/dabs into a solid "
                "opaque block), half-tone subdivisions, and localized colour variations added in Area 2, and soften "
                "solid forms inside Area 2 into Stage 2's softer-edged, loose oil underpainting washes while "
                "preserving Area 2's exact true average local hue, value, and colour temperature. Keep Area 1 100% "
                "untouched and colour-identical with full painterly brushwork intact and keep Area 3 untouched and "
                "colour-identical in soft foundational washes—NEVER make up stuff, add stuff, sharpen blurry dabs "
                "into invented objects, make unnecessary colour changes, relocate, or alter any structure, pose, or "
                "likeness."
            ),
        },
        {
            "key": f"bridge_area_modeling_c_{slot}",
            "title": f"Stage {slot} · Area 3 Form Modeling & Brushwork",
            "session": "Session 4: Area 3",
            "drying_before": "tacky_lean",
            "technique": "opaque_block_in",
            "brush_suggestion": "#6 filbert + #4 flat",
            "line_drawing_aid": {
                "recommended": True,
                "opacity_pct": 35,
                "note": "Check Area 3 placement and forms before painting final crisp details and highlights.",
            },
            "artist_notes": (
                "Develop painterly form modeling, brushwork texture, and local colour variations inside Area 3 "
                "ONLY, keeping Areas 1 and 2 untouched so all three areas now have full painterly modeling just "
                "before final crisp defining details and highlights."
            ),
            "reverse_peel_prompt": (
                "Subtract ONLY the painterly surface brushwork, perforated/dabbed top-layer strokes (extending the "
                "continuous underlying sky, water, wall, or ground wash—NEVER merging sparse foliage/dabs into a solid "
                "opaque block), and localized colour variations added in Area 3, and soften solid forms inside Area 3 "
                "into Stage 2's softer-edged, loose oil underpainting washes while preserving Area 3's exact true "
                "average local hue, value, and colour temperature. Keep Areas 1 and 2 100% untouched and "
                "colour-identical with full painterly brushwork intact—NEVER make up stuff, add stuff, sharpen blurry "
                "dabs into invented objects, make unnecessary colour changes, relocate, or alter any structure, pose, "
                "or likeness."
            ),
        },
    ]
    tpl = templates[total_missing_idx % len(templates)]
    return {
        "stage_index": slot,
        "key": tpl["key"],
        "title": tpl["title"],
        "session": tpl["session"],
        "drying_before": tpl["drying_before"],
        "technique": tpl["technique"],
        "brush_suggestion": tpl["brush_suggestion"],
        "line_drawing_aid": dict(tpl["line_drawing_aid"]),
        "palette_mixes": [],
        "artist_notes": tpl["artist_notes"],
        "reverse_peel_prompt": tpl["reverse_peel_prompt"],
        "image_path": None,
        "line_drawing_path": None,
    }


def _stage_blueprint_lines(target_stages: int, strategy_brief: dict[str, Any] | None = None) -> str:
    """Return an explicit subject-adaptive numbered blueprint for stages 0..target_stages-1."""
    norm_brief = normalize_strategy_brief(strategy_brief) if isinstance(strategy_brief, dict) and strategy_brief else None
    areas = norm_brief["spatial_areas"] if norm_brief else _default_spatial_areas_for_scheme("back_to_front")
    a1, a2, a3 = areas[0], areas[1], areas[2]
    a1_label, a1_desc = a1["label"], a1["zone_elements"]
    a2_label, a2_desc = a2["label"], a2["zone_elements"]
    a3_label, a3_desc = a3["label"], a3["zone_elements"]
    if not norm_brief:
        a1_label, a1_desc = "Area 1", "first spatial zone chosen for this painting"
        a2_label, a2_desc = "Area 2", "second spatial zone chosen for this painting"
        a3_label, a3_desc = "Area 3", "third spatial zone chosen for this painting"

    lines = [
        "- Stage 0 (`toned_ground`): Bare toned linen imprimatura (`reverse_peel_prompt`: \"\").",
    ]
    if target_stages <= 2:
        lines.append(
            f"- Stage {target_stages - 1} (`linear_overstroke`): Finished painting."
        )
        return "\n".join(lines)
    if target_stages == 3:
        lines.extend(
            [
                "- Stage 1 (`thin_wash`): Foundational local-colour washes locked to the finished painting's exact pixel boundaries (`reverse_peel_prompt`: \"\").",
                "- Stage 2 (`linear_overstroke`): Finished painting.",
            ]
        )
        return "\n".join(lines)

    lines.append(
        "- Stage 1 (`underdrawing_wash`, Ground & Big-Shape Outlines): Warm toned ground + faint placement wash "
        "+ coarse main-mass outlines ONLY — zero fine surface detail, branches, facial creases, or small props "
        "(`line_drawing_aid.recommended`: true, `reverse_peel_prompt`: \"\"). Our engine auto-renders Stage 1 "
        "directly from Stage 2 — therefore Stage 2 MUST keep 100% exact structural positions with ZERO invented, "
        "moved, or reshaped elements, or Stage 1 would draw wrong lines that require fixing in later layers."
    )
    lines.append(
        "- Stage 2 (`thin_wash` or `opaque_block_in`, Foundational Oil Washes & Core Value Masses — Preserving Bare "
        "Ground): Soft-edged, loose, brushy oil underpainting washes establishing continuous background/ground planes "
        "and solid primary core masses across 100% of the canvas locked strictly to the EXACT pixel coordinates and "
        "structural boundaries of the finished painting — zero surface brushwork clutter, texture dabs, or fine "
        "details (do NOT waste Stage 3 on another global block-in; Stage 2 IS the unified foundational wash across "
        "all three spatial areas!). NEVER merely blur, defocus, or smudge the painting leaving every leaf dab, window, "
        "shutter, boat, mesh line, or small prop sitting in place! Completely subtract airy/perforated foliage dabs "
        "over sky and walls, floating water-surface dabs/lily pads, open see-through meshes/nets/lattices (NEVER "
        "solidify a net or sparse dabs into an opaque cutout blob!), secondary architectural cutouts (small windows, "
        "shutters, doorway details, chimney pots, roof-tile dashes, wall ivy), small distant craft/props, and thin "
        "over-strokes so continuous unbroken sky/water/wall/ground oil washes with visible bristle brushwork run "
        "cleanly beneath them. Carefully leave bare warm toned ground open wherever toned ground remains visible; "
        "preserve the exact true local hue, value, and colour temperature of every mass from the finished painting "
        "(NO unnecessary colour changes or invented muted/earth underpainting shifts that would force repainting "
        "the colour later); keep authentic soft-edged thin oil paint texture on linen (`NO flat cartoon/vector "
        "cutouts, NO hard-edged gouache polygons, NO out-of-focus camera blur, NO fine details, and NEVER make up, "
        "add, move, resize, or re-compose any structure — nothing may appear in Stage 2 that would draw or paint a "
        "wrong thing requiring fixing in later layers`; `reverse_peel_prompt`: \"\")."
    )

    last_idx = target_stages - 1
    if target_stages == 7:
        lines.extend(
            [
                f"- Stage 3 (`opaque_block_in`, {a1_label} Form Modeling & Brushwork): Develop painterly form "
                f"modeling, brushwork texture, and local colour variations in **Area 1 ({a1_label}: {a1_desc}) "
                "ONLY**, while **Area 2 and Area 3 remain in Stage 2's soft-edged foundational oil washes**. The stage "
                f"`title` MUST name this spatial area (e.g., `Stage 3 · {a1_label}: ...`). `reverse_peel_prompt` "
                "MUST ONLY subtract perforated/dabbed top-layer strokes (extending the continuous sky/water/wall "
                "wash behind them—NEVER turning sparse dabs into a solid opaque block) and painterly modeling/surface "
                f"texture added in {a1_label}, softening solid forms into softer-edged, looser oil underpainting "
                f"washes keeping {a1_label}'s exact true average local hue and value so {a1_label} returns to Stage "
                f"2's soft-edged foundational wash matching {a2_label} and {a3_label}, while keeping {a2_label} and "
                f"{a3_label} 100% untouched and colour-identical (NO unnecessary colour changes, re-tinting, or global "
                "shifts) and NEVER making up stuff, adding stuff, sharpening loose dabs into invented objects, or "
                "changing the structure in any way that means a wrong thing will be drawn or painted requiring fixing "
                "in later layers.",
                f"- Stage 4 (`opaque_block_in`, {a2_label} Form Modeling & Brushwork): Develop painterly form "
                f"modeling, brushwork texture, and local colour variations in **Area 2 ({a2_label}: {a2_desc}) "
                f"ONLY**, while **{a1_label} stays modeled from Stage 3 and {a3_label} remains in Stage 2's "
                f"soft-edged foundational oil washes**. The stage `title` MUST name {a2_label} (e.g., `Stage 4 · "
                f"{a2_label}: ...`). `reverse_peel_prompt` MUST ONLY subtract perforated/dabbed top-layer strokes "
                "(extending the continuous underlying wash—NEVER turning sparse dabs into a solid opaque block) and "
                f"painterly modeling added in {a2_label}, softening solid forms into Stage 2's softer-edged, looser "
                f"oil underpainting washes keeping {a2_label}'s exact true average local hue and value, while keeping "
                f"**{a1_label} 100% untouched and colour-identical with full painterly brushwork intact** and "
                f"**{a3_label} 100% untouched and colour-identical in soft foundational washes**—NO unnecessary "
                "colour changes, and NEVER making up stuff, adding stuff, sharpening loose dabs into invented objects, "
                "or altering structure.",
                f"- Stage 5 (`opaque_block_in`, {a3_label} Form Modeling & Brushwork): Develop painterly form "
                f"modeling, brushwork texture, and local colour variations in **Area 3 ({a3_label}: {a3_desc}) "
                f"ONLY**, while **{a1_label} and {a2_label} stay modeled** (so all 3 areas across the canvas now "
                "have full painterly modeling, just before final crisp top-layer details & highlights). The stage "
                f"`title` MUST name {a3_label} (e.g., `Stage 5 · {a3_label}: ...`). `reverse_peel_prompt` MUST "
                "ONLY subtract perforated/dabbed top-layer strokes (extending the continuous underlying wash—NEVER "
                f"turning sparse dabs into a solid opaque block) and painterly modeling added in {a3_label}, softening "
                f"solid forms into Stage 2's softer-edged, looser oil underpainting washes keeping {a3_label}'s exact "
                f"true average local hue and value, while keeping **{a1_label} and {a2_label} 100% untouched "
                "and colour-identical with full painterly brushwork intact**—NO unnecessary colour changes, NEVER "
                "removing integral body parts, NEVER sharpening loose dabs into invented objects, and NEVER making "
                "up, adding, or changing structure.",
                "- Stage 6 (`linear_overstroke` or `impasto_accent`, Crisp Details, Thin-Brush Over-Strokes & Final "
                "Accents — Finished Painting): Add anything painted LAST with a thin/fine brush directly OVER "
                "already-painted blocks of background colour, clothing, figures, walls, water, or ground — e.g., "
                "open see-through meshes/fishing nets/lattices draped over trousers/laps/ground, thin tubular chair "
                "or wireframe lines, fine calligraphic dark or coloured contours, linear elements crossing planes "
                "(masts, poles, twigs, railings, cords, window bars, roof-tile dashes), crisp micro-details, colour "
                "flashes, and topmost pinpoint impasto highlights unifying all three areas. `reverse_peel_prompt` "
                "MUST ONLY subtract those thin-brush over-strokes, open meshes/nets (reconstructing the continuous "
                "trousers, hands, chairs, walls, or ground visible between every line — NEVER filling a net into a "
                "solid opaque colour blob!), crisp defining details, and topmost pinpoint accents (NEVER delete solid "
                "body masses, boat hulls, soft canopy washes, or whole windows/structures), simplifying the vacated "
                "spots into Stage 5's modeled brushwork while leaving all 3 areas' form modeling and structure 100% intact.",
            ]
        )
    else:
        mid_templates = [
            (
                "opaque_block_in",
                f"{a1_label} Form Modeling & Brushwork",
                f"Painterly form modeling, brushwork texture, and local colour variations in {a1_label} ({a1_desc}) ONLY—keeping remaining areas in Stage 2's soft-edged foundational oil washes.",
                f"ONLY subtract perforated/dabbed top-layer strokes (extending continuous sky/water/wall behind them—NEVER merging sparse dabs into a solid opaque block) and painterly modeling added in {a1_label}, soften solid forms into Stage 2's softer-edged loose oil underpainting washes keeping {a1_label}'s exact true average local hue and value, keep remaining areas 100% untouched and colour-identical, and NEVER make up, add, sharpen loose dabs, or change structure.",
            ),
            (
                "opaque_block_in",
                f"{a2_label} Form Modeling & Brushwork",
                f"Painterly form modeling, brushwork texture, and local colour variations in {a2_label} ({a2_desc}) ONLY—keeping {a1_label} modeled and remaining area in Stage 2's soft-edged foundational oil washes.",
                f"ONLY subtract perforated/dabbed top-layer strokes (extending continuous underlying wash—NEVER merging sparse dabs into a solid opaque block) and painterly modeling added in {a2_label}, softening solid forms into Stage 2's softer-edged loose oil underpainting washes keeping {a2_label}'s exact true average local hue and value while keeping {a1_label} 100% untouched and colour-identical with full brushwork intact—NEVER make up, add, sharpen loose dabs, or change structure.",
            ),
            (
                "opaque_block_in",
                f"{a3_label} Form Modeling & Brushwork",
                f"Painterly form modeling, brushwork texture, and local colour variations in {a3_label} ({a3_desc}) ONLY—completing painterly modeling across all three areas.",
                f"ONLY subtract perforated/dabbed top-layer strokes (extending continuous underlying wash—NEVER merging sparse dabs into a solid opaque block) and painterly modeling added in {a3_label}, softening solid forms into Stage 2's softer-edged loose oil underpainting washes keeping {a3_label}'s exact true average local hue and value while keeping {a1_label} and {a2_label} 100% untouched and colour-identical with full brushwork intact—NEVER remove integral anatomy and NEVER make up, add, sharpen loose dabs, or change structure.",
            ),
        ]
        mid_count = max(0, last_idx - 3)
        for m in range(mid_count):
            s_idx = 3 + m
            tech, heading, add_desc, peel_desc = mid_templates[m % len(mid_templates)]
            lines.append(
                f"- Stage {s_idx} (`{tech}`, {heading}): {add_desc} `reverse_peel_prompt`: {peel_desc}"
            )
        lines.append(
            f"- Stage {last_idx} (`impasto_accent` or `linear_overstroke`, Crisp Details, Thin Overlays & Final "
            "Accents — Finished Painting): Final crisp defining details, thin linear overlays (if present), "
            "vibrant colour flashes/glazes, and topmost dark/light impasto accents. `reverse_peel_prompt`: ONLY "
            "subtract those crisp details, thin overlays (if present), colour flashes, and topmost pinpoint "
            f"dark/light accents, simplifying the tiny spots left behind into Stage {last_idx - 1}'s modeled "
            f"brushwork while leaving Stage {last_idx - 1}'s structure 100% intact."
        )
    return "\n".join(lines)


def normalize_plan_payload(raw_plan: dict[str, Any], target_stages: int = 7) -> dict[str, Any]:
    """Normalize and sanitize VLM-returned stage plan JSON so it always satisfies schema rules."""
    summary = str(raw_plan.get("artist_summary") or "").strip()[:2000]
    raw_ground = raw_plan.get("ground") if isinstance(raw_plan.get("ground"), dict) else {}
    ground = {
        "name": str(raw_ground.get("name") or "Warm Raw-Sienna Linen").strip()[:120],
        "hex": _sanitize_hex(raw_ground.get("hex"), "#C99A6E"),
        "visible_evidence": str(raw_ground.get("visible_evidence") or "").strip()[:500],
    }

    raw_stages = raw_plan.get("stages")
    if not isinstance(raw_stages, list) or len(raw_stages) < 2:
        raise LayerSimError("Gemini planner returned too few painting stages.")

    stages: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_stages[: max(4, min(10, target_stages + 1))]):
        if not isinstance(item, dict):
            continue
        drying = str(item.get("drying_before") or "wet_on_wet").strip().lower()
        if drying not in VALID_DRYING_STATES:
            drying = "let_dry" if "dry" in drying else ("tacky_lean" if "tack" in drying else "wet_on_wet")

        technique = str(item.get("technique") or ("toned_ground" if idx == 0 else "opaque_block_in")).strip().lower()
        if technique not in VALID_TECHNIQUES:
            technique = "toned_ground" if idx == 0 else "opaque_block_in"

        raw_aid = item.get("line_drawing_aid") if isinstance(item.get("line_drawing_aid"), dict) else {}
        try:
            opacity_pct = max(0, min(80, int(raw_aid.get("opacity_pct", 35))))
        except (TypeError, ValueError):
            opacity_pct = 35
        line_aid = {
            "recommended": bool(raw_aid.get("recommended", False)),
            "opacity_pct": opacity_pct,
            "note": str(raw_aid.get("note") or "").strip()[:300],
        }

        mixes: list[dict[str, str]] = []
        raw_mixes = item.get("palette_mixes")
        if isinstance(raw_mixes, list):
            for mx in raw_mixes[:8]:
                if not isinstance(mx, dict):
                    continue
                mixes.append(
                    {
                        "name": str(mx.get("name") or "Mix").strip()[:120],
                        "hex": _sanitize_hex(mx.get("hex"), "#8C857B"),
                        "mix_recipe": str(mx.get("mix_recipe") or "").strip()[:300],
                        "role": str(mx.get("role") or "").strip()[:120],
                    }
                )

        title = str(item.get("title") or f"Stage {idx}").strip()[:160]
        stages.append(
            {
                "stage_index": idx,
                "key": str(item.get("key") or f"stage_{idx}").strip()[:64],
                "title": title,
                "session": str(item.get("session") or ("Prep" if idx == 0 else "Session 1: Underpainting")).strip()[:120],
                "drying_before": drying,
                "technique": technique,
                "brush_suggestion": str(item.get("brush_suggestion") or "#8 flat hog bristle").strip()[:160],
                "line_drawing_aid": line_aid,
                "palette_mixes": mixes,
                "artist_notes": str(item.get("artist_notes") or "").strip()[:1200],
                "reverse_peel_prompt": "" if idx <= 1 else str(item.get("reverse_peel_prompt") or "").strip()[:1500],
                "image_path": None,
                "line_drawing_path": (
                    item.get("line_drawing_path") if isinstance(item.get("line_drawing_path"), str) else None
                ),
            }
        )

    if len(stages) < 3:
        raise LayerSimError("Gemini planner returned fewer than 3 usable stages.")

    # Guarantee exact stage count when targeting 6+ stages so Gemini can never collapse jumps
    if target_stages >= 6:
        if len(stages) > target_stages:
            stages = stages[: target_stages - 1] + [stages[-1]]
        else:
            missing_idx = 0
            while len(stages) < target_stages:
                insert_at = min(3 + missing_idx, len(stages) - 1)
                bridge = _make_bridge_stage(insert_at, missing_idx)
                stages.insert(insert_at, bridge)
                missing_idx += 1
        for i, st in enumerate(stages):
            st["stage_index"] = i
            if re.match(r"^Stage\s+\d+\s*[·:-]?\s*", st["title"], flags=re.IGNORECASE):
                st["title"] = re.sub(
                    r"^Stage\s+\d+\s*[·:-]?\s*",
                    f"Stage {i} · ",
                    st["title"],
                    count=1,
                    flags=re.IGNORECASE,
                )

    # Ensure Stage 0 represents the toned ground
    stages[0]["technique"] = "toned_ground"
    stages[0]["reverse_peel_prompt"] = ""
    if not stages[0]["palette_mixes"]:
        stages[0]["palette_mixes"] = [
            {
                "name": ground["name"],
                "hex": ground["hex"],
                "mix_recipe": "Thin raw sienna / burnt umber wash wiped lightly over primed linen",
                "role": "Toned ground",
            }
        ]

    has_underdrawing = len(stages) >= 4 and (
        target_stages >= 5 or stages[1]["technique"] == "underdrawing_wash"
    )
    if has_underdrawing:
        stages[1]["technique"] = "underdrawing_wash"
        stages[1]["line_drawing_aid"]["recommended"] = True
        stages[1]["reverse_peel_prompt"] = ""
        stages[2]["reverse_peel_prompt"] = ""
        peel_start_idx = 3
    else:
        stages[1]["reverse_peel_prompt"] = ""
        peel_start_idx = 2

    # Ensure later stages have non-empty reverse peel guidance
    for idx in range(peel_start_idx, len(stages)):
        if not stages[idx]["reverse_peel_prompt"]:
            stages[idx]["reverse_peel_prompt"] = (
                f"Subtract ONLY the paint strokes and elements added in stage '{stages[idx]['title']}', "
                "and simplify ONLY the space left behind by any removed object seamlessly into the surrounding "
                "continuous underlying wash. NEVER make up stuff, add stuff, or change any remaining structure."
            )

    return {
        "artist_summary": summary,
        "ground": ground,
        "stages": stages,
    }


def _dedupe_models(primary: str, fallbacks: tuple[str, ...]) -> list[str]:
    ordered: list[str] = []
    for name in (primary, *fallbacks):
        clean = name.strip()
        if clean and clean not in ordered:
            ordered.append(clean)
    return ordered


def _check_cancelled(cancel_event: threading.Event | None, stage_index: int | None = None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise LayerSimError(
            "Rendering was cancelled.",
            code="cancelled",
            retryable=False,
            stage_index=stage_index,
        )


def _extract_gemini_error_snippet(res: httpx.Response) -> str:
    try:
        parsed = res.json()
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])[:260]
    except Exception:
        pass
    return (res.text or "").strip()[:260]


def _extract_usage_and_finish(data: dict[str, Any]) -> tuple[str | None, str | None, dict[str, int]]:
    prompt_fb = data.get("promptFeedback") if isinstance(data.get("promptFeedback"), dict) else {}
    block_reason = prompt_fb.get("blockReason")
    finish_reason = None
    cands = data.get("candidates")
    if isinstance(cands, list) and cands and isinstance(cands[0], dict):
        finish_reason = cands[0].get("finishReason")
    usage_raw = data.get("usageMetadata") if isinstance(data.get("usageMetadata"), dict) else {}
    usage: dict[str, int] = {}
    for k in ("promptTokenCount", "candidatesTokenCount", "totalTokenCount"):
        if isinstance(usage_raw.get(k), int):
            usage[k] = usage_raw[k]
    return (
        str(block_reason) if block_reason else None,
        str(finish_reason) if finish_reason else None,
        usage,
    )


def _retry_sleep(delay_s: float, cancel_event: threading.Event | None, stage_index: int | None) -> None:
    if delay_s <= 0:
        _check_cancelled(cancel_event, stage_index)
        return
    if cancel_event is not None:
        if cancel_event.wait(delay_s):
            _check_cancelled(cancel_event, stage_index)
    else:
        time.sleep(delay_s)


_DAILY_QUOTA_LOCK = threading.Lock()
_DAILY_QUOTA_COOLDOWN_UNTIL: dict[str, float] = {}


def _post_gemini_with_fallback(
    *,
    phase: str,
    candidates: list[str],
    headers: dict[str, str],
    build_body: Callable[[bool], dict[str, Any]],
    stage_index: int | None = None,
    transport: httpx.BaseTransport | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    deadline_s: float = 95.0,
    max_retries: int = 2,
    require_image: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """
    Call Gemini REST with 404 model fallback, daily-quota 429 cooldown failover, 400 imageConfig
    fallback, bounded transient retries (429/5xx/timeouts), strict wall-clock budget, and structured
    logging/metrics.
    """
    t_start = time.monotonic()
    total_attempts = 0
    backoff_base = (2.0, 5.0)
    last_error: LayerSimError | None = None

    for model_idx, model_name in enumerate(candidates):
        _check_cancelled(cancel_event, stage_index)
        if transport is None and model_idx + 1 < len(candidates):
            with _DAILY_QUOTA_LOCK:
                cooldown_until = _DAILY_QUOTA_COOLDOWN_UNTIL.get(model_name, 0.0)
            if cooldown_until > time.monotonic():
                _log.info(
                    "gemini_model_cooldown_skip",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "next_model": candidates[model_idx + 1],
                        "cooldown_remaining_s": int(round(cooldown_until - time.monotonic())),
                    },
                )
                continue
        include_img_cfg = True
        retried_without_img_cfg = False
        attempt = 0

        while attempt <= max_retries:
            _check_cancelled(cancel_event, stage_index)
            remaining = deadline_s - (time.monotonic() - t_start)
            if remaining <= 2.0:
                raise LayerSimError(
                    f"Gemini {phase} exceeded the {int(deadline_s)}s time budget.",
                    code="gemini_timeout",
                    http_status=504,
                    retryable=True,
                    model=model_name,
                    stage_index=stage_index,
                )

            attempt += 1
            total_attempts += 1
            read_timeout = min(65.0, max(10.0, remaining))
            timeout = httpx.Timeout(connect=10.0, read=read_timeout, write=30.0, pool=10.0)
            url = f"{GEMINI_API_BASE}/{model_name}:generateContent"
            body = build_body(include_img_cfg)
            payload_kb = round(len(json.dumps(body)) / 1024.0, 1)

            t_call = time.perf_counter()
            try:
                with httpx.Client(timeout=timeout, transport=transport) as client:
                    res = client.post(url, headers=headers, json=body)
            except httpx.TimeoutException as exc:
                elapsed_s = time.perf_counter() - t_call
                GEMINI_CALLS_TOTAL.labels(phase=phase, model=model_name, status_class="timeout").inc()
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="timeout").observe(elapsed_s)
                _log.warning(
                    "gemini_timeout",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "attempt": attempt,
                        "elapsed_ms": int(round(elapsed_s * 1000)),
                        "read_timeout_s": round(read_timeout, 1),
                        "payload_kb": payload_kb,
                    },
                )
                last_error = LayerSimError(
                    f"Gemini timed out after {int(round(elapsed_s))}s on {model_name}.",
                    code="gemini_timeout",
                    http_status=504,
                    retryable=True,
                    model=model_name,
                    stage_index=stage_index,
                )
                if attempt <= max_retries and (deadline_s - (time.monotonic() - t_start)) > 8.0:
                    delay = 0.0 if transport is not None else backoff_base[min(attempt - 1, len(backoff_base) - 1)] + random.uniform(0.0, 0.8)
                    if on_progress:
                        on_progress(
                            {
                                "event": "retrying",
                                "stage_index": stage_index,
                                "attempt": attempt + 1,
                                "max_attempts": max_retries + 1,
                                "reason": "timeout",
                                "label": f"Gemini timed out — retrying in {int(round(delay))}s (attempt {attempt + 1}/{max_retries + 1})…",
                            }
                        )
                    _retry_sleep(delay, cancel_event, stage_index)
                    continue
                if model_idx + 1 < len(candidates) and (deadline_s - (time.monotonic() - t_start)) > 15.0:
                    _log.warning(
                        "gemini_model_timeout_fallback",
                        extra={
                            "phase": phase,
                            "stage": stage_index,
                            "model": model_name,
                            "next_model": candidates[model_idx + 1],
                        },
                    )
                    break
                raise last_error from exc
            except httpx.RequestError as exc:
                elapsed_s = time.perf_counter() - t_call
                GEMINI_CALLS_TOTAL.labels(phase=phase, model=model_name, status_class="network_error").inc()
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="network_error").observe(elapsed_s)
                _log.warning(
                    "gemini_network_error",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "attempt": attempt,
                        "elapsed_ms": int(round(elapsed_s * 1000)),
                        "err": str(exc)[:240],
                    },
                )
                last_error = LayerSimError(
                    f"Network error contacting Gemini ({type(exc).__name__}).",
                    code="gemini_network_error",
                    http_status=502,
                    retryable=True,
                    model=model_name,
                    stage_index=stage_index,
                )
                if attempt <= max_retries and (deadline_s - (time.monotonic() - t_start)) > 8.0:
                    delay = 0.0 if transport is not None else backoff_base[min(attempt - 1, len(backoff_base) - 1)] + random.uniform(0.0, 0.8)
                    if on_progress:
                        on_progress(
                            {
                                "event": "retrying",
                                "stage_index": stage_index,
                                "attempt": attempt + 1,
                                "max_attempts": max_retries + 1,
                                "reason": "network_error",
                                "label": f"Network hiccup — retrying in {int(round(delay))}s (attempt {attempt + 1}/{max_retries + 1})…",
                            }
                        )
                    _retry_sleep(delay, cancel_event, stage_index)
                    continue
                if model_idx + 1 < len(candidates) and (deadline_s - (time.monotonic() - t_start)) > 15.0:
                    _log.warning(
                        "gemini_model_timeout_fallback",
                        extra={
                            "phase": phase,
                            "stage": stage_index,
                            "model": model_name,
                            "next_model": candidates[model_idx + 1],
                        },
                    )
                    break
                raise last_error from exc

            elapsed_s = time.perf_counter() - t_call
            elapsed_ms = int(round(elapsed_s * 1000))
            add_server_timing("gemini", elapsed_s * 1000.0)
            status_code = res.status_code
            status_class = f"{status_code // 100}xx"
            GEMINI_CALLS_TOTAL.labels(phase=phase, model=model_name, status_class=status_class).inc()

            if status_code == 404:
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="404_fallback").observe(elapsed_s)
                snippet = _extract_gemini_error_snippet(res)
                _log.warning(
                    "gemini_model_404_fallback",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "next_model": candidates[model_idx + 1] if model_idx + 1 < len(candidates) else None,
                        "elapsed_ms": elapsed_ms,
                        "detail": snippet,
                    },
                )
                last_error = LayerSimError(
                    f"Gemini model '{model_name}' is unavailable (404): {snippet}",
                    code="gemini_model_not_found",
                    http_status=404,
                    retryable=False,
                    model=model_name,
                    stage_index=stage_index,
                )
                break  # move to next fallback model immediately

            if status_code == 400 and include_img_cfg and not retried_without_img_cfg and "imageConfig" in (res.text or ""):
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="400_imgcfg_retry").observe(elapsed_s)
                _log.info(
                    "gemini_retry_without_image_config",
                    extra={"phase": phase, "stage": stage_index, "model": model_name, "elapsed_ms": elapsed_ms},
                )
                include_img_cfg = False
                retried_without_img_cfg = True
                attempt -= 1  # config negotiation doesn't burn a transient retry slot
                continue

            if status_code == 402:
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="402_credits").observe(elapsed_s)
                snippet = _extract_gemini_error_snippet(res)
                _log.error(
                    "gemini_credits_depleted",
                    extra={"phase": phase, "stage": stage_index, "model": model_name, "detail": snippet},
                )
                raise LayerSimError(
                    "Google AI Studio prepayment credits are depleted (HTTP 402). Top up credits to continue.",
                    code="gemini_credits_depleted",
                    http_status=402,
                    retryable=False,
                    model=model_name,
                    stage_index=stage_index,
                )

            if status_code in (401, 403):
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="auth_error").observe(elapsed_s)
                snippet = _extract_gemini_error_snippet(res)
                _log.error(
                    "gemini_auth_error",
                    extra={"phase": phase, "stage": stage_index, "model": model_name, "status": status_code, "detail": snippet},
                )
                raise LayerSimError(
                    f"Gemini rejected the API key or project permissions (HTTP {status_code}): {snippet}",
                    code="gemini_auth_error",
                    http_status=status_code,
                    retryable=False,
                    model=model_name,
                    stage_index=stage_index,
                )

            if status_code in _RETRYABLE_HTTP_CODES:
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome=f"http_{status_code}").observe(elapsed_s)
                snippet = _extract_gemini_error_snippet(res)
                code_name = "gemini_rate_limit" if status_code == 429 else "gemini_overloaded"
                _log.warning(
                    "gemini_transient_http_error",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "status": status_code,
                        "attempt": attempt,
                        "elapsed_ms": elapsed_ms,
                        "detail": snippet,
                    },
                )
                last_error = LayerSimError(
                    f"Gemini temporarily unavailable (HTTP {status_code} on {model_name}): {snippet}",
                    code=code_name,
                    http_status=status_code,
                    retryable=True,
                    model=model_name,
                    stage_index=stage_index,
                )
                raw_err_lower = (res.text or "").lower()
                is_daily_quota = status_code == 429 and any(
                    tok in raw_err_lower for tok in ("per_day", "requests per day", "per_model_per_day")
                )
                if is_daily_quota:
                    if transport is None:
                        with _DAILY_QUOTA_LOCK:
                            _DAILY_QUOTA_COOLDOWN_UNTIL[model_name] = time.monotonic() + 900.0
                    if model_idx + 1 < len(candidates):
                        _log.warning(
                            "gemini_model_429_quota_fallback",
                            extra={
                                "phase": phase,
                                "stage": stage_index,
                                "model": model_name,
                                "next_model": candidates[model_idx + 1],
                                "detail": snippet,
                            },
                        )
                        break
                if attempt <= max_retries and (deadline_s - (time.monotonic() - t_start)) > 8.0:
                    delay = 0.0 if transport is not None else backoff_base[min(attempt - 1, len(backoff_base) - 1)] + random.uniform(0.0, 0.8)
                    if on_progress:
                        on_progress(
                            {
                                "event": "retrying",
                                "stage_index": stage_index,
                                "attempt": attempt + 1,
                                "max_attempts": max_retries + 1,
                                "http_status": status_code,
                                "reason": code_name,
                                "label": f"Gemini busy (HTTP {status_code}) — retrying in {int(round(delay))}s (attempt {attempt + 1}/{max_retries + 1})…",
                            }
                        )
                    _retry_sleep(delay, cancel_event, stage_index)
                    continue
                if model_idx + 1 < len(candidates) and (deadline_s - (time.monotonic() - t_start)) > 12.0:
                    _log.warning(
                        "gemini_model_transient_fallback",
                        extra={
                            "phase": phase,
                            "stage": stage_index,
                            "model": model_name,
                            "status": status_code,
                            "next_model": candidates[model_idx + 1],
                        },
                    )
                    break
                raise last_error

            if status_code >= 400:
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome=f"http_{status_code}").observe(elapsed_s)
                snippet = _extract_gemini_error_snippet(res)
                _log.error(
                    "gemini_client_error",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "status": status_code,
                        "elapsed_ms": elapsed_ms,
                        "detail": snippet,
                    },
                )
                raise LayerSimError(
                    f"Gemini {phase} failed (HTTP {status_code}): {snippet}",
                    code="gemini_bad_request",
                    http_status=status_code,
                    retryable=False,
                    model=model_name,
                    stage_index=stage_index,
                )

            try:
                data = res.json()
            except ValueError as exc:
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="invalid_json").observe(elapsed_s)
                raise LayerSimError(
                    "Gemini returned malformed JSON.",
                    code="gemini_bad_response",
                    http_status=502,
                    retryable=True,
                    model=model_name,
                    stage_index=stage_index,
                ) from exc

            block_reason, finish_reason, usage = _extract_usage_and_finish(data)
            if block_reason or (finish_reason in _SAFETY_FINISH_REASONS):
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="safety_blocked").observe(elapsed_s)
                reason_lbl = block_reason or finish_reason or "SAFETY"
                _log.warning(
                    "gemini_safety_blocked",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "reason": reason_lbl,
                        "elapsed_ms": elapsed_ms,
                    },
                )
                raise LayerSimError(
                    f"Gemini blocked this stage under content policy ({reason_lbl}). Try adjusting the stage peel prompt.",
                    code="gemini_safety_blocked",
                    http_status=422,
                    retryable=False,
                    model=model_name,
                    stage_index=stage_index,
                )

            if require_image and not _has_inline_image(data):
                GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="no_image").observe(elapsed_s)
                text_hint = _extract_text_preview(data)
                _log.warning(
                    "gemini_no_image_returned",
                    extra={
                        "phase": phase,
                        "stage": stage_index,
                        "model": model_name,
                        "attempt": attempt,
                        "finish_reason": finish_reason,
                        "elapsed_ms": elapsed_ms,
                        "text_hint": text_hint,
                    },
                )
                last_error = LayerSimError(
                    f"Gemini returned text instead of an edited image ({finish_reason or 'no_image'})."
                    + (f" Note: {text_hint}" if text_hint else ""),
                    code="gemini_no_image",
                    http_status=502,
                    retryable=True,
                    model=model_name,
                    stage_index=stage_index,
                )
                if attempt <= 1 and attempt <= max_retries and (deadline_s - (time.monotonic() - t_start)) > 12.0:
                    delay = 0.0 if transport is not None else 2.0
                    if on_progress:
                        on_progress(
                            {
                                "event": "retrying",
                                "stage_index": stage_index,
                                "attempt": attempt + 1,
                                "max_attempts": 2,
                                "reason": "no_image",
                                "label": "Gemini returned no image — retrying stage once…",
                            }
                        )
                    _retry_sleep(delay, cancel_event, stage_index)
                    continue
                raise last_error

            GEMINI_CALL_DURATION.labels(phase=phase, model=model_name, outcome="ok").observe(elapsed_s)
            _log.info(
                "gemini_call_ok",
                extra={
                    "phase": phase,
                    "stage": stage_index,
                    "model": model_name,
                    "attempt": attempt,
                    "total_attempts": total_attempts,
                    "elapsed_ms": elapsed_ms,
                    "payload_kb": payload_kb,
                    "finish_reason": finish_reason,
                    "tokens": usage,
                    "rss_mb": get_rss_mb(),
                },
            )
            return data, {
                "model": model_name,
                "attempts": total_attempts,
                "elapsed_ms": elapsed_ms,
                "finish_reason": finish_reason,
                "tokens": usage,
            }

    if last_error is not None:
        raise last_error
    raise LayerSimError(
        f"Gemini {phase} failed: no available models.",
        code="gemini_model_not_found",
        http_status=404,
        stage_index=stage_index,
    )


def _has_inline_image(data: dict[str, Any]) -> bool:
    try:
        parts = data["candidates"][0]["content"]["parts"]
    except (KeyError, IndexError, TypeError):
        return False
    for part in parts:
        if not isinstance(part, dict):
            continue
        inline = part.get("inlineData") or part.get("inline_data")
        if isinstance(inline, dict) and inline.get("data"):
            return True
    return False


def _extract_text_preview(data: dict[str, Any]) -> str:
    try:
        parts = data["candidates"][0]["content"]["parts"]
        text = " ".join(str(p.get("text", "")).strip() for p in parts if isinstance(p, dict) and p.get("text"))
        return text.strip()[:180]
    except Exception:
        return ""


def _clean_str_list(raw: Any, *, max_items: int = 8, max_len: int = 240) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw:
        if isinstance(item, dict):
            desc = str(item.get("description") or item.get("label") or item.get("element") or "").strip()
            under = str(item.get("underlying_surface") or item.get("background") or "").strip()
            s = f"{desc} (over {under})" if (desc and under) else desc
        else:
            s = str(item or "").strip()
        if s:
            out.append(s[:max_len])
        if len(out) >= max_items:
            break
    return out


def _sanitize_box_2d(raw_box: Any) -> list[int] | None:
    """Validate and clamp a [ymin, xmin, ymax, xmax] box in 0..1000 normalized coordinates."""
    if not isinstance(raw_box, (list, tuple)) or len(raw_box) < 4:
        return None
    try:
        vals = [int(round(max(0.0, min(1000.0, float(v))))) for v in raw_box[:4]]
    except (TypeError, ValueError):
        return None
    ymin, xmin, ymax, xmax = vals
    if ymin > ymax:
        ymin, ymax = ymax, ymin
    if xmin > xmax:
        xmin, xmax = xmax, xmin
    if (ymax - ymin) < 25 or (xmax - xmin) < 25:
        return None
    return [ymin, xmin, ymax, xmax]


def _normalize_thin_overlay_regions(
    raw_regions: Any,
    raw_legacy: Any,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Parse structured thin-brush over-stroke regions (with optional box_2d) plus legacy string list."""
    regions: list[dict[str, Any]] = []
    legacy_strings: list[str] = []

    def _add_dict(item: dict[str, Any]) -> None:
        desc = str(item.get("description") or item.get("label") or item.get("element") or "").strip()[:240]
        if not desc:
            return
        underlying = str(item.get("underlying_surface") or item.get("background") or "").strip()[:200]
        box = _sanitize_box_2d(item.get("box_2d"))
        regions.append({"description": desc, "underlying_surface": underlying, "box_2d": box})
        display = f"{desc} (painted over {underlying})" if underlying else desc
        legacy_strings.append(display[:240])

    if isinstance(raw_regions, list):
        for entry in raw_regions:
            if isinstance(entry, dict):
                _add_dict(entry)
            elif isinstance(entry, str) and entry.strip():
                desc = entry.strip()[:240]
                regions.append({"description": desc, "underlying_surface": "", "box_2d": None})
                legacy_strings.append(desc)
            if len(regions) >= 5:
                break

    if isinstance(raw_legacy, list):
        seen_lower = {r["description"].lower() for r in regions} | {s.lower() for s in legacy_strings}
        for entry in raw_legacy:
            if len(regions) >= 5:
                break
            if isinstance(entry, dict):
                desc = str(entry.get("description") or entry.get("label") or "").strip()
                if desc and desc.lower() not in seen_lower:
                    _add_dict(entry)
                    seen_lower.add(desc.lower())
                    seen_lower.add(legacy_strings[-1].lower())
            elif isinstance(entry, str) and entry.strip():
                desc = entry.strip()[:240]
                if desc.lower() not in seen_lower:
                    regions.append({"description": desc, "underlying_surface": "", "box_2d": None})
                    legacy_strings.append(desc)
                    seen_lower.add(desc.lower())

    return regions[:5], legacy_strings[:5]


def _box_iou(a: list[int], b: list[int]) -> float:
    iy0 = max(a[0], b[0])
    ix0 = max(a[1], b[1])
    iy1 = min(a[2], b[2])
    ix1 = min(a[3], b[3])
    inter = max(0, iy1 - iy0) * max(0, ix1 - ix0)
    if inter <= 0:
        return 0.0
    area_a = max(1, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1, (b[2] - b[0]) * (b[3] - b[1]))
    return float(inter) / float(area_a + area_b - inter)


def extract_thin_overlay_crops(
    source_rgb: np.ndarray,
    strategy_brief: dict[str, Any] | None,
    *,
    max_crops: int = 2,
) -> list[dict[str, Any]]:
    """
    Extract zoomed JPEG detail crops for Phase 0 localized thin-brush over-stroke bounding boxes
    (skipping near-full-canvas boxes) so the S6 -> S5 peel can clearly inspect fine nets, meshes,
    contours, and thin lines.
    """
    if not isinstance(strategy_brief, dict) or not strategy_brief or max_crops <= 0:
        return []
    norm = normalize_strategy_brief(strategy_brief)
    h, w = source_rgb.shape[:2]
    if h < 16 or w < 16:
        return []

    kept_boxes: list[list[int]] = []
    crops: list[dict[str, Any]] = []
    for region in norm.get("thin_overlay_regions") or []:
        if len(crops) >= max_crops:
            break
        box = _sanitize_box_2d(region.get("box_2d"))
        if box is None:
            continue
        ymin, xmin, ymax, xmax = box
        area_frac = ((ymax - ymin) * (xmax - xmin)) / 1_000_000.0
        if area_frac > 0.48:
            continue
        # Add 6% contextual margin (min 25 normalized units) on all 4 sides
        margin_y = max(25, int(round((ymax - ymin) * 0.06)))
        margin_x = max(25, int(round((xmax - xmin) * 0.06)))
        exp_box = [
            max(0, ymin - margin_y),
            max(0, xmin - margin_x),
            min(1000, ymax + margin_y),
            min(1000, xmax + margin_x),
        ]
        if any(_box_iou(exp_box, prev) > 0.45 for prev in kept_boxes):
            continue
        y0 = max(0, min(h - 1, int(round(exp_box[0] * h / 1000.0))))
        x0 = max(0, min(w - 1, int(round(exp_box[1] * w / 1000.0))))
        y1 = max(y0 + 1, min(h, int(round(exp_box[2] * h / 1000.0))))
        x1 = max(x0 + 1, min(w, int(round(exp_box[3] * w / 1000.0))))
        if (y1 - y0) < 12 or (x1 - x0) < 12:
            continue

        crop = source_rgb[y0:y1, x0:x1]
        longest = max(crop.shape[:2])
        if longest < 320:
            scale = 384.0 / float(longest)
            crop = cv2.resize(
                crop,
                (max(16, int(round(crop.shape[1] * scale))), max(16, int(round(crop.shape[0] * scale)))),
                interpolation=cv2.INTER_CUBIC,
            )
        elif longest > 640:
            scale = 640.0 / float(longest)
            crop = cv2.resize(
                crop,
                (max(16, int(round(crop.shape[1] * scale))), max(16, int(round(crop.shape[0] * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        jpg = _encode_rgb_to_jpeg_bytes(crop, quality=90)
        kept_boxes.append(exp_box)
        crops.append(
            {
                "description": str(region.get("description") or "").strip(),
                "underlying_surface": str(region.get("underlying_surface") or "").strip(),
                "box_2d": exp_box,
                "b64_jpeg": base64.b64encode(jpg).decode("ascii"),
            }
        )
    return crops


def _default_spatial_scheme_for_genre(genre: str) -> str:
    if genre in {"portrait", "figure", "still_life", "wildlife"}:
        return "surroundings_to_focal"
    if genre == "abstract":
        return "top_to_bottom"
    return "back_to_front"


def _default_spatial_areas_for_scheme(scheme: str) -> list[dict[str, str]]:
    defaults: dict[str, list[dict[str, str]]] = {
        "back_to_front": [
            {"label": "Background", "zone_elements": "Sky, distant horizon, and farthest background planes"},
            {"label": "Middle Ground", "zone_elements": "Mid-distance structures, main midground masses, or water/mid-plane"},
            {"label": "Foreground", "zone_elements": "Nearest ground plane, lower canvas edge, and closest foreground forms"},
        ],
        "left_to_right": [
            {"label": "Left Area", "zone_elements": "Left third of the composition following natural painted shapes"},
            {"label": "Middle Area", "zone_elements": "Central third of the composition following natural painted shapes"},
            {"label": "Right Area", "zone_elements": "Right third of the composition following natural painted shapes"},
        ],
        "right_to_left": [
            {"label": "Right Area", "zone_elements": "Right third of the composition following natural painted shapes"},
            {"label": "Middle Area", "zone_elements": "Central third of the composition following natural painted shapes"},
            {"label": "Left Area", "zone_elements": "Left third of the composition following natural painted shapes"},
        ],
        "top_to_bottom": [
            {"label": "Upper Area", "zone_elements": "Upper band of the canvas following natural painted shapes"},
            {"label": "Middle Area", "zone_elements": "Middle band of the canvas following natural painted shapes"},
            {"label": "Lower Area", "zone_elements": "Lower band of the canvas following natural painted shapes"},
        ],
        "surroundings_to_focal": [
            {"label": "Background & Surroundings", "zone_elements": "Outer background, backdrop, and ambient edges around the subject"},
            {"label": "Supporting & Outer Forms", "zone_elements": "Clothing, secondary props, torso, or supporting outer masses"},
            {"label": "Primary Focal Subject", "zone_elements": "Main hero focal area (e.g., face/head/hands or central focal object)"},
        ],
    }
    chosen = defaults.get(scheme, defaults["back_to_front"])
    return [dict(item) for item in chosen]


def _sanitize_polygons(raw_polys: Any) -> list[list[list[float]]]:
    if not isinstance(raw_polys, list):
        return []
    out: list[list[list[float]]] = []
    for poly in raw_polys[:4]:
        if not isinstance(poly, list) or len(poly) < 3:
            continue
        pts: list[list[float]] = []
        for pt in poly[:64]:
            if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                try:
                    x = max(0.0, min(1000.0, float(pt[0])))
                    y = max(0.0, min(1000.0, float(pt[1])))
                    pts.append([round(x, 1), round(y, 1)])
                except (TypeError, ValueError):
                    continue
        if len(pts) >= 3:
            out.append(pts)
    return out


def _normalize_spatial_areas(raw_areas: Any, scheme: str) -> list[dict[str, Any]]:
    fallbacks = _default_spatial_areas_for_scheme(scheme)
    parsed: list[dict[str, Any]] = []
    if isinstance(raw_areas, list):
        for item in raw_areas[:3]:
            if isinstance(item, dict):
                label = str(item.get("label") or item.get("name") or "").strip()[:80]
                zone = str(item.get("zone_elements") or item.get("elements") or item.get("description") or "").strip()[:280]
                polys = _sanitize_polygons(item.get("polygons"))
                if label or zone:
                    idx = len(parsed)
                    parsed.append(
                        {
                            "label": label or fallbacks[idx]["label"],
                            "zone_elements": zone or fallbacks[idx]["zone_elements"],
                            "polygons": polys,
                        }
                    )
            elif isinstance(item, str):
                s = item.strip()
                if not s:
                    continue
                idx = len(parsed)
                if ":" in s:
                    lbl, desc = s.split(":", 1)
                    parsed.append(
                        {
                            "label": lbl.strip()[:80] or fallbacks[idx]["label"],
                            "zone_elements": desc.strip()[:280] or fallbacks[idx]["zone_elements"],
                            "polygons": [],
                        }
                    )
                else:
                    parsed.append(
                        {
                            "label": fallbacks[idx]["label"],
                            "zone_elements": s[:280],
                            "polygons": [],
                        }
                    )
    while len(parsed) < 3:
        fb = dict(fallbacks[len(parsed)])
        fb["polygons"] = []
        parsed.append(fb)
    return parsed[:3]


def _scheme_prior_zone_map(h: int, w: int, scheme: str) -> np.ndarray:
    """Return uint8 spatial zone labels {0, 1, 2} from the composition's build-up scheme."""
    labels = np.zeros((h, w), dtype=np.uint8)
    if scheme in ("back_to_front", "top_to_bottom"):
        y1 = int(round(h * 0.35))
        y2 = int(round(h * 0.68))
        labels[y1:y2, :] = 1
        labels[y2:, :] = 2
    elif scheme == "left_to_right":
        x1 = int(round(w * 0.34))
        x2 = int(round(w * 0.67))
        labels[:, x1:x2] = 1
        labels[:, x2:] = 2
    elif scheme == "right_to_left":
        x1 = int(round(w * 0.33))
        x2 = int(round(w * 0.66))
        labels[:, x1:x2] = 1
        labels[:, :x1] = 2
    elif scheme == "surroundings_to_focal":
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        cx, cy = w * 0.50, h * 0.42
        rx, ry = max(1.0, w * 0.27), max(1.0, h * 0.28)
        ell = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
        supporting = (ell <= 1.65) | ((yy >= h * 0.55) & (np.abs(xx - w * 0.50) <= w * 0.42))
        labels[supporting] = 1
        labels[ell <= 1.0] = 2
    else:
        y1 = int(round(h * 0.35))
        y2 = int(round(h * 0.68))
        labels[y1:y2, :] = 1
        labels[y2:, :] = 2
    return labels


def compute_spatial_zone_weights(
    ref_rgb: np.ndarray,
    strategy_brief: dict[str, Any] | None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, Any]]:
    """
    Compute SLIC-snapped, softly feathered OKLab compositing weights (W1, W2, W3) summing to 1.0
    so regional stages S3 and S4 isolate each spatial zone without drifting frozen areas.
    """
    from scipy.ndimage import distance_transform_edt
    from skimage.segmentation import slic

    h, w = ref_rgb.shape[:2]
    norm = normalize_strategy_brief(strategy_brief or {})
    scheme = norm["spatial_scheme"]
    areas = norm["spatial_areas"]

    scale = min(1.0, 320.0 / float(max(1, max(h, w))))
    sh = max(24, int(round(h * scale)))
    sw = max(24, int(round(w * scale)))
    small_ref = (
        cv2.resize(ref_rgb, (sw, sh), interpolation=cv2.INTER_AREA)
        if (sh, sw) != (h, w)
        else ref_rgb
    )

    source = "scheme_prior_slic"
    zone_map: np.ndarray | None = None

    valid_zone_polys = [bool(a.get("polygons")) for a in areas]
    if sum(valid_zone_polys) >= 2:
        layer_masks: list[np.ndarray] = []
        total_claimed = np.zeros((sh, sw), dtype=bool)
        for a in areas:
            m = np.zeros((sh, sw), dtype=np.uint8)
            for poly in a.get("polygons") or []:
                pts = np.array(
                    [[int(round((p[0] / 1000.0) * (sw - 1))), int(round((p[1] / 1000.0) * (sh - 1)))] for p in poly],
                    dtype=np.int32,
                )
                if len(pts) >= 3:
                    cv2.fillPoly(m, [pts], 1)
            mask_b = m > 0
            layer_masks.append(mask_b)
            total_claimed |= mask_b

        if float(total_claimed.mean()) >= 0.25:
            # Resolve overlaps in priority order 2 > 1 > 0 so focal/foreground zones win ties
            claimed_lbl = np.full((sh, sw), -1, dtype=np.int32)
            for idx in (0, 1, 2):
                claimed_lbl[layer_masks[idx]] = idx
            if not (claimed_lbl >= 0).all():
                # Fill unclaimed gaps using nearest Euclidean distance to each zone (ties broken 2 > 1 > 0)
                best_dist = np.full((sh, sw), np.inf, dtype=np.float32)
                filled = claimed_lbl.copy()
                for idx in (2, 1, 0):
                    if not layer_masks[idx].any():
                        continue
                    dist = distance_transform_edt(~layer_masks[idx]).astype(np.float32)
                    closer = (claimed_lbl < 0) & (dist < best_dist)
                    best_dist[closer] = dist[closer]
                    filled[closer] = idx
                candidate = filled.astype(np.uint8)
            else:
                candidate = claimed_lbl.astype(np.uint8)

            shares = [float((candidate == i).mean()) for i in (0, 1, 2)]
            if all(s >= 0.08 for s in shares):
                zone_map = candidate
                source = "vision_polygons_slic"

    if zone_map is None:
        zone_map = _scheme_prior_zone_map(sh, sw, scheme)

    # Snap zone boundaries to actual painted edges via perceptual OKLab SLIC superpixels
    small_lab = srgb_to_oklab(small_ref).astype(np.float64)
    try:
        segs = slic(
            small_lab,
            n_segments=200,
            compactness=0.12,
            start_label=0,
            convert2lab=False,
            channel_axis=-1,
        )
        snapped = np.zeros_like(zone_map)
        for seg_id in np.unique(segs):
            pix = segs == seg_id
            counts = np.bincount(zone_map[pix], minlength=3)
            snapped[pix] = int(np.argmax(counts))
        # Guard against SLIC collapsing a zone completely
        if all(float((snapped == i).mean()) >= 0.04 for i in (0, 1, 2)):
            zone_map = snapped
    except Exception as exc:
        _log.warning("spatial_zone_slic_skipped", extra={"err": str(exc)})

    sigma = max(4.5, min(h, w) * 0.014)
    weights: list[np.ndarray] = []
    for idx in (0, 1, 2):
        ind = (zone_map == idx).astype(np.float32)
        if (sh, sw) != (h, w):
            ind = cv2.resize(ind, (w, h), interpolation=cv2.INTER_LINEAR)
        blurred = cv2.GaussianBlur(ind, (0, 0), sigmaX=sigma, sigmaY=sigma)
        blurred = np.where(blurred < 0.02, 0.0, blurred)
        blurred = np.where(blurred > 0.98, 1.0, blurred)
        weights.append(blurred.astype(np.float32))

    w_sum = weights[0] + weights[1] + weights[2]
    safe = w_sum > 1e-6
    for idx in (0, 1, 2):
        weights[idx] = np.where(safe, weights[idx] / np.where(safe, w_sum, 1.0), 1.0 if idx == 0 else 0.0).astype(
            np.float32
        )

    meta = {
        "source": source,
        "scheme": scheme,
        "zone_shares": [round(float((zone_map == i).mean()), 3) for i in (0, 1, 2)],
    }
    return weights[0], weights[1], weights[2], meta


def compose_regional_stages_oklab(
    s2_rgb: np.ndarray,
    s5_rgb: np.ndarray,
    strategy_brief: dict[str, Any] | None,
) -> tuple[np.ndarray, np.ndarray, dict[str, Any]]:
    """
    Deterministically synthesize regional stages S3 and S4 in perceptual OKLab from
    coherent global washes (S2) and modeled painting (S5):
      - S3: Area 1 modeled (S5), Areas 2 & 3 locked 100% pixel-identical to S2
      - S4: Areas 1 & 2 modeled (S5), Area 3 locked 100% pixel-identical to S2
    """
    h, w = s5_rgb.shape[:2]
    if s2_rgb.shape[:2] != (h, w):
        s2_rgb = cv2.resize(s2_rgb, (w, h), interpolation=cv2.INTER_CUBIC)
    w1, w2, _w3, meta = compute_spatial_zone_weights(s5_rgb, strategy_brief)
    lab_s2 = srgb_to_oklab(s2_rgb)
    lab_s5 = srgb_to_oklab(s5_rgb)

    a3 = np.clip(w1, 0.0, 1.0)[..., None]
    s3_rgb = oklab_to_srgb((1.0 - a3) * lab_s2 + a3 * lab_s5)
    # Exact byte-level identity wherever weight is strictly 0 or 1
    s3_rgb = np.where(a3 <= 0.0, s2_rgb, np.where(a3 >= 1.0, s5_rgb, s3_rgb)).astype(np.uint8)

    a4 = np.clip(w1 + w2, 0.0, 1.0)[..., None]
    s4_rgb = oklab_to_srgb((1.0 - a4) * lab_s2 + a4 * lab_s5)
    s4_rgb = np.where(a4 <= 0.0, s2_rgb, np.where(a4 >= 1.0, s5_rgb, s4_rgb)).astype(np.uint8)

    return s3_rgb, s4_rgb, meta


def _strip_zone_numbers(text: str) -> str:
    cleaned = re.sub(r"\b(?:Area|Zone|Stage)\s*\d+\b", "this part of the painting", text, flags=re.IGNORECASE)
    return re.sub(r"\s{2,}", " ", cleaned).strip()


def build_stage2_foundational_peel_prompt(
    stages: list[dict[str, Any]],
    strategy_brief: dict[str, Any] | None,
) -> str:
    """Build a digit-free, label-free global S5 -> S2 foundational oil-wash removal prompt."""
    norm = normalize_strategy_brief(strategy_brief or {})
    bullets: list[str] = [
        "Across the entire canvas uniformly in one coherent pass, strip away surface brushwork texture, "
        "fine internal subdivisions, small decorative strokes, secondary cutouts, and top-layer dabs/over-strokes "
        "to leave soft-edged, loose, thinned-oil foundational underpainting washes establishing only the main tonal "
        "masses and continuous background planes at their exact pixel locations and true local hues/values."
    ]
    if norm["perforated_or_dabbed_overlays"]:
        joined = "; ".join(_strip_zone_numbers(x) for x in norm["perforated_or_dabbed_overlays"])
        bullets.append(
            f"Subtract these perforated/dabbed top-layer overlays completely and extend the continuous "
            f"underlying sky, water, wall, clothing, or ground wash cleanly beneath them (NEVER merge sparse dabs "
            f"or see-through nets/meshes/lattices into solid opaque cutout blobs or tarps!): {joined}."
        )
    s2_rule = norm["stage_strategy_rules"].get("stage_2_blockin") or ""
    if s2_rule:
        bullets.append(_strip_zone_numbers(s2_rule))

    # Extract the active removal clause from stages 3..5 (dropping single-region freeze clauses)
    for st in stages[3:6]:
        if not isinstance(st, dict):
            continue
        rp = str(st.get("reverse_peel_prompt") or "").strip()
        if not rp:
            continue
        # Keep only clauses before any "Keep Area..." / "Keep ..." freeze directive
        parts = re.split(r"(?<=[.!?])\s+(?=Keep\b|Leave\b|Freeze\b|Maintain\b)", rp, maxsplit=1)
        active = parts[0]
        # Strip inline trailing ", while keeping..." / " while keeping..." freeze tails
        active = re.sub(r",?\s*\bwhile\s+keeping\b.*$", ".", active, flags=re.IGNORECASE | re.DOTALL)
        active = _strip_zone_numbers(active)
        active = re.sub(r"\bin\s+ONLY\s+this\s+part\s+of\s+the\s+painting\b", "", active, flags=re.IGNORECASE)
        active = re.sub(r"\s{2,}", " ", active).strip()
        if active:
            bullets.append(active)

    if norm["genre"] in ("portrait", "figure"):
        bullets.append(
            "For any head, face, and hand: keep their exact silhouettes and placement intact, softened into "
            "broad featureless Session 1 light-and-shadow oil washes — paint soft warm-brown shadow smudges over "
            "the eye sockets, brow ridge, under-nose, and mouth crease with ZERO visible whites of the eyes, irises, "
            "pupils, eyelashes, brows, skin pores, wrinkles, or lip creases, and NO invented stubble."
        )
    bullets.append(
        "TRUE SUBTRACTIVE SIMPLIFICATION — NEVER CAMERA/OUT-OF-FOCUS BLUR: NEVER merely blur, defocus, or smudge "
        "the painting while leaving every leaf dab, window, shutter, boat, mesh line, or small prop sitting in place! "
        "An early oil underpainting is simpler because it has FEWER painted elements, NOT blurry copies of all final "
        "details: completely SUBTRACT perforated tree-canopy leaf/blossom dabs over sky and walls, secondary "
        "architectural cutouts (small windows, shutters, doorway details, chimney pots, roof-tile dashes, wall ivy), "
        "open see-through fishing nets/meshes/lattices (NEVER fill an open net into a solid red/dark opaque sheet!), "
        "small boats/props, clothing accessories/hat bands/folds, and thin over-strokes — sweeping unbroken oil washes "
        "with visible bristle brushwork across the sky, walls, water, and ground while keeping solid primary figures "
        "and major trunks as simple undivided local-colour washes."
    )
    bullets.append(
        "When subtracting grass blades, foliage dabs, blossoms, lilies, or open meshes, replace them ONLY with the "
        "continuous painted pigment wash right underneath them (soft green/ochre grass wash on painted land/banks, "
        "soft blue/pink wash on water, continuous sky colour wash in sky, continuous wall/trouser/ground wash under "
        "nets) — NEVER replace a painted grass bank or land mass with raw/bare toned canvas!"
    )
    bullets.append(
        "KEEP PRIMARY SOLID SUBJECTS IN STAGE 2: Keep every primary boat hull, canoe, seated or standing figure, "
        "animal, chair mass, solid head/hair mass, tree trunk, and main building facade intact as a soft, simple "
        "local-colour wash at exact pixel coordinates — NEVER erase a boat/canoe hull out from under its paddlers "
        "or erase a seated person or head of hair!"
    )
    bullets.append(
        "Paint with bold, loose, squinting-eye early lay-in strokes (#12 flat brush, roughly 25-30% finished): "
        "visibly simplify EVERY area of the canvas with real oil bristle brushwork so this layer reads unmistakably "
        "as an early oil underpainting rather than a blurred or near-finished painting."
    )
    bullets.append(
        "Do NOT paint any numbers, digits, labels, text, borders, or newly invented objects/buildings/figures."
    )
    return " ".join(bullets)


def _sobel_mean(rgb: np.ndarray) -> float:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    return float(np.sqrt(gx * gx + gy * gy).mean())


def _is_in_place_aligned(align_m: dict[str, Any], min_cc: float) -> bool:
    return bool(align_m.get("applied")) and float(align_m.get("cc", 0.0)) >= min_cc


def _deterministic_stage5_accent_peel_oklab(rgb: np.ndarray) -> np.ndarray:
    """Gentle perceptual-OKLab micro-detail & pinpoint-highlight softening fallback for S6 -> S5."""
    smooth = cv2.bilateralFilter(rgb, d=7, sigmaColor=38, sigmaSpace=38)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    lap = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
    w = np.clip(lap / 45.0, 0.0, 1.0)
    w = cv2.GaussianBlur(w, (3, 3), 0.7)[..., None]
    alpha = 0.55 * w
    out_lab = (1.0 - alpha) * srgb_to_oklab(rgb) + alpha * srgb_to_oklab(smooth)
    return oklab_to_srgb(out_lab)


def _deterministic_stage2_oil_wash_oklab(rgb: np.ndarray) -> np.ndarray:
    """Edge-preserving oil-wash simplification fallback (zero Gaussian defocus blur)."""
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    cleaned = cv2.morphologyEx(rgb, cv2.MORPH_OPEN, kern)
    cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_CLOSE, kern)
    wash = cleaned
    for _ in range(4):
        wash = cv2.bilateralFilter(wash, d=9, sigmaColor=58, sigmaSpace=58)
    return wash.astype(np.uint8)


def preserve_coherent_chromatic_masses_oklab(
    peeled_rgb: np.ndarray,
    source_stage_rgb: np.ndarray,
) -> np.ndarray:
    """
    Restore hue/chroma ONLY on thick, solid, coherent high-chroma kept masses (e.g. red chairs,
    yellow jackets, orange canoes, blue shirts) that drifted to muddy olive/grey during Stage 2
    wash simplification, leaving lightness washed and NEVER restoring thin lines, open fishing-net
    lattices, roof-tile dashes, or scattered small dabs.
    """
    h, w = source_stage_rgb.shape[:2]
    if peeled_rgb.shape[:2] != (h, w):
        peeled_rgb = cv2.resize(peeled_rgb, (w, h), interpolation=cv2.INTER_CUBIC)
    src_lab = srgb_to_oklab(source_stage_rgb)
    peel_lab = srgb_to_oklab(peeled_rgb)

    sigma = max(3.0, min(h, w) * 0.010)
    src_s = cv2.GaussianBlur(src_lab, (0, 0), sigmaX=sigma, sigmaY=sigma)
    peel_s = cv2.GaussianBlur(peel_lab, (0, 0), sigmaX=sigma, sigmaY=sigma)

    c_src_px = np.hypot(src_lab[..., 1], src_lab[..., 2])
    c_src = np.hypot(src_s[..., 1], src_s[..., 2])
    c_peel = np.hypot(peel_s[..., 1], peel_s[..., 2])
    dot = src_s[..., 1] * peel_s[..., 1] + src_s[..., 2] * peel_s[..., 2]
    cos_h = dot / np.maximum(c_src * c_peel, 1e-6)

    # Morphological opening strips thin 1-4px lines, criss-cross net lattices, dashes, and tiny leaf dabs
    solid_chroma = (c_src_px >= 0.072).astype(np.uint8)
    k = max(7, int(round(min(h, w) * 0.014)) | 1)
    open_kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    solid_core_u8 = cv2.morphologyEx(solid_chroma, cv2.MORPH_OPEN, open_kern)
    solid_core = solid_core_u8 > 0

    candidate = (
        solid_core
        & (c_src >= 0.078)
        & (c_src_px >= 0.072)
        & (np.abs(peel_lab[..., 0] - src_lab[..., 0]) <= 0.12)
        & ((c_peel < 0.48 * c_src) | (cos_h < 0.78))
    )
    if not candidate.any():
        return peeled_rgb

    min_area = max(80, int(round(0.0010 * h * w)))
    n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(candidate.astype(np.uint8), connectivity=8)
    mask = np.zeros((h, w), dtype=np.float32)
    any_kept = False
    for i in range(1, n_cc):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            mask[labels == i] = 1.0
            any_kept = True
    if not any_kept:
        return peeled_rgb

    src_bilat_lab = srgb_to_oklab(cv2.bilateralFilter(source_stage_rgb, d=7, sigmaColor=42, sigmaSpace=42))
    mask = np.clip(cv2.GaussianBlur(mask, (0, 0), sigmaX=3.0, sigmaY=3.0), 0.0, 1.0)
    solid_edge = cv2.dilate(solid_core_u8, np.ones((3, 3), dtype=np.uint8)).astype(np.float32)
    mask = mask * solid_edge * (c_src_px >= 0.055).astype(np.float32)
    alpha = (0.78 * mask)[..., None]
    out_lab = peel_lab.copy()
    out_lab[..., 1:3] = (1.0 - alpha) * peel_lab[..., 1:3] + alpha * src_bilat_lab[..., 1:3]
    return oklab_to_srgb(out_lab)


def _measure_stage2_drift(
    peeled_rgb: np.ndarray,
    source_rgb: np.ndarray,
    finished_rgb: np.ndarray | None,
) -> tuple[float, float]:
    """Return (coarse_32x32_mean_oklab_de, upper_sky_occlusion_pct) to catch wholesale hallucinations."""
    s_peel = cv2.resize(peeled_rgb, (32, 32), interpolation=cv2.INTER_AREA)
    s_src = cv2.resize(source_rgb, (32, 32), interpolation=cv2.INTER_AREA)
    diff = srgb_to_oklab(s_peel) - srgb_to_oklab(s_src)
    coarse_de = float(np.sqrt(np.sum(diff * diff, axis=-1)).mean())

    ref = finished_rgb if finished_rgb is not None else source_rgb
    h, w = ref.shape[:2]
    if peeled_rgb.shape[:2] != (h, w):
        peeled_cmp = cv2.resize(peeled_rgb, (w, h), interpolation=cv2.INTER_AREA)
    else:
        peeled_cmp = peeled_rgb
    upper_end = max(1, int(round(h * 0.55)))
    ref_L = srgb_to_oklab(ref[:upper_end, :, :])[:, :, 0]
    peel_L = srgb_to_oklab(peeled_cmp[:upper_end, :, :])[:, :, 0]
    bright = ref_L >= 0.60
    denom = int(bright.sum())
    if denom == 0:
        sky_occ = 0.0
    else:
        sky_occ = 100.0 * float(((peel_L < (ref_L - 0.14)) & bright).sum()) / float(denom)
    return coarse_de, sky_occ


def should_accept_stage2_peel(
    align_meta: dict[str, Any],
    coarse_de: float,
    sky_occ: float,
    *,
    has_overlays: bool,
) -> tuple[bool, bool]:
    """
    Evaluate a Stage 2 peel draw without punishing legitimate large-canopy/overlay subtraction.
    Returns (accept_without_retry, accept_over_fallback).
    """
    max_de = 0.26 if has_overlays else 0.175
    accept_without_retry = (
        _is_in_place_aligned(align_meta, 0.16)
        and coarse_de <= max_de
        and sky_occ <= 11.5
    )
    accept_over_fallback = (
        bool(align_meta.get("applied"))
        and float(align_meta.get("cc", 0.0)) >= 0.12
        and coarse_de <= 0.34
        and sky_occ <= 16.5
    )
    return accept_without_retry, accept_over_fallback


def normalize_strategy_brief(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize and sanitize a Phase 0 visual strategy brief JSON payload."""
    if not isinstance(raw, dict):
        raw = {}
    raw_genre = str(raw.get("genre") or "painting").strip().lower().replace("-", "_").replace(" ", "_")
    genre = "painting"
    for g in VALID_GENRES:
        if raw_genre == g or g in raw_genre:
            genre = g
            break

    raw_scheme = str(raw.get("spatial_scheme") or "").strip().lower().replace("-", "_").replace(" ", "_")
    if raw_scheme in VALID_SPATIAL_SCHEMES:
        spatial_scheme = raw_scheme
    else:
        spatial_scheme = _default_spatial_scheme_for_genre(genre)
    spatial_scheme_rationale = str(raw.get("spatial_scheme_rationale") or "").strip()[:350]
    spatial_areas = _normalize_spatial_areas(raw.get("spatial_areas"), spatial_scheme)

    raw_rules = raw.get("stage_strategy_rules") if isinstance(raw.get("stage_strategy_rules"), dict) else {}
    stage_rules = {
        "stage_2_blockin": str(raw_rules.get("stage_2_blockin") or "").strip()[:500],
        "stage_3_planes": str(raw_rules.get("stage_3_planes") or raw_rules.get("stage_3_area_1") or "").strip()[:500],
        "stage_4_modeling": str(raw_rules.get("stage_4_modeling") or raw_rules.get("stage_4_area_2") or "").strip()[:500],
        "stage_5_details": str(raw_rules.get("stage_5_details") or raw_rules.get("stage_5_area_3") or "").strip()[:500],
        "stage_6_accents": str(raw_rules.get("stage_6_accents") or "").strip()[:500],
    }
    thin_regions, thin_strings = _normalize_thin_overlay_regions(
        raw.get("thin_brush_overlays") if "thin_brush_overlays" in raw else raw.get("thin_overlay_regions"),
        raw.get("true_thin_overlays"),
    )
    # Guard portrait/figure anatomy: never treat scalp hair/wisps/brows/lashes/stubble as overlays to erase
    if genre in ("portrait", "figure"):
        hair_re = re.compile(r"\b(?:hair|eyebrows?|eyelash(?:es)?|beard|mustaches?|moustache|stubble|whiskers?)\b", flags=re.IGNORECASE)
        filtered_regions = [r for r in thin_regions if not hair_re.search(str(r.get("description") or ""))]
        filtered_strings = [s for s in thin_strings if not hair_re.search(s)]
        thin_regions = filtered_regions
        thin_strings = filtered_strings
    return {
        "genre": genre,
        "spatial_scheme": spatial_scheme,
        "spatial_scheme_rationale": spatial_scheme_rationale,
        "spatial_areas": spatial_areas,
        "subject_summary": str(raw.get("subject_summary") or "").strip()[:500],
        "painting_style": str(raw.get("painting_style") or "").strip()[:300],
        "integral_elements_keep_intact": _clean_str_list(raw.get("integral_elements_keep_intact")),
        "perforated_or_dabbed_overlays": _clean_str_list(raw.get("perforated_or_dabbed_overlays")),
        "thin_overlay_regions": thin_regions,
        "true_thin_overlays": thin_strings,
        "bare_ground_strategy": str(raw.get("bare_ground_strategy") or "").strip()[:350],
        "stage_strategy_rules": stage_rules,
        "peel_do_not_invent": _clean_str_list(raw.get("peel_do_not_invent")),
    }


def _format_brief_for_planner(brief: dict[str, Any] | None) -> str:
    if not isinstance(brief, dict) or not brief:
        return ""
    norm = normalize_strategy_brief(brief)
    scheme = norm["spatial_scheme"]
    scheme_lbl = SPATIAL_SCHEME_LABELS.get(scheme, scheme)
    a1, a2, a3 = norm["spatial_areas"]
    area_lines = (
        f"  - Stage 3 (Area 1 — {a1['label']}): {a1['zone_elements']}\n"
        f"  - Stage 4 (Area 2 — {a2['label']}): {a2['zone_elements']}\n"
        f"  - Stage 5 (Area 3 — {a3['label']}): {a3['zone_elements']}"
    )
    rationale_part = f" ({norm['spatial_scheme_rationale']})" if norm["spatial_scheme_rationale"] else ""
    keep_lines = "\n".join(f"  - {x}" for x in norm["integral_elements_keep_intact"]) or "  - Keep main subject layout and anatomy intact."
    perforated_lines = (
        "\n".join(f"  - {x}" for x in norm["perforated_or_dabbed_overlays"])
        if norm["perforated_or_dabbed_overlays"]
        else "  - None flagged (still subtract any airy leaf/blossom dabs, floating water dabs, or scattered grass/props to reveal the continuous underlying wash rather than merging them into solid opaque blocks)."
    )
    overlay_lines = (
        "\n".join(f"  - {x}" for x in norm["true_thin_overlays"])
        if norm["true_thin_overlays"]
        else "  - NONE (this painting has NO separate thin-brush over-strokes over colour blocks to delete — use Stage 6 strictly for crisp defining surface details and highlights, NEVER delete solid hands/limbs/masses)."
    )
    forbid_lines = "\n".join(f"  - {x}" for x in norm["peel_do_not_invent"]) or "  - Never invent new features or texture."
    sr = norm["stage_strategy_rules"]
    rule_lines = "\n".join(
        f"  - {k}: {v}"
        for k, v in (
            ("Stage 2 (Foundational Oil Washes & Core Value Masses)", sr["stage_2_blockin"]),
            (f"Stage 3 (Area 1 — {a1['label']})", sr["stage_3_planes"]),
            (f"Stage 4 (Area 2 — {a2['label']})", sr["stage_4_modeling"]),
            (f"Stage 5 (Area 3 — {a3['label']})", sr["stage_5_details"]),
            ("Stage 6 (Crisp Details, Thin-Brush Over-Strokes & Final Accents)", sr["stage_6_accents"]),
        )
        if v
    )
    return (
        "PRE-ANALYSED VISUAL STRATEGY BRIEF FOR THIS EXACT PAINTING (OBEY STRICTLY):\n"
        "- NON-NEGOTIABLE SUBTRACTIVE & OVERPAINTING PHYSICS LAW: At every stage going backwards (6 -> 5 -> 4 -> "
        "3 -> 2), ONLY subtract elements/strokes/details and simplify the space left behind by any removed object "
        "into the continuous underlying wash. Broken, airy, or sparse dabs AND open see-through meshes/nets/lattices "
        "painted over visible continuous sky, water, wall, clothing, or ground (foliage/blossom dabs, lily-pad dabs, "
        "fishing nets, wireframes, thin contours, small distant props/boats) were painted LAST and MUST be "
        "subtracted to reveal the continuous underlying wash—NEVER merged or filled into a solid opaque cutout blob "
        "or tarp! Solid core masses soften internally into softer-edged, loose oil underpainting washes at exact "
        "true local hues and values (NEVER camera-blurred copies of final details!). NEVER make up stuff, add stuff, "
        "sharpen vague dabs into invented objects, or move/resize/change the structure in any way that means a wrong "
        "thing will be drawn or painted that requires fixing in later layers! NEVER make unnecessary colour changes—keep "
        "exact true local hues, values, and colour temperatures in every area and keep non-active areas 100% colour-identical!\n"
        f"- Detected Genre: {norm['genre']}\n"
        f"- Spatial Build-Up Scheme ({scheme}): {scheme_lbl}{rationale_part}\n"
        f"- SPATIAL AREAS FOR STAGES 3, 4, 5 (PARTITION 100% OF CANVAS):\n{area_lines}\n"
        f"- Observed Subject: {norm['subject_summary']}\n"
        f"- Painting Style: {norm['painting_style']}\n"
        f"- Bare Ground Strategy: {norm['bare_ground_strategy']}\n"
        f"- INTEGRAL ELEMENTS THAT MUST STAY INTACT ACROSS STAGES 2..6:\n{keep_lines}\n"
        f"- PERFORATED / DABBED / MESH OVERLAYS (SUBTRACT TO EXPOSE CONTINUOUS WASH, NEVER SOLIDIFY INTO A BLOB):\n{perforated_lines}\n"
        f"- THIN-BRUSH OVER-STROKES PAINTED LAST OVER COLOUR BLOCKS (ONLY remove these on Stage 6 if listed):\n{overlay_lines}\n"
        f"- ANTI-HALLUCINATION GUARDRAILS (NEVER VIOLATE):\n{forbid_lines}\n"
        + (f"- TAILORED STAGE-BY-STAGE STRATEGY:\n{rule_lines}\n\n" if rule_lines else "\n")
    )


def _format_brief_for_peel(
    brief: dict[str, Any] | None,
    target_stage_index: int | None,
    *,
    total_stages: int | None = None,
) -> str:
    if not isinstance(brief, dict) or not brief:
        return ""
    norm = normalize_strategy_brief(brief)
    colour_rule_line = (
        "- NO UNNECESSARY COLOUR CHANGES (STRICT HUE, VALUE & TEMPERATURE LOCK): Match each painted mass's exact "
        "true average local hue, lightness/value, warmth/coolness, and saturation from the input image as soft, "
        "broad, thinned-oil washes—NEVER shift hues (e.g., never shift warm yellow-green land to olive, teal water "
        "to blue, or warm coral sky to cool pink), NEVER mute or darken colours into invented underpainting tones, "
        "and NEVER globally colour-grade or re-tint the canvas!"
        if target_stage_index == 2
        else "- NO UNNECESSARY COLOUR CHANGES (STRICT HUE, VALUE & TEMPERATURE LOCK): Keep 100% identical pixel "
        "colours (exact hue, lightness/value, warmth/coolness, and saturation) across all untouched and "
        "already-blocked-in areas with ZERO global colour grading, white-balance drift, or re-tinting. Inside "
        "the active area being simplified, match the exact true average local colour already present in that "
        "zone of the input image—NEVER shift hues (e.g., never shift warm yellow-green land to olive, teal "
        "water to blue, or warm coral sky to cool pink) and NEVER mute or darken colours into invented "
        "underpainting tones!"
    )
    lines = [
        "PAINTING-SPECIFIC RULES (PRE-ANALYSED FROM THIS EXACT REFERENCE IMAGE — OBEY STRICTLY):",
        f"- Detected Genre: {norm['genre']}",
        colour_rule_line,
    ]
    if norm["painting_style"]:
        lines.append(f"- Brushwork & Style: {norm['painting_style']}")
    if norm["integral_elements_keep_intact"]:
        if target_stage_index == 2:
            cleaned_keeps: list[str] = []
            for raw_k in norm["integral_elements_keep_intact"]:
                if re.search(r"^(?:clean-shaven|facial expression|gaze|likeness)\b", raw_k.strip(), flags=re.IGNORECASE):
                    continue
                trimmed_k = re.sub(
                    r"\b(?:facial likeness|likeness|expression|gaze|smiling|smile|clean-shaven(?: state)?|facial features)\b",
                    "outer head contour",
                    raw_k,
                    flags=re.IGNORECASE,
                )
                cleaned_keeps.append(re.sub(r"\s{2,}", " ", trimmed_k).strip())
            lines.append(
                "- COARSE OUTER SILHOUETTES & PLACEMENT ONLY (keep exact positions; smooth ALL interiors into "
                "broad, quiet, featureless early oil light-and-shadow washes):"
            )
            lines.extend(f"  * {x}" for x in (cleaned_keeps or norm["integral_elements_keep_intact"]))
        else:
            lines.append("- MUST KEEP INTACT (NEVER erase, amputate, or alter):")
            lines.extend(f"  * {x}" for x in norm["integral_elements_keep_intact"])
    if norm["perforated_or_dabbed_overlays"] and target_stage_index != 5:
        lines.append(
            "- PERFORATED / DABBED OVERLAYS (SUBTRACT THESE DABS & EXTEND THE CONTINUOUS UNDERLYING "
            "SKY/WATER/WALL/GROUND WASH — NEVER MERGE SPARSE DABS INTO A SOLID OPAQUE BLOB):"
        )
        lines.extend(f"  * {x}" for x in norm["perforated_or_dabbed_overlays"])
    if norm["peel_do_not_invent"]:
        guardrails = (
            [
                x
                for x in norm["peel_do_not_invent"]
                if not re.search(r"\b(gaze|expression|smiling|smile|likeness|identity)\b", x, flags=re.IGNORECASE)
            ]
            if target_stage_index == 2
            else norm["peel_do_not_invent"]
        )
        if guardrails:
            lines.append("- DO NOT INVENT OR HALLUCINATE:")
            lines.extend(f"  * {x}" for x in guardrails)

    sr = norm["stage_strategy_rules"]
    stage_rule_map = {
        2: sr.get("stage_2_blockin"),
        3: sr.get("stage_4_modeling"),
        4: sr.get("stage_5_details"),
        5: sr.get("stage_6_accents") or sr.get("stage_5_details"),
    }
    target_goal = stage_rule_map.get(target_stage_index) if target_stage_index is not None else None
    if target_goal:
        goal_text = _strip_zone_numbers(target_goal) if target_stage_index == 2 else target_goal
        lines.append(
            f"- STAGE {target_stage_index} IN-PLACE SUBTRACTIVE BOUNDARY (ONLY subtract later-stage elements "
            "and simplify the space left behind them; keep all remaining structure pixel-locked to the input "
            f"image and NEVER make up, add, move, or re-compose shapes): {goal_text}"
        )

    is_7plus = total_stages is None or total_stages >= 7
    if is_7plus and target_stage_index in (3, 4):
        a1, a2, a3 = norm["spatial_areas"]
        scheme_lbl = SPATIAL_SCHEME_LABELS.get(norm["spatial_scheme"], norm["spatial_scheme"])
        lines.append(f"- REGIONAL ISOLATION LOCK (Scheme: {scheme_lbl}):")
        if target_stage_index == 4:
            lines.append(
                f"  * ACTIVE REGION TO SIMPLIFY TO SOFT-EDGED FOUNDATIONAL OIL WASHES (EDIT ONLY THIS AREA): "
                f"Area 3 ({a3['label']}) — {a3['zone_elements']}. First SUBTRACT any perforated/dabbed top-layer "
                "strokes in this area (extending the continuous sky, water, wall, or ground wash across the vacated "
                "space — NEVER turning sparse foliage dabs over blue sky into a solid opaque green block!). Second, "
                "soften solid opaque forms in THIS area ONLY into softer-edged, looser, quieter oil underpainting "
                "washes (NOT hard-edged flat cutouts) while preserving Area 3's exact true average local hue, value, "
                "and warmth/coolness from the input image."
            )
            lines.append(
                "  * FROZEN REGIONS — KEEP 100% PIXEL- AND COLOUR-IDENTICAL WITH FULL PAINTERLY BRUSHWORK INTACT "
                "(ZERO HUE, VALUE, OR SATURATION SHIFT; DO NOT SIMPLIFY, SHARPEN, OR BLUR): "
                f"Area 1 ({a1['label']}: {a1['zone_elements']}) AND "
                f"Area 2 ({a2['label']}: {a2['zone_elements']})."
            )
        elif target_stage_index == 3:
            lines.append(
                f"  * ACTIVE REGION TO SIMPLIFY TO SOFT-EDGED FOUNDATIONAL OIL WASHES (EDIT ONLY THIS AREA): "
                f"Area 2 ({a2['label']}) — {a2['zone_elements']}. First SUBTRACT any perforated/dabbed top-layer "
                "strokes in this area (extending the continuous sky, water, wall, or ground wash across the vacated "
                "space — NEVER turning sparse foliage dabs over blue sky into a solid opaque green block!). Second, "
                "soften solid opaque forms in ONLY this area into softer-edged, looser, quieter oil underpainting "
                "washes matching the soft foundational wash smoothness already visible in Area 3 while preserving "
                "Area 2's exact true average local hue, value, and temperature from the input image."
            )
            lines.append(
                "  * FROZEN MODELED REGION — KEEP 100% PIXEL- AND COLOUR-IDENTICAL WITH FULL PAINTERLY BRUSHWORK "
                f"INTACT: Area 1 ({a1['label']}: {a1['zone_elements']})."
            )
            lines.append(
                "  * FROZEN WASH REGION — KEEP UNTOUCHED IN SOFT FOUNDATIONAL WASHES AND 100% COLOUR-IDENTICAL "
                f"(ZERO HUE OR VALUE SHIFT): Area 3 ({a3['label']}: {a3['zone_elements']})."
            )

    is_overlay_step = (
        (target_stage_index == 5)
        if is_7plus
        else (total_stages is not None and total_stages >= 5 and target_stage_index == total_stages - 2)
    )
    if is_overlay_step:
        if norm["true_thin_overlays"]:
            lines.append(
                "- THIN-BRUSH OVER-STROKES TO REMOVE ON THIS STEP (reconstruct continuous colour blocks visible "
                "between/behind them; keep solid body parts/clothes/chairs/hulls intact; NEVER solidify an open net/mesh "
                "into an opaque blob):"
            )
            lines.extend(f"  * {x}" for x in norm["true_thin_overlays"])
        else:
            lines.append(
                "- NO SEPARATE THIN-BRUSH OVER-STROKES TO DELETE: Do NOT remove any hand, limb, facial part, or core "
                "structural mass — ONLY subtract crisp fine surface details/strokes and highlights explicitly named "
                "in SURGICAL LAYER REMOVAL INSTRUCTION and simplify their vacated spots into the underlying modeled "
                "oil brushwork."
            )
    if norm["bare_ground_strategy"] and (target_stage_index is None or target_stage_index <= 4):
        lines.append(f"- Bare Ground Rule: {norm['bare_ground_strategy']}")

    return "\n".join(lines) + "\n\n"


def analyze_painting_brief_vlm(
    artwork_rgb: np.ndarray,
    *,
    api_key: str,
    planner_model: str = "gemini-3.1-pro-preview",
    transport: httpx.BaseTransport | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """
    Phase 0: Inspect the reference painting first and write painting-specific rules
    (genre, integral elements to preserve, true thin overlays if any, per-stage
    simplification arc, and anti-hallucination guardrails) before Stage Planning.
    """
    if not api_key.strip():
        raise LayerSimError(
            "GEMINI_API_KEY is not configured on the server.",
            code="gemini_not_configured",
            http_status=503,
        )

    t0 = time.monotonic()
    jpeg_bytes = _encode_rgb_to_jpeg_bytes(artwork_rgb, quality=82, max_dim=896)
    b64_img = base64.b64encode(jpeg_bytes).decode("ascii")

    prompt = (
        "You are a master oil painting instructor inspecting a finished painting BEFORE planning a "
        "7-stage step-by-step painting breakdown (Stage 0 toned ground -> Stage 1 outlines & placement wash -> "
        "Stage 2 foundational oil washes & core value masses -> Stage 3 Area 1 form & brushwork -> "
        "Stage 4 Area 2 form & brushwork -> Stage 5 Area 3 form & brushwork -> Stage 6 crisp details, thin "
        "overlays & final accents).\n\n"
        "UNIVERSAL OVERPAINTING PHYSICS RULE (CRITICAL FOR REALISTIC OIL LAYERS):\n"
        "Ask yourself: 'HOW would a real oil painter lay paint over paint here?' Broken, airy, or sparse dabs "
        "painted OVER a visible continuous sky, water, or wall (e.g., scattered green tree leaf/blossom dabs over "
        "blue sky, floating lily-pad dabs or tiny distant boats/buoys on continuous water, wispy grass strokes over "
        "a ground wash, or small tabletop/cafe props) are painted LAST on top of the continuous wash. Going "
        "backwards (6 -> 5 -> 4 -> 3 -> 2), those perforated/dabbed overlays MUST be SUBTRACTED to reveal the "
        "continuous sky/water/wall/ground wash behind them — NEVER merged or filled into a solid opaque dark or "
        "green cutout blob covering the background!\n\n"
        "NON-NEGOTIABLE SUBTRACTIVE & STRUCTURAL LOCK RULE:\n"
        "At EACH stage going backwards (6 -> 5 -> 4 -> 3 -> 2), the image edit MUST ONLY subtract stuff "
        "(strokes, details, or foreground objects/dabs painted on top in later stages) AND THEN simplify the space "
        "left behind by the removed object into the continuous underlying background wash (or bare ground), "
        "or soften solid internal subdivisions strictly inside a kept shape's exact outline into softer-edged, "
        "loose painterly oil underpainting washes. It must NEVER make up stuff, NEVER add stuff, NEVER sharpen "
        "loose impressionist smudges into invented people/boats/props, and NEVER move, resize, relocate, or change "
        "the structure in any way that means a wrong thing will be drawn (in Stage 1) or painted (in Stages 2..5) "
        "that will require fixing in later layers. In addition, NEVER make unnecessary colour changes: every stage "
        "MUST preserve the painting's exact true local colours (hue, value/lightness, warmth/coolness, and "
        "saturation)—never invent muted, darkened, desaturated, or hue-shifted underpainting tones, and never shift "
        "the colour of areas outside the active region being simplified.\n\n"
        "Look closely at what is ACTUALLY in this painting and write concrete, painting-specific strategic "
        "rules that will keep every middle stage authentic, strictly simpler than the stage after it, and "
        "100% free of hallucinated details, relocated structures, or amputated subject parts.\n\n"
        "KEY VISUAL QUESTIONS TO ANSWER HONESTLY:\n"
        "1. `genre`: One of `portrait`, `figure`, `interior`, `still_life`, `landscape`, `streetscape`, "
        "`seascape`, `wildlife`, `abstract`.\n"
        "2. `spatial_scheme`: Choose the BEST 3-area build-up partition for THIS specific composition (so Stages "
        "3, 4, and 5 each finish one manageable area instead of modeling the whole canvas at once):\n"
        "   - `back_to_front`: Background -> Middle Ground -> Foreground (best for landscapes, river/sea views, "
        "streetscapes, deep interiors).\n"
        "   - `left_to_right` or `right_to_left`: Left/Middle/Right (best for wide lateral, panoramic, or "
        "tabletop compositions at similar depth).\n"
        "   - `top_to_bottom`: Upper -> Middle -> Lower (best for stacked graphic bands or vertical scenes).\n"
        "   - `surroundings_to_focal`: Background Surroundings -> Supporting/Outer Subject -> Primary Focal Area "
        "(best for portraits, single figures, wildlife close-ups, or centered still lifes so faces/hero objects "
        "are never cut in half).\n"
        "3. `spatial_scheme_rationale`: 1 short sentence explaining why this partition fits THIS painting.\n"
        "4. `spatial_areas`: EXACTLY 3 mutually exclusive spatial zones following natural painted form boundaries "
        "that together cover 100% of the canvas, ordered in forward build-up sequence (index 0 = Stage 3 Area 1, "
        "index 1 = Stage 4 Area 2, index 2 = Stage 5 Area 3). Each item has `label` (short name like "
        "`Background`, `Middle Ground`, `Foreground`, `Left Area`, or `Primary Focal Subject`), `zone_elements` "
        "(exact painted objects/planes in that zone), and `polygons` (1-2 coarse outer polygons `[[[x, y], ...]]` "
        "in normalized `0..1000` coordinates where `[0,0]` is top-left and `[1000,1000]` is bottom-right tracing "
        "that zone's painted forms—e.g., for `Foreground`, include a foreground tree trunk and its upper canopy "
        "if it reaches into the sky; for `Primary Focal Area` in a portrait, trace the head, hair, neck, and hand "
        "resting on the face; ensure all 3 zones together cover the whole canvas with each covering at least ~15%). "
        "CRITICAL FOR `polygons`: Do NOT draw lazy full-width horizontal strips `[0..1000]` if tall foreground/midground "
        "buildings, trees, or figures on the left/right/center extend into the upper canvas! Trace around tall closer "
        "facades and solid tree trunks so each whole building facade or tree trunk stays in ONE spatial zone instead of "
        "slicing its upper windows, crown, or trunk in half (NEVER cut a square notch across a palm crown or tree trunk!). "
        "HOWEVER, when an airy/perforated canopy of sparse leaf dabs sits OVER open continuous sky, keep the open sky "
        "quadrant inside `Background` (Area 1) rather than assigning the entire upper quadrant to `Foreground` — only "
        "extend a `Foreground` polygon upward around a solid trunk or dense opaque mass, so continuous sky stays unified "
        "in Area 1. POLYGON-ELEMENT CONSISTENCY: Every object named in an area's `zone_elements` MUST lie inside that "
        "area's `polygons`! Never list an upper-right canopy in Area 3 while leaving open sky cut across two zones.\n"
        "5. `subject_summary`: 1-2 factual sentences naming what is actually depicted (for a portrait/figure: "
        "explicitly note pose, hand placement, expression, and whether the face is clean-shaven or bearded).\n"
        "6. `painting_style`: Brief description of the brushwork and oil technique observed.\n"
        "7. `integral_elements_keep_intact`: 3-6 core subject/structural elements that MUST stay pixel-locked "
        "and intact across Stages 2..6 (for portraits/figures: head, facial likeness, clean-shaven/bearded state, "
        "expression, hands resting on cheek/lap, arms, clothing silhouette, major background masses; for "
        "landscapes/waterscapes/streetscapes/still-lifes: exact horizon line, riverbanks/water channels/walls, "
        "primary foundational structural boundaries, and outer canvas/easel border if photographed on an easel).\n"
        "8. `perforated_or_dabbed_overlays`: List ANY broken, sparse, airy, open-mesh, or dabbed top-layer elements "
        "painted OVER a visible continuous background wash — e.g., sparse/airy tree foliage & leaf/blossom dabs over "
        "blue sky or walls; open see-through fishing nets, meshes, lattices, or grids draped over clothing/figures/ground; "
        "floating lily-pad dabs, water ripples/reflections, buoys, or small distant boat smudges over continuous water; "
        "scattered grass blades, wildflowers, or small café/tabletop props over ground or wall. Explain briefly what "
        "continuous wash lies underneath each (e.g., 'Sparse green leaf & orange blossom dabs in tree canopy over "
        "continuous bright blue sky and coral walls'). CRITICAL: NEVER list a solid person/figure, face, hand, arm, "
        "head, collar, animal, chair seat, or primary boat hull itself here! Return `[]` if none are present.\n"
        "9. `thin_brush_overlays`: Use this PHYSICAL THIN-BRUSH OVER-STROKE RULE (do NOT limit yourself to a fixed "
        "noun checklist!): identify ANY elements or marks that physically HAD to be painted LAST with a thin/fine "
        "brush (rigger, liner, small round) directly OVER the top of already-painted blocks of background colour, "
        "figures, clothing, walls, water, or ground, including:\n"
        "   - Open see-through meshes, fishing nets, lattices, grids, or thin wire/tubular chair-frame lines draped or "
        "crossing over figures, trousers, laps, walls, or ground (where the underlying colour blocks show right through "
        "the gaps between the thin lines — e.g., a fine red fishing net mended across seated men's laps and ground).\n"
        "   - Fine calligraphic dark or coloured contour/outline strokes painted on top of broader colour blocks "
        "(common in Fauvist, post-impressionist, and modernist paintings).\n"
        "   - Thin linear strokes crossing colour planes (masts, rigging, poles, bare twigs, railings, cords, stems, "
        "window bars, crisp roof-tile/pattern dashes) and sharp final linear accents.\n"
        "   - Cross-zone airy/perforated foreground tree-canopy leaf & blossom dabs OR bare winter branch networks "
        "that spread across visible continuous sky or building facades (distinct from solid distant horizon forests "
        "or riverbank tree masses that stay within their own zone!). Putting overarching airy canopy dabs and bare "
        "branch networks here ensures `S2..S5` paint continuous sky (`Area 1`), building facades (`Area 2`), and the "
        "solid bare foreground tree trunk (`Area 3`) cleanly FIRST — NEVER leaving sharp foreground leaves floating "
        "over unmodeled buildings in `S3`!\n"
        "   ANATOMICAL PRECISION RULE: When a fine net, mesh, cord, chair-frame line, or contour crosses OVER a "
        "person's hands, lap, or clothing, DO include the thin net/line/mesh here so ONLY the thin lines are subtracted "
        "in Stage 6 while reconstructing and keeping 100% of the person's hands, arms, head, trousers, and solid body "
        "masses intact underneath! NEVER list a solid body mass (hand, arm, head, torso) itself for deletion. Return "
        "`[]` only if there are genuinely no thin-brush over-strokes painted over colour blocks (e.g., a soft tonal "
        "portrait without linear over-strokes). Provide each item as an object with `description`, "
        "`underlying_surface` (the continuous colour blocks visible behind/between the thin strokes), and `box_2d` "
        "(`[ymin, xmin, ymax, xmax]` integer normalized coordinates in `0..1000`, tight around that thin-brush region; "
        "at most 5 regions).\n"
        "10. `bare_ground_strategy`: Note whether bare toned canvas/linen shows through and where to keep it open.\n"
        "11. `stage_strategy_rules`: Write one crisp, painting-specific **in-place subtractive boundary** for "
        "each of `stage_2_blockin`, `stage_3_planes`, `stage_4_modeling`, `stage_5_details`, `stage_6_accents`:\n"
        "    - `stage_2_blockin`: Foundational soft-edged, loose painterly oil underpainting washes establishing "
        "continuous background/ground planes and solid core masses across all 3 areas (pixel-locked to final geometry, "
        "holding exact true average local hue, value, and temperature). TRUE SUBTRACTIVE SIMPLIFICATION — NEVER "
        "CAMERA/OUT-OF-FOCUS BLUR: explicitly instruct subtracting perforated tree-canopy leaf/blossom dabs over sky "
        "and walls, secondary architectural cutouts (small windows, shutters, doorway details, chimney pots, roof-tile "
        "dashes, wall ivy), open see-through nets/meshes/lattices (NEVER solidify into a solid opaque tarp or blob!), "
        "small boats/props, clothing details/hat bands/folds, and thin over-strokes, sweeping unbroken oil washes with "
        "visible bristle brushwork across sky, walls, water, and ground while keeping solid primary figures, chairs, "
        "animals, boats, and major trunks as simple undivided local-colour washes (e.g., red chairs stay soft red wash).\n"
        "    - `stage_3_planes`: Subtract perforated/dabbed overlays and surface brushwork in ONLY Area 1, softening "
        "solid forms into Stage 2's soft-edged, loose painterly oil underpainting washes (preserving Area 1's exact "
        "true average local hue, value, and temperature) while Areas 2 & 3 stay 100% colour-identical in soft "
        "foundational washes (forward: paint Area 1 modeling, brushwork & overlays).\n"
        "    - `stage_4_modeling`: Subtract perforated/dabbed overlays and surface brushwork in ONLY Area 2, softening "
        "solid forms into Stage 2's soft-edged, loose painterly oil underpainting washes (preserving Area 2's exact "
        "true average local hue, value, and temperature) while keeping Area 1 100% untouched and colour-identical "
        "with full brushwork and Area 3 100% colour-identical in soft foundational washes (forward: paint Area 2 "
        "modeling, brushwork & overlays).\n"
        "    - `stage_5_details`: Subtract perforated/dabbed overlays and surface brushwork in ONLY Area 3, softening "
        "solid forms into Stage 2's soft-edged, loose painterly oil underpainting washes (preserving Area 3's exact "
        "true average local hue, value, and temperature) while keeping Areas 1 & 2 100% untouched and colour-identical "
        "with full brushwork (forward: paint Area 3 modeling, brushwork & overlays).\n"
        "    - `stage_6_accents`: Subtract ONLY final crisp defining details, cross-area thin overlays (if any), "
        "colour flashes, and pinpoint impasto highlights across the painting while keeping all 3 areas' painterly "
        "modeling and colours intact.\n"
        "12. `peel_do_not_invent`: 3-6 specific anti-hallucination rules tailored to THIS image's risks "
        "(e.g. for landscapes/scenes: 'Do NOT merge airy/sparse foliage dabs into a solid opaque green block covering "
        "the sky', 'Do NOT sharpen loose smudges into newly invented people, clothing stripes, boats, buoys, or "
        "props', 'Do NOT invent, relocate, or resize any tree trunk, branch, animal, boat, figure, or building', "
        "'When removing foreground objects/dabs, fill ONLY the space they occupied with the continuous surrounding "
        "water/grass/sky — NEVER invent replacement shapes elsewhere', 'Do NOT make unnecessary colour changes or "
        "shift the hue, value, temperature, or saturation of land, water, sky, skin, or any frozen area between "
        "stages', 'NEVER alter structural geometry in any way that draws or paints a wrong thing requiring fixing "
        "in later layers'; for a clean-shaven portrait: 'Do NOT invent stubble or facial hair', 'Do NOT remove the "
        "hand resting against the cheek or leave an empty sleeve cuff', 'Do NOT invent a different person or add "
        "stubble/facial hair (softening eyes and facial features into broad early light/shadow washes in Stage 2 "
        "is expected)', 'Do NOT sharpen background books or fabric folds').\n\n"
        "Return strict JSON matching this exact structure:\n"
        "{\n"
        '  "genre": "landscape",\n'
        '  "spatial_scheme": "back_to_front",\n'
        '  "spatial_scheme_rationale": "...",\n'
        '  "spatial_areas": [\n'
        '    { "label": "Background", "zone_elements": "...", "polygons": [[[180, 0], [820, 0], [820, 420], [520, 440], [180, 390]]] },\n'
        '    { "label": "Middle Ground", "zone_elements": "...", "polygons": [[[0, 120], [180, 120], [180, 390], [520, 440], [1000, 420], [1000, 720], [0, 720]]] },\n'
        '    { "label": "Foreground", "zone_elements": "...", "polygons": [[[0, 720], [680, 720], [740, 220], [880, 220], [1000, 620], [1000, 1000], [0, 1000]]] }\n'
        '  ],\n'
        '  "subject_summary": "...",\n'
        '  "painting_style": "...",\n'
        '  "integral_elements_keep_intact": ["..."],\n'
        '  "perforated_or_dabbed_overlays": [],\n'
        '  "thin_brush_overlays": [\n'
        '    { "description": "...", "underlying_surface": "...", "box_2d": [420, 380, 960, 860] }\n'
        '  ],\n'
        '  "bare_ground_strategy": "...",\n'
        '  "stage_strategy_rules": {\n'
        '    "stage_2_blockin": "...",\n'
        '    "stage_3_planes": "...",\n'
        '    "stage_4_modeling": "...",\n'
        '    "stage_5_details": "...",\n'
        '    "stage_6_accents": "..."\n'
        '  },\n'
        '  "peel_do_not_invent": ["..."]\n'
        "}"
    )

    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    candidates = _dedupe_models(
        planner_model,
        ("gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-flash-latest"),
    )

    def _build_body(_include_img_cfg: bool) -> dict[str, Any]:
        return {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": prompt},
                        {"inlineData": {"mimeType": "image/jpeg", "data": b64_img}},
                    ],
                }
            ],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.2,
            },
        }

    data, call_meta = _post_gemini_with_fallback(
        phase="brief",
        candidates=candidates,
        headers=headers,
        build_body=_build_body,
        transport=transport,
        cancel_event=cancel_event,
        on_progress=on_progress,
        deadline_s=105.0,
        max_retries=2,
        require_image=False,
    )
    try:
        parts = data["candidates"][0]["content"]["parts"]
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    except (KeyError, IndexError, TypeError) as exc:
        raise LayerSimError(
            "Gemini strategy brief returned an unexpected response structure.",
            code="gemini_bad_response",
            http_status=502,
            model=call_meta.get("model"),
        ) from exc

    parsed = _extract_json_from_text(text)
    brief = normalize_strategy_brief(parsed)
    elapsed_ms = int(round((time.monotonic() - t0) * 1000))
    _log.info(
        "layer_brief_complete",
        extra={
            "genre": brief["genre"],
            "keep_count": len(brief["integral_elements_keep_intact"]),
            "overlays_count": len(brief["true_thin_overlays"]),
            "guardrails_count": len(brief["peel_do_not_invent"]),
            "model": call_meta.get("model"),
            "attempts": call_meta.get("attempts"),
            "elapsed_ms": elapsed_ms,
            "rss_mb": get_rss_mb(),
        },
    )
    brief["_meta"] = {
        "model": call_meta.get("model"),
        "attempts": call_meta.get("attempts"),
        "elapsed_ms": elapsed_ms,
    }
    return brief


def analyze_painting_layers_vlm(
    artwork_rgb: np.ndarray,
    *,
    api_key: str,
    planner_model: str = "gemini-3.1-pro-preview",
    target_stages: int = 7,
    swatches: list[dict[str, Any]] | None = None,
    strategy_brief: dict[str, Any] | None = None,
    run_pre_brief: bool | None = None,
    transport: httpx.BaseTransport | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """Phase 0 (Visual Strategy Brief) + Phase 1 (Frontier Gemini Vision Master Painter Strategist)."""
    if not api_key.strip():
        raise LayerSimError(
            "GEMINI_API_KEY is not configured on the server.",
            code="gemini_not_configured",
            http_status=503,
        )

    t0 = time.monotonic()
    h, w = artwork_rgb.shape[:2]
    timings: dict[str, int] = {}

    # Phase 0: Pre-stage visual inspection & painting-specific rules
    should_run_brief = (strategy_brief is None) and (
        run_pre_brief if run_pre_brief is not None else (transport is None)
    )
    brief_meta: dict[str, Any] | None = None
    active_brief: dict[str, Any] | None = (
        normalize_strategy_brief(strategy_brief) if isinstance(strategy_brief, dict) and strategy_brief else None
    )
    if should_run_brief:
        if on_progress:
            on_progress(
                {
                    "event": "analyzing",
                    "label": "Step 1/2: Inspecting painting & writing custom strategy rules…",
                    "progress_pct": 16,
                }
            )
        try:
            raw_brief = analyze_painting_brief_vlm(
                artwork_rgb,
                api_key=api_key,
                planner_model=planner_model,
                transport=transport,
                cancel_event=cancel_event,
                on_progress=on_progress,
            )
            brief_meta = raw_brief.pop("_meta", None)
            active_brief = normalize_strategy_brief(raw_brief)
            if brief_meta and isinstance(brief_meta.get("elapsed_ms"), int):
                timings["phase0_brief"] = brief_meta["elapsed_ms"]
            if on_progress:
                genre_lbl = active_brief["genre"].replace("_", " ").title()
                on_progress(
                    {
                        "event": "brief_ready",
                        "brief": active_brief,
                        "meta": brief_meta or {},
                        "label": f"Step 2/2: Planning {target_stages} stages for {genre_lbl}…",
                        "progress_pct": 48,
                    }
                )
        except LayerSimError as exc:
            # Hard-stop on auth, credits, or user cancellation; degrade gracefully on parse hiccups
            if exc.code in ("cancelled", "gemini_credits_depleted", "gemini_auth_error", "gemini_not_configured"):
                raise
            _log.warning("layer_brief_skipped_fallback", extra={"code": exc.code, "err": str(exc)})

    with timed_step("analyze_swatches", cv_metric=True, server_timing_key="cv", timings_out=timings):
        palette_list = swatches if swatches is not None else extract_artwork_palette_swatches(artwork_rgb, 10)
    jpeg_bytes = _encode_rgb_to_jpeg_bytes(artwork_rgb, quality=88, max_dim=1280)
    b64_img = base64.b64encode(jpeg_bytes).decode("ascii")

    blueprint_lines = _stage_blueprint_lines(target_stages, strategy_brief=active_brief)
    brief_block = _format_brief_for_planner(active_brief)
    prompt = (
        "You are a master oil painter and painting instructor analyzing a finished painting to teach "
        "a student the exact realistic layer-by-layer sequence used to paint it.\n\n"
        f"The 'stages' array MUST contain EXACTLY {target_stages} objects with stage_index 0 through "
        f"{target_stages - 1} (Stage 0 bare toned canvas ground to Stage {target_stages - 1} the finished painting).\n\n"
        f"{brief_block}"
        "Here are key perceptual OKLCH swatches extracted from this exact painting:\n"
        f"{json.dumps(palette_list)}\n\n"
        "Required stage-by-stage progression (do NOT omit, merge, or collapse any stage):\n"
        f"{blueprint_lines}\n\n"
        "PAINTING ORDER & STRICT SUBTRACTIVE SIMPLIFICATION PRINCIPLES:\n"
        "- ONLY SUBTRACT & SIMPLIFY VACATED SPACE — NEVER MAKE UP, ADD, OR CHANGE STRUCTURE: At every stage "
        "going backwards, each step MUST ONLY subtract objects, strokes, or internal details added in that "
        "stage and simplify the space left behind by any removed object (filling its vacated footprint seamlessly "
        "with the surrounding continuous underlying wash or bare toned ground, or quietening internal subdivisions "
        "strictly inside a kept mass's exact pixel outline). NEVER make up stuff, NEVER add stuff, and NEVER "
        "move, resize, relocate, or change the structure in any way that means a wrong thing will be drawn "
        "(in Stage 1) or painted (in Stages 2..5) that will require fixing in later layers.\n"
        "- NO UNNECESSARY COLOUR CHANGES (EXACT LOCAL COLOUR & FROZEN-AREA COLOUR LOCK): Never ask in any stage "
        "note or reverse_peel_prompt to mute, darken, desaturate, shift hue/temperature, or re-tint colours into "
        "invented underpainting tones. When an area is simplified to its Stage 2 block-in, it MUST retain the "
        "exact true average local hue, value, and warmth/coolness of that area in the painting, and all "
        "frozen/already-blocked-in areas MUST remain 100% colour-identical between stages (for example, land, "
        "water, sky, skin, or clothing outside the active area must NEVER change colour from Stage 3 to Stage 2).\n"
        "- CONSOLIDATED STAGE 2 + REGIONAL 3-AREA BUILD-UP (STAGES 3, 4, 5): Stage 2 is ALREADY the complete, "
        "soft-edged Foundational Oil Washes & Core Value Masses across the entire canvas — do NOT waste Stage 3 on "
        "another global block-in! Never model the whole canvas in one jump across Stage 4: partition the canvas "
        "across Stages 3, 4, and 5 following the 3 spatial areas from the brief (`Background -> Middle Ground -> "
        "Foreground`, `Left -> Middle -> Right`, `Right -> Middle -> Left`, `Top -> Middle -> Bottom`, or `Background "
        "Surroundings -> Supporting Area -> Primary Focal Area`). Name each stage title after its specific "
        "spatial area and write its `reverse_peel_prompt` to subtract perforated/dabbed overlays (extending the "
        "continuous sky/water/wall behind them—NEVER merging sparse foliage into a solid opaque block) and soften "
        "solid forms in **ONLY that stage's area** back to Stage 2's soft-edged, loose oil underpainting washes "
        "while freezing the other two areas!\n"
        "- Tailor EVERY stage title, note, and `reverse_peel_prompt` strictly to the ACTUAL genre and contents "
        "of THIS painting (portrait/figure, interior, still life, landscape, or architectural streetscape). "
        "NEVER mention buildings, roofs, trees, railings, or objects that are not in this painting.\n"
        "- Leave bare warm toned linen ground (`ground.hex`) open wherever bare ground remains visible throughout "
        "the finished painting.\n"
        "- PORTRAIT / FIGURE / STILL-LIFE RULE: In portraits, figures, and interiors, integral anatomy and main "
        "subjects (head, face, hands, arms, torso, furniture) are ALL blocked in together from Stage 2 onward. "
        "NEVER ask to remove a hand, arm, ear, or main body part to reconstruct unseen face/body behind it! "
        "Instead, each regional stage simply strips off painterly surface brushwork and modeling inside its own "
        "assigned area.\n"
        "- OVERPAINTING PHYSICS & THIN-BRUSH OVER-STROKE RULE: Broken, airy, or sparse dabs AND open see-through "
        "meshes, fishing nets, lattices, or wireframes painted over visible continuous sky, water, wall, clothing, "
        "or ground (leaf/blossom dabs, floating lily pads, open fishing nets across trousers/laps/ground, small distant "
        "boats/buoys, calligraphic contours, masts, poles, twigs, railings, window bars, roof-tile dashes) are "
        "subtracted cleanly during Stage 6 (for thin-brush over-strokes painted over colour blocks) or their area's "
        "peel. When subtracted, extend ONLY the continuous underlying plane across the vacated space—NEVER turn sparse "
        "foliage dabs over sky into a solid opaque green block, NEVER solidify a see-through fishing net/mesh into an "
        "opaque red/dark tarp or blob, and NEVER replace removed elements with invented or relocated shapes elsewhere.\n"
        "- STRICT FORWARD / REVERSE SYMMETRY LAW: For EVERY stage in Stages 3..6, the elements subtracted in "
        "`reverse_peel_prompt` MUST match 1-to-1 the exact elements added in that stage's `artist_notes`! Never "
        "instruct adding an element in Stage 6 `artist_notes` (such as distant sailboats/buoys, overarching canopy "
        "dabs, masts, or twigs) without also subtracting that exact element in Stage 6 `reverse_peel_prompt`, and do "
        "NOT double-subtract Stage 6 overlays in Stages 3..5.\n"
        "- Indicate genuine drying breaks (`wet_on_wet`, `tacky_lean`, or `let_dry`). Crisp over-strokes and "
        "bright final accents often follow a `let_dry` break.\n"
        "- Recommend `line_drawing_aid.recommended = true` on Stage 1 and precision/structural stages.\n"
        f"- For `reverse_peel_prompt` on stages 3..{target_stages - 1}: explicitly state (1) WHICH spatial area "
        "(for Stages 3, 4, 5) or crisp top-layer details/overlays (for Stage 6) to subtract, (2) which "
        "perforated/dabbed overlays to remove so continuous sky/water/wall shows through (and how to soften solid "
        "forms into Stage 2's soft-edged, loose oil underpainting washes or Stage 5's modeled brushwork), "
        "(3) WHICH other areas MUST stay 100% frozen/untouched, and (4) that all remaining structural geometry "
        "MUST stay pixel-locked in place with zero invented, added, sharpened, moved, or resized shapes. Preserve "
        "subject identity, pose, and bare toned ground.\n"
        "- Stages 0, 1, and 2 must have empty `reverse_peel_prompt`.\n\n"
        "Return strict JSON matching this structure:\n"
        "{\n"
        '  "artist_summary": "Light direction, value/temperature strategy, and #1 painterly trap to avoid.",\n'
        '  "ground": { "name": "...", "hex": "#C99A6E", "visible_evidence": "..." },\n'
        '  "stages": [\n'
        "    {\n"
        '      "stage_index": 0,\n'
        '      "key": "ground",\n'
        '      "title": "Stage 0 · Toned Linen Ground",\n'
        '      "session": "Prep",\n'
        '      "drying_before": "let_dry",\n'
        '      "technique": "toned_ground",\n'
        '      "brush_suggestion": "Wide rag or 2-inch mottler",\n'
        '      "line_drawing_aid": { "recommended": false, "opacity_pct": 25, "note": "" },\n'
        '      "palette_mixes": [ { "name": "...", "hex": "#C99A6E", "mix_recipe": "...", "role": "Ground" } ],\n'
        '      "artist_notes": "...",\n'
        '      "reverse_peel_prompt": ""\n'
        "    }\n"
        "  ]\n"
        "}"
    )

    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    candidates = _dedupe_models(
        planner_model,
        ("gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-flash-latest"),
    )
    deadline_budget = 115.0

    def _request_plan(prompt_text: str, remaining_s: float) -> tuple[dict[str, Any], dict[str, Any]]:
        def _build_body(_include_img_cfg: bool) -> dict[str, Any]:
            return {
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {"text": prompt_text},
                            {"inlineData": {"mimeType": "image/jpeg", "data": b64_img}},
                        ],
                    }
                ],
                "generationConfig": {
                    "responseMimeType": "application/json",
                    "temperature": 0.25,
                },
            }

        data, call_meta = _post_gemini_with_fallback(
            phase="analyze",
            candidates=candidates,
            headers=headers,
            build_body=_build_body,
            transport=transport,
            cancel_event=cancel_event,
            on_progress=on_progress,
            deadline_s=remaining_s,
            max_retries=2,
            require_image=False,
        )
        try:
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
        except (KeyError, IndexError, TypeError) as exc:
            raise LayerSimError(
                "Gemini planner returned an unexpected response structure.",
                code="gemini_bad_response",
                http_status=502,
                model=call_meta.get("model"),
            ) from exc
        return _extract_json_from_text(text), call_meta

    try:
        parsed, call_meta = _request_plan(prompt, deadline_budget)
    except LayerSimError as exc:
        rem_retry = deadline_budget - (time.monotonic() - t0)
        if exc.code == "gemini_bad_response" and transport is None and rem_retry > 20.0:
            _log.warning("analyze_json_retry_triggered", extra={"err": str(exc), "remaining_s": round(rem_retry, 1)})
            parsed, call_meta = _request_plan(prompt, rem_retry)
        else:
            raise
    got_stages = parsed.get("stages") if isinstance(parsed.get("stages"), list) else []
    remaining_after_first = deadline_budget - (time.monotonic() - t0)
    if target_stages >= 6 and transport is None and len(got_stages) < target_stages:
        if remaining_after_first > 35.0:
            _log.info(
                "analyze_stage_count_retry",
                extra={
                    "got_stages": len(got_stages),
                    "target_stages": target_stages,
                    "remaining_s": round(remaining_after_first, 1),
                },
            )
            retry_prompt = (
                f"{prompt}\n\n"
                f"IMPORTANT CORRECTION: Your previous response returned only {len(got_stages)} stages. "
                f"You MUST return EXACTLY {target_stages} stage objects numbered stage_index 0 through "
                f"{target_stages - 1}."
            )
            try:
                retry_parsed, retry_meta = _request_plan(retry_prompt, remaining_after_first)
                retry_stages = retry_parsed.get("stages") if isinstance(retry_parsed.get("stages"), list) else []
                if len(retry_stages) >= len(got_stages):
                    parsed = retry_parsed
                    call_meta = retry_meta
            except LayerSimError as exc:
                _log.warning("analyze_stage_count_retry_failed", extra={"err": str(exc), "code": exc.code})
        else:
            _log.info(
                "analyze_stage_count_bridge_used",
                extra={
                    "got_stages": len(got_stages),
                    "target_stages": target_stages,
                    "remaining_s": round(remaining_after_first, 1),
                },
            )

    normalized = normalize_plan_payload(parsed, target_stages=target_stages)
    total_ms = int(round((time.monotonic() - t0) * 1000))
    _log.info(
        "layer_analyze_complete",
        extra={
            "dims": f"{w}x{h}",
            "stages": len(normalized["stages"]),
            "genre": active_brief["genre"] if active_brief else None,
            "model": call_meta.get("model"),
            "attempts": call_meta.get("attempts"),
            "total_ms": total_ms,
            "timings_ms": timings,
            "rss_mb": get_rss_mb(),
        },
    )
    if active_brief is not None:
        normalized["strategy_brief"] = active_brief
    normalized["meta"] = {
        "model": call_meta.get("model"),
        "attempts": call_meta.get("attempts"),
        "elapsed_ms": total_ms,
        "brief_ms": brief_meta.get("elapsed_ms") if isinstance(brief_meta, dict) else None,
        "genre": active_brief["genre"] if active_brief else None,
    }
    return normalized


def _extract_inline_image_bytes(data: dict[str, Any]) -> bytes:
    try:
        parts = data["candidates"][0]["content"]["parts"]
    except (KeyError, IndexError, TypeError) as exc:
        raise LayerSimError(
            "Gemini image editor returned no candidates.",
            code="gemini_no_image",
            http_status=502,
            retryable=True,
        ) from exc

    for part in parts:
        if not isinstance(part, dict):
            continue
        inline = part.get("inlineData") or part.get("inline_data")
        if isinstance(inline, dict) and inline.get("data"):
            return base64.b64decode(inline["data"])

    raise LayerSimError(
        "Gemini image editor response did not contain an image.",
        code="gemini_no_image",
        http_status=502,
        retryable=True,
    )


def peel_painting_stage_vlm(
    source_stage_rgb: np.ndarray,
    reverse_peel_prompt: str,
    *,
    ground_hex: str = "#C99A6E",
    api_key: str,
    image_model: str = "gemini-3.1-flash-image",
    target_stage_index: int | None = None,
    total_stages: int | None = None,
    finished_rgb: np.ndarray | None = None,
    strategy_brief: dict[str, Any] | None = None,
    transport: httpx.BaseTransport | None = None,
    cancel_event: threading.Event | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Phase 2: Peel one painting stage backwards with native aspect-ratio padding,
    decoupled foreground de-occlusion vs. persistent-ground OKLab locking, un-padding,
    and OpenCV ECC sub-pixel alignment.
    """
    if not api_key.strip():
        raise LayerSimError(
            "GEMINI_API_KEY is not configured on the server.",
            code="gemini_not_configured",
            http_status=503,
            stage_index=target_stage_index,
        )

    t0 = time.perf_counter()
    timings: dict[str, int] = {}
    with timed_step("peel_pad", cv_metric=True, timings_out=timings):
        padded_rgb, pad_meta = pad_to_native_aspect(source_stage_rgb)
        jpeg_bytes = _encode_rgb_to_jpeg_bytes(padded_rgb, quality=92, max_dim=MAX_LAYER_SIM_DIM)
        b64_img = base64.b64encode(jpeg_bytes).decode("ascii")

    if target_stage_index == 2:
        stage_depth_rule = (
            "STAGE DEPTH RULE (Stage 2 — Foundational Oil Washes & Core Value Masses — Preserving Bare Ground):\n"
            "- Transform the ENTIRE canvas uniformly in ONE coherent pass into an authentic early thinned-oil "
            "underpainting: soft-edged, loose, brushy foundational washes establishing only continuous background "
            "planes and solid core value masses at the exact pixel coordinates of the input image.\n"
            "- TRUE SUBTRACTIVE SIMPLIFICATION — NEVER CAMERA/OUT-OF-FOCUS BLUR: NEVER merely blur, defocus, or "
            "smudge the painting while leaving every leaf dab, window, shutter, boat, mesh line, or small prop "
            "sitting in place! An early Stage 2 oil underpainting is simpler because it has FEWER painted elements, "
            "NOT blurry copies of all final details: completely SUBTRACT perforated tree-canopy leaf/blossom dabs "
            "over sky and walls, floating water-lily dabs, small water ripples, open see-through fishing nets/meshes/"
            "lattices (NEVER solidify an open net into a solid red/dark opaque tarp or blob!), secondary architectural "
            "cutouts (small windows, shutters, doorway details, chimney pots, roof-tile dashes, wall ivy), tiny "
            "distant craft/props, impasto grass blades, clothing accessories/hat bands/folds, and thin over-strokes "
            "— sweeping unbroken oil washes with visible bristle brushwork across the sky, walls, water, and ground!\n"
            "- For portraits/figures: keep the head, hair mass, torso, and hands/arms at their EXACT pixel silhouettes, "
            "softened into broad, featureless early oil light-and-shadow washes (soft eye-socket shadow planes with "
            "NO sharp open eyes, pupils, brows, lip creases, or wrinkles, and NO invented stubble).\n"
            "- Use a bold early lay-in (#12 flat brush, squinting heavily — roughly 25-30% finished): visibly "
            "simplify EVERY zone across 100% of the canvas so this layer reads unmistakably as an early oil "
            "underpainting with real bristle brushwork rather than a blurred or near-finished painting. Keep solid "
            "primary figures, chairs, boats, and major trunks as simple undivided local-colour washes.\n"
            "- Hold exact true local hue, value, and warmth/coolness in every mass — do NOT shift, mute, darken, cool, "
            "warm, or re-tint the colour of land, water, figures, sky, walls, or clothing, and zero global palette "
            "drift across the canvas. Painted land, grass banks, trees, water, sky, walls, and clothing keep their "
            "true local pigment wash colour (e.g., yellow-green grass stays soft yellow-green oil wash, blue water "
            "stays soft blue wash) — NEVER replace a painted grass bank, land mass, or subject with bare toned canvas!\n"
            "- CRITICAL STAGE 2 STRUCTURAL LOCK: Stage 1's line drawing is traced directly from Stage 2. NEVER "
            "re-compose or redesign the scene, NEVER move, shift, or resize any boundary, NEVER draw ANY numbers, "
            "digits, text, or zone markers on the canvas, and NEVER make up, add, or relocate any tree trunk, branch, "
            "animal, figure, boat, fence, building, or shape.\n"
            f"- Retain genuine soft-edged oil wash brushwork texture on linen (NEVER flat vector polygons, "
            f"hard-edged gouache cutouts, or camera-defocused blur), and strictly leave every {ground_hex} bare "
            "toned-ground area open and unpainted!\n\n"
        )
    elif target_stage_index == 3:
        stage_depth_rule = (
            "STAGE DEPTH RULE (Stage 3 — Regional Peel: Simplify ONLY Area 2 to Soft Foundational Washes, Keep Area 1 "
            "Modeled):\n"
            "- Follow SURGICAL LAYER REMOVAL INSTRUCTION to: (1) SUBTRACT any perforated/dabbed top-layer strokes "
            "inside **Area 2** (extending the continuous underlying sky, water, wall, or ground wash across the "
            "vacated space — NEVER turning sparse foliage/blossom dabs over sky into a solid opaque green/dark "
            "cutout blob!), and (2) soften solid opaque forms inside **Area 2** into softer-edged, looser, quieter "
            "Stage 2 oil underpainting washes matching the soft smoothness of Area 3 while preserving Area 2's exact "
            "true average local hue and value from the input image.\n"
            "- Keep **Area 1 100% untouched and 100% PIXEL- AND COLOUR-IDENTICAL** (zero hue, value, or saturation "
            "drift) with all its rich painterly modeling and brushwork intact, and keep **Area 3** untouched and "
            "100% colour-identical in its soft foundational washes. Keep all structures pixel-locked with the exact "
            f"same subject layout, likeness, pose, and every bare {ground_hex} toned-ground area. NEVER make up stuff, "
            "add stuff, move boundaries, or change the structure in any way that means a wrong thing will be "
            "painted requiring fixing in later layers. NEVER sharpen loose dabs into invented people, boats, or "
            "objects, and NEVER add sharper texture, facial hair/stubble, wrinkles, or new details.\n\n"
        )
    elif target_stage_index == 4:
        stage_depth_rule = (
            "STAGE DEPTH RULE (Stage 4 — Regional Peel: Simplify ONLY Area 3 to Soft Foundational Washes, Keep Areas "
            "1 & 2 Modeled):\n"
            "- Follow SURGICAL LAYER REMOVAL INSTRUCTION to: (1) SUBTRACT any perforated/dabbed top-layer strokes "
            "inside **Area 3** (extending the continuous underlying sky, water, wall, or ground wash across the "
            "vacated space — NEVER turning sparse foliage/blossom dabs over sky into a solid opaque green/dark "
            "cutout blob!), and (2) soften solid opaque forms inside **Area 3** into softer-edged, looser, quieter "
            "Stage 2 oil underpainting washes while preserving Area 3's exact true average local hue and value from "
            "the input image.\n"
            "- Keep **Area 1 and Area 2 100% untouched and 100% PIXEL- AND COLOUR-IDENTICAL** (zero hue, value, or "
            "saturation drift) with all their rich painterly modeling and brushwork intact. Leave all remaining oil "
            "forms pixel-locked underneath. NEVER make up stuff, add stuff, or change the structure, NEVER sharpen "
            "loose smudges into newly invented people, clothing stripes, boats, buoys, or props, NEVER invent new "
            "details (such as stubble, extra wrinkles, or altered facial features), and NEVER amputate integral "
            "anatomy (such as hands, arms, or head).\n\n"
        )
    elif target_stage_index is not None and target_stage_index >= 5:
        step_label = (
            f"Stage {target_stage_index} of {total_stages - 1}"
            if (total_stages is not None and total_stages > 1)
            else f"Stage {target_stage_index}"
        )
        stage_depth_rule = (
            f"STAGE DEPTH RULE ({step_label} — Peel Final Crisp Details, Thin Overlays & Topmost Dark/Light "
            "Accents):\n"
            "- Follow SURGICAL LAYER REMOVAL INSTRUCTION to ONLY subtract final high-chroma colour flashes/glazes, "
            "topmost pinpoint dark/light impasto accents (highlights, specular catchlights, crispest dark touches), "
            "crisp defining micro-details, and ANY thin-brush over-strokes painted LAST directly OVER already-painted "
            "blocks of colour, figures, clothing, walls, water, or ground — such as open see-through meshes, fishing "
            "nets, lattices, or grids draped over laps/trousers/ground, thin tubular chair or wireframe lines, fine "
            "calligraphic dark/coloured contours, linear elements crossing planes (masts, rigging, poles, twigs, "
            "railings, cords, window bars, oars, crisp roof-tile/pattern dashes), or stray hair wisps — simplifying "
            "the vacated spots cleanly into the continuous underlying modeled oil brushwork.\n"
            "- CRITICAL OPEN-MESH / OVER-STROKE RULE: Whenever a fine net, mesh, lattice, cord, or thin contour line "
            "crosses OVER trousers, laps, hands, chairs, walls, water, or ground, ERASE ONLY the thin overlaid lines "
            "and cleanly reconstruct the continuous underlying white/coloured clothing, hands, limbs, chair seat, "
            "wall, water, or ground visible between every gap! NEVER fill an open see-through red/dark net or mesh "
            "into a solid opaque colour blob or tarp!\n"
            "- When SURGICAL LAYER REMOVAL INSTRUCTION or the overlay list specifies removing bare winter "
            "branches/twigs OR sparse/airy overarching tree-canopy leaf & blossom dabs painted over sky and "
            "buildings, SUBTRACT ALL of those branches and perforated canopy leaf/blossom dabs completely so "
            "continuous sky and building facades show cleanly behind the main solid tree trunk — while keeping "
            "solid distant horizon forests, solid tree trunks, boat hulls, canoe, figures, hands, and buildings "
            "100% intact!\n"
            "- KEEP solid mid-sized painted forms (boat hulls, canoe, solid figures, hands, arms, heads, clothing "
            "masses, chair seats, solid distant horizon forests, main tree trunks, whole windows/structures, facial "
            "features) intact and 100% PIXEL- AND COLOUR-IDENTICAL (zero hue, value, or saturation drift), without "
            "making up, adding, re-rendering, or altering subject likeness, pose, or structure. When removing thin "
            "masts, rigging, oars, or twigs attached to a boat hull, canoe, or tree trunk, erase ONLY the hair-thin "
            "linear strokes and KEEP every solid white or coloured boat hull, figure, and trunk body 100% intact!\n\n"
        )
    else:
        stage_depth_rule = (
            "STAGE DEPTH RULE (Monotonic Additive Oil Peel):\n"
            "- Step backwards strictly monotonically by ONLY subtracting the paint layer named in SURGICAL LAYER "
            "REMOVAL INSTRUCTION and simplifying ONLY the space left behind by any removed element seamlessly into "
            "the continuous underlying wash at its exact true average local hue and value. Keep all remaining "
            "regions 100% PIXEL- AND COLOUR-IDENTICAL (zero hue, value, or saturation drift); NEVER make up stuff, "
            "add stuff, or change the structure in any way that requires fixing in later layers.\n\n"
        )

    brief_peel_block = _format_brief_for_peel(strategy_brief, target_stage_index, total_stages=total_stages)
    if target_stage_index == 2:
        zero_hallucination_line = (
            "- ZERO HALLUCINATION: NEVER make up, invent, fabricate, sharpen, re-draw, or add ANY object, tree trunk, "
            "branch, animal, figure, boat, building, fence, shadow, facial hair/stubble, extra wrinkles, sharper "
            "fabric folds, or extra background detail anywhere in the image.\n"
        )
        colour_lock_line = (
            "- NO UNNECESSARY COLOUR CHANGES (STRICT HUE, VALUE & TEMPERATURE LOCK): NEVER shift, re-tint, mute, "
            "darken, lighten, warm, cool, or globally colour-grade the image! Smooth brushwork into the EXACT average "
            "local hue, value, and colour temperature already present in those pixels of the input image—NEVER invent "
            "shifted underpainting colours that would require repainting the colour in later layers!\n"
        )
    else:
        zero_hallucination_line = (
            "- ZERO HALLUCINATION: NEVER make up, invent, fabricate, sharpen, re-draw, or add ANY object, tree trunk, "
            "branch, animal, figure, boat, building, shadow, facial hair/stubble, extra wrinkles, altered "
            "eyes/eyebrows/nose/mouth, a different expression, a different person's likeness, sharper fabric folds, "
            "or extra background detail anywhere in the image.\n"
        )
        colour_lock_line = (
            "- NO UNNECESSARY COLOUR CHANGES (STRICT HUE, VALUE & TEMPERATURE LOCK): NEVER shift, re-tint, mute, "
            "darken, lighten, warm, cool, or globally colour-grade the image! Every untouched or already-blocked-in "
            "region outside the active edit zone (such as land, water, sky, walls, clothing, or skin) MUST remain "
            "100% PIXEL- AND COLOUR-IDENTICAL to the input image with zero hue, value, saturation, or white-balance "
            "drift. Inside the active region being simplified, smooth brushwork into the EXACT average local hue, "
            "value, and colour temperature already present in those pixels of the input image—NEVER invent shifted "
            "underpainting colours that would require repainting the colour in later layers!\n"
        )
    identity_line = (
        "- PRESERVE PROPORTIONS, INTEGRAL ANATOMY & FRAMING: Keep the EXACT same subject placement, pose, "
        "proportions, framing, camera perspective, outer canvas/easel framing (if photographed on an easel), "
        "and integral body parts (head, hands, arms, limbs, main objects) in the EXACT same pixel positions. "
        "NEVER delete a hand, limb, or main subject mass — soften all interior features into broad, quiet early "
        "oil value washes instead.\n"
        if target_stage_index == 2
        else "- PRESERVE IDENTITY, INTEGRAL ANATOMY & FRAMING: Keep the EXACT same subject, likeness, expression, "
        "pose, proportions, framing, camera perspective, outer canvas/easel framing (if photographed on an "
        "easel), and integral body parts (head, face, hands, limbs, main objects) in the EXACT same pixel "
        "positions. NEVER delete a hand, limb, or main subject mass to invent unseen features behind it—simplify "
        "existing forms into broader, quieter oil planes strictly inside their exact boundaries instead.\n"
    )
    full_prompt = (
        "You are performing a STRICTLY LOCALIZED, IN-PLACE SUBTRACTIVE edit on this real oil painting to step "
        "it BACKWARDS by one studio painting stage. You are NOT re-imagining, re-composing, or generating a "
        "new painting.\n"
        "STRICT SUBTRACTIVE SIMPLIFICATION & ANTI-HALLUCINATION RULES (NON-NEGOTIABLE):\n"
        "- STRICTLY SUBTRACTIVE ONLY: Only subtract existing paint strokes, details, or top-layer objects named "
        "in the removal instruction, and then simplify ONLY the space left behind by each removed object "
        "(continuing the surrounding underlying wash across its vacated footprint) or quieten internal "
        "subdivisions strictly inside a kept shape's exact boundary. Your output MUST have STRICTLY LESS detail, "
        "FEWER strokes, and SIMPLER shapes than the input image—NEVER adding or inventing new detail!\n"
        f"{zero_hallucination_line}"
        "- NEVER CHANGE THE STRUCTURE ('NO WRONG PAINT TO FIX IN LATER LAYERS' RULE): NEVER move, shift, "
        "relocate, resize, re-pose, merge-into-a-new-location, or alter the structure or layout of ANY object, "
        "horizon, riverbank, wall, tree, figure, or boundary. An artist painting forward from earlier stages to "
        "later stages must NEVER draw or paint a wrong thing in an early stage that requires fixing or painting "
        "over in later layers. STRICT BINARY RULE for every element in the input image: EITHER keep it locked "
        "at its EXACT pixel coordinates and true silhouette (with simpler internal paint), OR (when instructed) "
        "subtract it completely and simplify its vacated space into the continuous surrounding background plane—"
        "NEVER replace removed elements with invented or relocated shapes!\n"
        f"{colour_lock_line}"
        f"{identity_line}"
        "- ANTI-SHARPENING & ANTI-PATTERN-COMPLETION GUARD: Every shape boundary inside the active edit zone "
        "MUST be SOFTER and LESS defined than in the input image—NEVER sharper, crisper, or more vector-like! "
        "NEVER resolve vague/loose impressionist dabs or smudges into newly invented people, seated figures, "
        "clothing stripes, boats, buoys, animals, signs, or recognizable objects that were not clearly painted "
        "in the input image.\n"
        "- OVERPAINTING PHYSICS (NO SOLID BLOBS OVER AIRY BACKGROUNDS OR OPEN MESHES): When broken, sparse, or airy "
        "dabs (leaf or blossom dabs over sky/walls, floating lily-pad dabs over water, scattered grass/props) OR "
        "open see-through meshes, fishing nets, lattices, or wireframes painted over trousers/ground/walls are inside "
        "the active edit zone, SUBTRACT the dabs/thin lines and extend the continuous underlying sky, water, wall, "
        "clothing, or ground wash across the vacated space. NEVER fill or merge sparse dabs or an open see-through "
        "net/mesh into a solid opaque dark, red, or green cutout blob or tarp!\n"
        "- REALISTIC SOFT-EDGED OIL UNDERPAINTING TEXTURE ONLY: Preserve the artist's palette hues, lighting, "
        "soft-edged organic oil brushwork, and visible woven linen canvas texture (NEVER flat vector shapes, "
        "hard-edged gouache cutouts, or cartoon poster-paint polygons).\n"
        "- Do NOT crop, zoom, pan, re-frame, add borders, or invent new objects.\n\n"
        f"{brief_peel_block}"
        f"{stage_depth_rule}"
        "SURGICAL LAYER REMOVAL INSTRUCTION:\n"
        f"{reverse_peel_prompt.strip()}"
    )

    is_overlay_step = (
        (target_stage_index == 5)
        if (total_stages is None or total_stages >= 7)
        else (total_stages is not None and total_stages >= 5 and target_stage_index == total_stages - 2)
    )
    overlay_crops = (
        extract_thin_overlay_crops(source_stage_rgb, strategy_brief, max_crops=2)
        if is_overlay_step
        else []
    )
    norm_brief_peel = normalize_strategy_brief(strategy_brief) if isinstance(strategy_brief, dict) and strategy_brief else None
    has_thin_overlays = bool(norm_brief_peel and norm_brief_peel.get("true_thin_overlays"))
    has_s2_overlays = bool(
        norm_brief_peel
        and (norm_brief_peel.get("perforated_or_dabbed_overlays") or norm_brief_peel.get("true_thin_overlays"))
    )

    def _make_build_body(prompt_text: str, *, include_crops: bool = True) -> Callable[[bool], dict[str, Any]]:
        def _build_body(include_image_config: bool) -> dict[str, Any]:
            gen_cfg: dict[str, Any] = {"responseModalities": ["TEXT", "IMAGE"]}
            if include_image_config:
                gen_cfg["imageConfig"] = {"aspectRatio": pad_meta.aspect_ratio}
            parts: list[dict[str, Any]] = [{"text": prompt_text}]
            if include_crops and overlay_crops:
                for crop_idx, crop_info in enumerate(overlay_crops, start=1):
                    underlying_txt = (
                        crop_info["underlying_surface"]
                        or "continuous background/clothing/ground planes underneath"
                    )
                    parts.append(
                        {
                            "text": (
                                f"ZOOMED DETAIL REFERENCE CROP #{crop_idx} OF {len(overlay_crops)} "
                                "(VISUAL CALLOUT ONLY — DO NOT RETURN A CROPPED IMAGE!): Magnified view of "
                                f"thin-brush over-strokes that MUST be subtracted on this step: "
                                f"{crop_info['description']}. Cleanly reconstruct the continuous underlying colour "
                                f"blocks visible between/behind these thin strokes ({underlying_txt}) — NEVER fill "
                                "an open mesh/net/lattice into a solid opaque colour blob!"
                            )
                        }
                    )
                    parts.append(
                        {"inlineData": {"mimeType": "image/jpeg", "data": crop_info["b64_jpeg"]}}
                    )
                parts.append(
                    {
                        "text": (
                            "PRIMARY FULL-CANVAS PAINTING TO EDIT IN-PLACE (RETURN THIS COMPLETE FULL-FRAMING "
                            "CANVAS AT ITS EXACT ASPECT RATIO WITH ALL THIN-BRUSH OVER-STROKES SHOWN ABOVE CLEANLY "
                            "SUBTRACTED):"
                        )
                    }
                )
            parts.append({"inlineData": {"mimeType": "image/jpeg", "data": b64_img}})
            return {
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": gen_cfg,
            }

        return _build_body

    def _run_and_postprocess(
        prompt_text: str,
        *,
        include_crops: bool = True,
    ) -> tuple[np.ndarray, dict[str, Any], dict[str, Any]]:
        data, meta_out = _post_gemini_with_fallback(
            phase="peel",
            candidates=candidates,
            headers=headers,
            build_body=_make_build_body(prompt_text, include_crops=include_crops),
            stage_index=target_stage_index,
            transport=transport,
            cancel_event=cancel_event,
            on_progress=on_progress,
            deadline_s=95.0,
            max_retries=2,
            require_image=True,
        )
        with timed_step("peel_decode_unpad", cv_metric=True, server_timing_key="cv", timings_out=timings):
            out_bytes = _extract_inline_image_bytes(data)
            edited_rgb = np.array(Image.open(io.BytesIO(out_bytes)).convert("RGB"), dtype=np.uint8)
            unpadded = unpad_to_original(edited_rgb, pad_meta)

        with timed_step("ecc_align", cv_metric=True, server_timing_key="cv", timings_out=timings):
            aligned_out, align_out = align_stage_to_reference(unpadded, source_stage_rgb, allow_affine=False)

        if target_stage_index is not None and target_stage_index <= 4:
            with timed_step("ground_lock", cv_metric=True, server_timing_key="cv", timings_out=timings):
                aligned_out = preserve_persistent_ground_oklab(
                    aligned_out,
                    source_stage_rgb,
                    ground_hex,
                    finished_rgb=finished_rgb,
                )
        return aligned_out, meta_out, align_out

    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    candidates = _dedupe_models(
        image_model,
        ("gemini-3-pro-image", "gemini-3.1-flash-image", "gemini-2.5-flash-image"),
    )

    aligned, call_meta, align_meta = _run_and_postprocess(full_prompt, include_crops=bool(overlay_crops))
    timings["gemini"] = int(call_meta.get("elapsed_ms", 0))

    # Runtime ECC + OKLab in-place guards for live peels (prevent pose swaps, wild drift, timid washes & hue flips)
    if transport is None and target_stage_index is not None and target_stage_index >= 5:
        s5_max_de = 0.165 if has_thin_overlays else 0.095
        coarse_de, sky_occ = _measure_stage2_drift(aligned, source_stage_rgb, finished_rgb)
        s5_ok = _is_in_place_aligned(align_meta, 0.28) and coarse_de <= s5_max_de and sky_occ <= 11.0
        if not s5_ok:
            _log.warning(
                "stage5_drift_retry_triggered",
                extra={
                    "coarse_de": round(coarse_de, 4),
                    "sky_occ_pct": round(sky_occ, 2),
                    "ecc_applied": align_meta.get("applied"),
                    "ecc_cc": align_meta.get("cc"),
                    "used_crops": bool(overlay_crops),
                },
            )
            retry_with_crops = bool(overlay_crops) and _is_in_place_aligned(align_meta, 0.28)
            anchor_s5 = (
                f"{full_prompt}\n\n"
                "CRITICAL IN-PLACE EDIT ONLY: Return the COMPLETE FULL-CANVAS PAINTING at its exact framing and "
                "aspect ratio (do NOT return a zoomed crop!). Do NOT alter the pose, hands, head angle, architecture, "
                "trees, or solid masses — keep every solid mass at its EXACT pixel coordinates and ONLY erase the "
                "thin-brush over-strokes, open nets/meshes, overarching airy canopy dabs, bare twigs, and pinpoint highlights."
            )
            try:
                retry_aligned, retry_meta, retry_align = _run_and_postprocess(
                    anchor_s5,
                    include_crops=retry_with_crops,
                )
                r_de, r_sky = _measure_stage2_drift(retry_aligned, source_stage_rgb, finished_rgb)
                r_ok = _is_in_place_aligned(retry_align, 0.28) and r_de <= s5_max_de and r_sky <= 11.0
                if r_ok or (
                    _is_in_place_aligned(retry_align, 0.24)
                    and (r_de + r_sky / 100.0) < (coarse_de + sky_occ / 100.0)
                ):
                    aligned, call_meta, align_meta = retry_aligned, retry_meta, retry_align
                    coarse_de, sky_occ = r_de, r_sky
                timings["gemini"] += int(retry_meta.get("elapsed_ms", 0))
            except LayerSimError as exc:
                if exc.code in ("cancelled", "gemini_credits_depleted", "gemini_auth_error", "gemini_not_configured"):
                    raise
                _log.warning("stage5_drift_retry_failed", extra={"err": str(exc), "code": exc.code})
        elif has_thin_overlays:
            s6_sobel = _sobel_mean(source_stage_rgb)
            s5_sobel = _sobel_mean(aligned)
            if coarse_de < 0.012 or s5_sobel > 0.90 * max(1.0, s6_sobel):
                _log.warning(
                    "stage5_underpeel_retry_triggered",
                    extra={
                        "coarse_de": round(coarse_de, 4),
                        "s6_sobel": round(s6_sobel, 2),
                        "s5_sobel": round(s5_sobel, 2),
                        "ratio": round(s5_sobel / max(1.0, s6_sobel), 3),
                    },
                )
                overlay_list_str = "; ".join(norm_brief_peel["true_thin_overlays"]) if norm_brief_peel else ""
                focused_s5 = (
                    "Edit this full-canvas oil painting strictly in-place (return the COMPLETE full-framing canvas, "
                    "NOT a crop!). Completely ERASE every one of these final-pass overlays and reconstruct the "
                    "continuous sky, building facades, clothing, water, or ground behind them while keeping solid "
                    "trunks, figures, head/scalp hair mass, facial features, ears, hands, boat hulls, canoes, and "
                    "walls 100% intact and pixel-locked (NEVER make a person bald, NEVER remove a boat hull, and "
                    f"NEVER fill an open net/mesh or airy canopy into a solid opaque blob!): {overlay_list_str}."
                )
                try:
                    retry_aligned, retry_meta, retry_align = _run_and_postprocess(
                        focused_s5,
                        include_crops=bool(overlay_crops),
                    )
                    r_de, r_sky = _measure_stage2_drift(retry_aligned, source_stage_rgb, finished_rgb)
                    if (
                        _is_in_place_aligned(retry_align, 0.28)
                        and r_de <= s5_max_de
                        and r_sky <= 11.5
                        and _sobel_mean(retry_aligned) < s5_sobel
                    ):
                        aligned, call_meta, align_meta = retry_aligned, retry_meta, retry_align
                        coarse_de, sky_occ = r_de, r_sky
                    timings["gemini"] += int(retry_meta.get("elapsed_ms", 0))
                except LayerSimError as exc:
                    if exc.code in ("cancelled", "gemini_credits_depleted", "gemini_auth_error", "gemini_not_configured"):
                        raise
                    _log.warning("stage5_underpeel_retry_failed", extra={"err": str(exc), "code": exc.code})
        if not (_is_in_place_aligned(align_meta, 0.24) and coarse_de <= (s5_max_de + 0.015)):
            _log.warning(
                "stage5_deterministic_fallback_used",
                extra={"coarse_de": round(coarse_de, 4), "ecc_cc": align_meta.get("cc")},
            )
            aligned = _deterministic_stage5_accent_peel_oklab(source_stage_rgb)
            align_meta = {"applied": True, "source": "deterministic_fallback", "cc": 1.0, "dx": 0.0, "dy": 0.0}

    if transport is None and target_stage_index == 2:
        coarse_de, sky_occ = _measure_stage2_drift(aligned, source_stage_rgb, finished_rgb)
        max_de = 0.26 if has_s2_overlays else 0.175
        s2_ok, s2_accept_over_fb = should_accept_stage2_peel(
            align_meta,
            coarse_de,
            sky_occ,
            has_overlays=has_s2_overlays,
        )
        if not s2_ok:
            _log.warning(
                "stage2_drift_retry_triggered",
                extra={
                    "coarse_de": round(coarse_de, 4),
                    "sky_occ_pct": round(sky_occ, 2),
                    "ecc_applied": align_meta.get("applied"),
                    "ecc_cc": align_meta.get("cc"),
                    "has_overlays": has_s2_overlays,
                },
            )
            anchor_prompt = (
                f"{full_prompt}\n\n"
                "CRITICAL IN-PLACE LOCK: Keep the exact pose, hands, head angle, architecture, and layout of "
                "the input image! Do NOT expand dark tree/palm canopies over open bright sky gaps—keep sky gaps "
                "open and bright! Do NOT blur details in place—genuinely subtract overlays, windows, shutters, "
                "and thin over-strokes with visible oil brushwork. Paint ZERO numbers or text."
            )
            try:
                retry_aligned, retry_meta, retry_align = _run_and_postprocess(anchor_prompt, include_crops=False)
                r_de, r_sky = _measure_stage2_drift(retry_aligned, source_stage_rgb, finished_rgb)
                r_good, r_accept_over_fb = should_accept_stage2_peel(
                    retry_align,
                    r_de,
                    r_sky,
                    has_overlays=has_s2_overlays,
                )
                r_better_aligned = r_accept_over_fb and (
                    (not s2_accept_over_fb)
                    or (r_de + r_sky / 100.0) < (coarse_de + sky_occ / 100.0)
                )
                if r_good or r_better_aligned:
                    aligned, call_meta, align_meta = retry_aligned, retry_meta, retry_align
                    coarse_de, sky_occ = r_de, r_sky
                    s2_accept_over_fb = r_accept_over_fb
                timings["gemini"] += int(retry_meta.get("elapsed_ms", 0))
            except LayerSimError as exc:
                if exc.code in ("cancelled", "gemini_credits_depleted", "gemini_auth_error", "gemini_not_configured"):
                    raise
                _log.warning("stage2_drift_retry_failed", extra={"err": str(exc), "code": exc.code})
            if not s2_accept_over_fb:
                _log.warning(
                    "stage2_deterministic_fallback_used",
                    extra={
                        "coarse_de": round(coarse_de, 4),
                        "sky_occ_pct": round(sky_occ, 2),
                        "ecc_cc": align_meta.get("cc"),
                    },
                )
                aligned = _deterministic_stage2_oil_wash_oklab(source_stage_rgb)
                align_meta = {"applied": True, "source": "deterministic_fallback", "cc": 1.0, "dx": 0.0, "dy": 0.0}
        else:
            src_sobel = _sobel_mean(source_stage_rgb)
            peel_sobel = _sobel_mean(aligned)
            is_portrait_like = bool(norm_brief_peel and norm_brief_peel.get("genre") in ("portrait", "figure"))
            sobel_thresh = 0.78 if is_portrait_like else 0.68
            if peel_sobel > sobel_thresh * max(1.0, src_sobel):
                _log.warning(
                    "stage2_undersimplified_retry_triggered",
                    extra={
                        "src_sobel": round(src_sobel, 2),
                        "peel_sobel": round(peel_sobel, 2),
                        "ratio": round(peel_sobel / max(1.0, src_sobel), 3),
                        "is_portrait": is_portrait_like,
                    },
                )
                if is_portrait_like:
                    concise_prompt = (
                        "Repaint this oil portrait in-place as a rough, unfinished first-session thinned-oil "
                        "lay-in (~20% finished, painted exclusively with a wide 1-inch flat bristle brush in large "
                        "visible planar strokes). Block the head, hair, and hand into broad geometric light-and-shadow "
                        "colour masses: fill the eye sockets, brow shadow, under-nose, and mouth line with simple "
                        "unblended warm-umber shadow brushstrokes so ZERO pupils, irises, white sclera, eyelashes, or "
                        "facial wrinkles remain. Block the shirt into 3-4 wide unmodeled local-colour brush planes "
                        "(NO collar seams, pocket, buttons, or small folds) and simplify background shelves/chair/"
                        "lamp into wide, quiet tonal oil washes (NO individual book spines). Keep exact outer "
                        "silhouettes, hand-on-cheek placement, and true local hues/values at exact pixel coordinates. "
                        "Do NOT blur and draw zero text."
                    )
                else:
                    concise_prompt = (
                        "Repaint the attached oil painting in-place as a bold, loose first-session thinned-oil "
                        "underpainting lay-in (~25% finished, painted with a large #12 flat bristle brush). "
                        "DO NOT blur or defocus the image! Genuinely SUBTRACT all fine details, perforated tree-canopy "
                        "leaf/blossom dabs over sky and walls, secondary windows/shutters/doorway details/roof-tile "
                        "dashes, open see-through fishing nets/meshes/lattices (NEVER fill an open net into a solid "
                        "opaque blob!), crisp eyes/pupils/eyelashes/brows/wrinkles, shirt seams/buttons/hat bands/small "
                        "folds, book spines, small boats/props, and thin over-strokes — replacing them with unbroken, "
                        "brushy oil tonal washes at the EXACT same pixel positions and true local hues and values. "
                        "Never replace painted grass, land, or clothing with bare canvas. Keep solid primary figures, "
                        "chairs, head/hand/arm/limb silhouettes, and major trunks as simple undivided local-colour "
                        "washes in exact place. Invent nothing new and draw zero text or numbers."
                    )
                try:
                    retry_aligned, retry_meta, retry_align = _run_and_postprocess(
                        concise_prompt,
                        include_crops=False,
                    )
                    r_coarse_de, r_sky_occ = _measure_stage2_drift(retry_aligned, source_stage_rgb, finished_rgb)
                    if (
                        _is_in_place_aligned(retry_align, 0.16)
                        and r_coarse_de <= max_de
                        and r_sky_occ <= 11.5
                        and _sobel_mean(retry_aligned) < peel_sobel
                    ):
                        aligned, call_meta, align_meta = retry_aligned, retry_meta, retry_align
                    timings["gemini"] += int(retry_meta.get("elapsed_ms", 0))
                except LayerSimError as exc:
                    if exc.code in ("cancelled", "gemini_credits_depleted", "gemini_auth_error", "gemini_not_configured"):
                        raise
                    _log.warning("stage2_undersimplified_retry_failed", extra={"err": str(exc), "code": exc.code})

    if target_stage_index == 2:
        with timed_step("chroma_lock", cv_metric=True, server_timing_key="cv", timings_out=timings):
            aligned = preserve_coherent_chromatic_masses_oklab(aligned, source_stage_rgb)

    timings["total"] = int(round((time.perf_counter() - t0) * 1000))
    _log.info(
        "layer_peel_stage_complete",
        extra={
            "stage": target_stage_index,
            "model": call_meta.get("model"),
            "attempts": call_meta.get("attempts"),
            "dims": f"{pad_meta.orig_w}x{pad_meta.orig_h}",
            "aspect_ratio": pad_meta.aspect_ratio,
            "alignment": align_meta,
            "timings_ms": timings,
            "rss_mb": get_rss_mb(),
        },
    )
    return aligned, {
        "aspect_ratio": pad_meta.aspect_ratio,
        "model": call_meta.get("model"),
        "attempts": call_meta.get("attempts"),
        "alignment": align_meta,
        "timings_ms": timings,
    }


def get_demo_layer_plan() -> dict[str, Any]:
    """Return the bundled $0 pre-rendered London · Sunset Terrace layer progression."""
    return {
        "id": 0,
        "artwork_id": None,
        "title": "London · Sunset Terrace (Pre-Rendered Demo)",
        "quality_tier": "pro",
        "status": "ready",
        "is_demo": True,
        "line_drawing_path": "./assets/demos/layer_sim/stage_1_lines.png",
        "artist_summary": (
            "Low warm sunset rakes across a pale pink stucco terrace while cool blue-violet shadows anchor the road "
            "and chimney plane. The #1 trap is cutting around the lampposts, bare winter twigs, and railings during "
            "the block-in—sweep sky, pink walls, and street washes continuously behind them, wait for touch-dry, "
            "and lay crisp linear over-strokes last."
        ),
        "ground_json": {
            "name": "Warm Raw-Sienna Linen",
            "hex": "#C99A6E",
            "visible_evidence": (
                "Breathing patches of warm buff imprimatura remain visible along the right-hand shrubbery, "
                "between terrace chimneys, and at the lower curb edges."
            ),
        },
        "strategy_brief_json": {
            "genre": "streetscape",
            "spatial_scheme": "back_to_front",
            "spatial_scheme_rationale": "Clear recession from sky/distant terrace facades to road/midground trunks and foreground shrubbery.",
            "spatial_areas": [
                {"label": "Background", "zone_elements": "Winter sky, distant roofline, chimneys, and far terrace facades"},
                {"label": "Middle Ground", "zone_elements": "Pink stucco terrace walls, left brick bay, and receding street plane"},
                {"label": "Foreground", "zone_elements": "Turquoise foreground tree trunks, right evergreen shrubbery, and lower curb"},
            ],
            "subject_summary": (
                "Plein-air oil painting of a sunlit pink stucco London terrace streetscape with bare winter "
                "trees, wrought-iron railings, lampposts, a walking figure, and cool blue-violet road shadows."
            ),
            "painting_style": "Loose British impressionist plein-air oil over warm raw-sienna toned linen.",
            "integral_elements_keep_intact": [
                "Receding pink stucco terrace roofline, left brick facade, and street perspective",
                "Continuous cool grey-blue winter sky and violet-grey road base planes",
                "Warm #C99A6E bare linen ground breathing through the right shrubbery and lower curb",
            ],
            "true_thin_overlays": [
                "Bare dark winter twigs and tree branches crossing the sky and pink walls",
                "Dark street lampposts, wrought-iron railings, pedestrian figure, and white window muntins",
            ],
            "bare_ground_strategy": "Keep warm raw-sienna imprimatura visible along the right-hand shrubbery and edges.",
            "stage_strategy_rules": {
                "stage_2_blockin": "Sweep unbroken sky, pink terrace, brick facade, and road washes behind all future ironwork and twigs.",
                "stage_3_planes": "Establish turquoise foreground trunks, dry-brushed evergreen shrubbery over bare linen, and recessed dark window openings.",
                "stage_4_modeling": "Refine sunlit warm terrace glow and foliage texture before linear over-strokes.",
                "stage_5_details": "Pull dark lampposts, bare winter twigs, wrought-iron railings, and crisp white window muntins on top once touch-dry.",
                "stage_6_accents": "Add final sunset road rays and bright window sparks.",
            },
            "peel_do_not_invent": [
                "Do NOT turn organic oil brushwork into flat cartoon polygons",
                "Do NOT overpaint persistent bare raw-sienna linen on the right",
                "Do NOT shift terrace rooflines or street perspective",
                "NEVER make up, add, or relocate any structure—only subtract each stage's added strokes and simplify the space left behind",
                "Do NOT make unnecessary colour changes—keep frozen areas 100% colour-identical and preserve exact local hue and value when simplifying",
            ],
        },
        "stages_json": [
            {
                "stage_index": 0,
                "key": "ground",
                "title": "Stage 0 · Toned Linen Ground",
                "session": "Prep",
                "drying_before": "let_dry",
                "technique": "toned_ground",
                "brush_suggestion": "Cotton rag or 2-inch flat mottler",
                "line_drawing_aid": {
                    "recommended": False,
                    "opacity_pct": 25,
                    "note": "Keep faint charcoal placement lines light so the imprimatura stays warm and luminous.",
                },
                "palette_mixes": [
                    {
                        "name": "Raw Sienna Imprimatura",
                        "hex": "#C99A6E",
                        "mix_recipe": "Raw Sienna + splash of Mineral Spirits, wiped thin",
                        "role": "Warm mid-tone ground",
                    }
                ],
                "artist_notes": (
                    "Start with a thin, translucent warm buff wash wiped evenly across primed linen. "
                    "It eliminates stark white glare so both cool grey-blue sky washes and sunlit pink facades "
                    "read accurately from the very first brushload."
                ),
                "reverse_peel_prompt": "",
                "image_path": "./assets/demos/layer_sim/stage_0_ground.jpg",
                "line_drawing_path": None,
            },
            {
                "stage_index": 1,
                "key": "underdrawing",
                "title": "Stage 1 · Line Drawing & Placement Wash",
                "session": "Session 1: Underdrawing",
                "drying_before": "wet_on_wet",
                "technique": "underdrawing_wash",
                "brush_suggestion": "#2 round / rigger + wide wash flat",
                "line_drawing_aid": {
                    "recommended": True,
                    "opacity_pct": 40,
                    "note": "Auto-extracted from Stage 2's clean block-in so major roof, wall, and road planes align before thick paint.",
                },
                "palette_mixes": [
                    {
                        "name": "Raw Umber Drawing Ink",
                        "hex": "#36241B",
                        "mix_recipe": "Raw Umber + Mineral Spirits (lean brush drawing)",
                        "role": "Major structural lines",
                    },
                    {
                        "name": "Raw Sienna Imprimatura",
                        "hex": "#C99A6E",
                        "mix_recipe": "Thin wipe underlying the placement wash",
                        "role": "Toned linen ground",
                    },
                ],
                "artist_notes": (
                    "Auto-generated from Stage 2's simplified block-in: sketch only the big roof silhouettes, "
                    "horizon, and road sweep in lean raw umber over a soft turpentine wash so you can check proportions "
                    "calmly without fussing over twigs or lampposts."
                ),
                "reverse_peel_prompt": "",
                "image_path": "./assets/demos/layer_sim/stage_1_underdrawing.jpg",
                "line_drawing_path": "./assets/demos/layer_sim/stage_1_lines.png",
            },
            {
                "stage_index": 2,
                "key": "block_in",
                "title": "Stage 2 · Sky, Terrace & Road Block-In",
                "session": "Session 1: Underpainting",
                "drying_before": "let_dry",
                "technique": "thin_wash",
                "brush_suggestion": "#10 flat hog bristle",
                "line_drawing_aid": {
                    "recommended": True,
                    "opacity_pct": 40,
                    "note": "Helpful to lock the receding cornice line and left brick facade perspective before big washes.",
                },
                "palette_mixes": [
                    {
                        "name": "Cool Winter Sky",
                        "hex": "#8B9AB6",
                        "mix_recipe": "Ultramarine + Burnt Umber + Titanium White",
                        "role": "Sky wash",
                    },
                    {
                        "name": "Sunlit Pink Stucco",
                        "hex": "#E8A89A",
                        "mix_recipe": "Cadmium Red Light + Yellow Ochre + White",
                        "role": "Continuous wall wash",
                    },
                    {
                        "name": "Brick Red Bay",
                        "hex": "#C8472E",
                        "mix_recipe": "Venetian Red + touch of Cadmium Scarlet",
                        "role": "Warm accent facade",
                    },
                    {
                        "name": "Cool Tarmac Shadow",
                        "hex": "#7C748F",
                        "mix_recipe": "Cobalt Blue + Alizarin + Raw Umber + White",
                        "role": "Road base plane",
                    },
                ],
                "artist_notes": (
                    "Sweep the cool grey-blue sky, sunlit pink terrace, and violet-grey road boldly as unbroken planes—"
                    "straight behind where the lamppost, railings, and bare twigs will eventually sit. Leave slivers of "
                    "the warm #C99A6E linen ground breathing on the right side."
                ),
                "reverse_peel_prompt": "",
                "image_path": "./assets/demos/layer_sim/stage_1_blockin.jpg",
                "line_drawing_path": None,
            },
            {
                "stage_index": 3,
                "key": "masses",
                "title": "Stage 3 · Foreground Trunks, Shrubbery & Windows",
                "session": "Session 2: Masses",
                "drying_before": "tacky_lean",
                "technique": "dry_brush_scumble",
                "brush_suggestion": "#6 filbert + dry hog flat",
                "line_drawing_aid": {
                    "recommended": True,
                    "opacity_pct": 35,
                    "note": "Toggle construction lines to space the foreground tree trunks and recessed dark window openings cleanly.",
                },
                "palette_mixes": [
                    {
                        "name": "Mossy Bark Verdigris",
                        "hex": "#398D7B",
                        "mix_recipe": "Viridian + Yellow Ochre + Titanium White",
                        "role": "Lit foreground trunk",
                    },
                    {
                        "name": "Scumbled Evergreen",
                        "hex": "#254A48",
                        "mix_recipe": "Phthalo Green + Burnt Sienna + Ochre",
                        "role": "Dry-brushed shrubbery",
                    },
                    {
                        "name": "Warm Terrace Glow",
                        "hex": "#E8A89A",
                        "mix_recipe": "Cadmium Red Light + White (opaque pass)",
                        "role": "Reflected light strips",
                    },
                ],
                "artist_notes": (
                    "Drag dry-brushed deep teal-green shrubbery over the bare toned linen so warm canvas flecks sparkle "
                    "through the foliage. Establish the bold turquoise-green foreground trunks and dark recessed window "
                    "rectangles before letting the entire canvas set touch-dry."
                ),
                "reverse_peel_prompt": (
                    "Remove the two large foreground tree trunks on the right, the dry-brushed dark green shrubbery "
                    "on the right, and the dark recessed window interiors, exposing continuous Session 1 terrace washes "
                    "and warm raw-sienna toned linen ground beneath."
                ),
                "image_path": "./assets/demos/layer_sim/stage_2_masses.jpg",
                "line_drawing_path": None,
            },
            {
                "stage_index": 4,
                "key": "finished",
                "title": "Stage 4 · Lampposts, Twigs, Railings & Window Muntins",
                "session": "Session 3: Linear Over-Strokes",
                "drying_before": "let_dry",
                "technique": "linear_overstroke",
                "brush_suggestion": "#2 rigger / sword liner + #4 flat",
                "line_drawing_aid": {
                    "recommended": True,
                    "opacity_pct": 50,
                    "note": "Auto-recommended: lock lampposts, railings, and white window muntins squarely over dry paint.",
                },
                "palette_mixes": [
                    {
                        "name": "Ironwork Near-Black",
                        "hex": "#231E21",
                        "mix_recipe": "Ultramarine + Burnt Umber (zero tube black)",
                        "role": "Lampposts, railings & twigs",
                    },
                    {
                        "name": "Warm Window Spark",
                        "hex": "#F4E8C7",
                        "mix_recipe": "Naples Yellow Light + Titanium White",
                        "role": "Crisp muntins & interior glow",
                    },
                    {
                        "name": "Sunset Rim Highlight",
                        "hex": "#F0937E",
                        "mix_recipe": "Cadmium Red Light + Yellow Ochre + White",
                        "role": "Last-touch road rays",
                    },
                ],
                "artist_notes": (
                    "WAIT until Session 2 is touch-dry so dark ironwork never smears into the sunlit pink facade. "
                    "Pull confident calligraphic winter branches, street lampposts, railings, the walking figure, "
                    "and bright crisp window muntins directly on top in one decisive final pass."
                ),
                "reverse_peel_prompt": (
                    "Remove the dark street lampposts, the fine black bare winter twigs against the sky and pink "
                    "terrace, the wrought-iron railings on the left, the dark pedestrian figure, and the crisp white "
                    "window muntins and reflections, filling smoothly with matching continuous background brushstrokes."
                ),
                "image_path": "./assets/demos/layer_sim/stage_3_finished.jpg",
                "line_drawing_path": None,
            },
        ],
        "error_message": None,
        "created_at": None,
        "updated_at": None,
    }
