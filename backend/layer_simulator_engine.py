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

    lines_bw: np.ndarray | None = None
    if effective_models_dir is not None:
        try:
            from backend.line_drawing_engine import get_line_drawing_engine

            buf = io.BytesIO()
            Image.fromarray(coarse_rgb).save(buf, format="PNG")
            raw_bytes = buf.getvalue()
            engine = get_line_drawing_engine(effective_models_dir)
            png_out, _ = engine.generate(
                raw_bytes,
                edge_threshold=edge_threshold,
                feature_focus=feature_focus,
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
            ink = np.clip((ink.astype(np.float32) - 35.0) * (255.0 / 130.0), 0.0, 255.0).astype(np.uint8)
            lines_bw = 255 - ink
        except Exception as exc:
            _log.warning("stage1_teed_fallback_to_sobel", extra={"err": str(exc), "dims": f"{w}x{h}"})
            lines_bw = None

    if lines_bw is None:
        lines_bw = _fallback_structural_lines_bw(coarse_rgb)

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
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    match = re.search(r"\{.*\}", raw, flags=re.DOTALL)
    if match:
        parsed = json.loads(match.group(0))
        if isinstance(parsed, dict):
            return parsed
    raise LayerSimError("Gemini planner did not return valid JSON.")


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
                "ONLY, while leaving Areas 2 and 3 in Stage 2's clean major-value block-in—still before final "
                "crisp highlights and cross-area linear accents."
            ),
            "reverse_peel_prompt": (
                "Subtract ONLY the painterly surface brushwork, texture strokes, and localized colour variations "
                "added in Area 1, and simplify ONLY the space left behind by any removed stroke seamlessly into "
                "Stage 2's clean underlying major-value block-in planes while preserving Area 1's exact true "
                "average local hue, value, and colour temperature. Keep Areas 2 and 3 untouched in clean block-in "
                "and 100% colour-identical strictly inside their exact pixel boundaries—NEVER make up stuff, add "
                "stuff, move edges, make unnecessary colour changes, or change the structure in any way that "
                "would cause a wrong thing to be drawn or painted requiring fixing in later layers."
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
                "ONLY, keeping Area 1 modeled and Area 3 in Stage 2's clean major-value block-in—still before "
                "final crisp detail strokes and highlights."
            ),
            "reverse_peel_prompt": (
                "Subtract ONLY the painterly surface brushwork, half-tone subdivisions, and localized colour "
                "variations added in Area 2, and simplify ONLY the space left behind seamlessly into Stage 2's "
                "clean underlying major-value block-in planes while preserving Area 2's exact true average local "
                "hue, value, and colour temperature. Keep Area 1 100% untouched and colour-identical with full "
                "painterly brushwork intact and keep Area 3 untouched and colour-identical in clean block-in—"
                "NEVER make up stuff, add stuff, make unnecessary colour changes, relocate, or alter any "
                "structure, pose, or likeness."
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
                "Subtract ONLY the painterly surface brushwork, texture dabs, and localized colour variations "
                "added in Area 3, and simplify ONLY the space left behind seamlessly into Stage 2's clean "
                "underlying major-value block-in planes while preserving Area 3's exact true average local hue, "
                "value, and colour temperature. Keep Areas 1 and 2 100% untouched and colour-identical with full "
                "painterly brushwork intact—NEVER make up stuff, add stuff, make unnecessary colour changes, "
                "relocate, or alter any structure, pose, or likeness."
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
        "- Stage 2 (`thin_wash` or `opaque_block_in`, Full-Canvas Major Shapes & Value Block-In — Preserving Bare "
        "Ground): Complete, clean, calm, broad/flat block-in of ALL major shapes and light-vs-shadow value planes "
        "across 100% of the canvas locked strictly to the EXACT pixel coordinates and structural boundaries of the "
        "finished painting — zero surface brushwork clutter, texture dabs, or fine details (do NOT waste Stage 3 "
        "on another global block-in; Stage 2 IS the unified major-value block-in across all three spatial areas!). "
        "Carefully leave bare warm toned ground open wherever toned ground remains visible; preserve the "
        "exact true local hue, value, and colour temperature of every mass from the finished painting (NO "
        "unnecessary colour changes or invented muted/earth underpainting shifts that would force repainting "
        "the colour later); keep genuine thin oil paint texture on linen (`NO flat cartoon/vector cutouts, NO "
        "fine details, and NEVER make up, add, move, resize, or re-compose any structure — nothing may appear "
        "in Stage 2 that would draw or paint a wrong thing requiring fixing in later layers`; "
        "`reverse_peel_prompt`: \"\")."
    )

    last_idx = target_stages - 1
    if target_stages == 7:
        lines.extend(
            [
                f"- Stage 3 (`opaque_block_in`, {a1_label} Form Modeling & Brushwork): Develop painterly form "
                f"modeling, brushwork texture, and local colour variations in **Area 1 ({a1_label}: {a1_desc}) "
                "ONLY**, while **Area 2 and Area 3 remain in Stage 2's clean major-value block-in**. The stage "
                f"`title` MUST name this spatial area (e.g., `Stage 3 · {a1_label}: ...`). `reverse_peel_prompt` "
                "MUST ONLY subtract the painterly modeling, surface texture strokes, and colour variations added "
                f"in {a1_label} (simplifying any space left behind by removed small strokes into {a1_label}'s "
                f"clean underlying value planes) keeping {a1_label}'s exact true average local hue and value so "
                f"{a1_label} returns to Stage 2's clean major-value block-in smoothness matching {a2_label} and "
                f"{a3_label}, while keeping {a2_label} and {a3_label} 100% untouched and colour-identical (NO "
                "unnecessary colour changes, re-tinting, or global shifts) and NEVER making up stuff, adding "
                "stuff, or changing the structure in any way that means a wrong thing will be drawn or painted "
                "requiring fixing in later layers.",
                f"- Stage 4 (`opaque_block_in`, {a2_label} Form Modeling & Brushwork): Develop painterly form "
                f"modeling, brushwork texture, and local colour variations in **Area 2 ({a2_label}: {a2_desc}) "
                f"ONLY**, while **{a1_label} stays modeled from Stage 3 and {a3_label} remains in Stage 2's clean "
                f"major-value block-in**. The stage `title` MUST name {a2_label} (e.g., `Stage 4 · {a2_label}: ...`). "
                "`reverse_peel_prompt` MUST ONLY subtract the painterly modeling and surface brushwork added in "
                f"{a2_label} (simplifying the space left behind into Stage 2's clean major-value block-in planes "
                f"keeping {a2_label}'s exact true average local hue and value), while keeping **{a1_label} 100% "
                f"untouched and colour-identical with full painterly brushwork intact** and **{a3_label} 100% "
                "untouched and colour-identical in clean block-in**—NO unnecessary colour changes, and NEVER "
                "making up stuff, adding stuff, or altering structure.",
                f"- Stage 5 (`opaque_block_in`, {a3_label} Form Modeling & Brushwork): Develop painterly form "
                f"modeling, brushwork texture, and local colour variations in **Area 3 ({a3_label}: {a3_desc}) "
                f"ONLY**, while **{a1_label} and {a2_label} stay modeled** (so all 3 areas across the canvas now "
                "have full painterly modeling, just before final crisp top-layer details & highlights). The stage "
                f"`title` MUST name {a3_label} (e.g., `Stage 5 · {a3_label}: ...`). `reverse_peel_prompt` MUST "
                f"ONLY subtract the painterly modeling and surface brushwork added in {a3_label} (simplifying the "
                f"space left behind into Stage 2's clean major-value block-in planes keeping {a3_label}'s exact "
                f"true average local hue and value), while keeping **{a1_label} and {a2_label} 100% untouched "
                "and colour-identical with full painterly brushwork intact**—NO unnecessary colour changes, NEVER "
                "removing integral body parts, and NEVER making up, adding, or changing structure.",
                "- Stage 6 (`linear_overstroke` or `impasto_accent`, Crisp Details, Thin Overlays & Final "
                "Accents — Finished Painting): Add crisp defining micro-details, thin separate linear overlays "
                "crossing zones (ONLY if genuinely present in this painting, such as winter twigs, railings, "
                "lampposts, wires, window muntins, rigging), vibrant colour flashes, and topmost pinpoint impasto "
                "highlights unifying all three areas. `reverse_peel_prompt` MUST ONLY subtract these crisp "
                "defining details, thin linear overlays (if present), colour flashes, and topmost pinpoint accents, "
                "simplifying the tiny spots/strokes left behind into Stage 5's modeled brushwork while leaving all "
                "3 areas' form modeling and structure 100% intact.",
            ]
        )
    else:
        mid_templates = [
            (
                "opaque_block_in",
                f"{a1_label} Form Modeling & Brushwork",
                f"Painterly form modeling, brushwork texture, and local colour variations in {a1_label} ({a1_desc}) ONLY—keeping remaining areas in Stage 2's clean major-value block-in.",
                f"ONLY subtract the painterly modeling and surface brushwork added in {a1_label}, simplify the exact space left behind seamlessly into Stage 2's clean underlying major-value planes keeping {a1_label}'s exact true average local hue and value, keep remaining areas 100% untouched and colour-identical, and NEVER make up, add, or change structure.",
            ),
            (
                "opaque_block_in",
                f"{a2_label} Form Modeling & Brushwork",
                f"Painterly form modeling, brushwork texture, and local colour variations in {a2_label} ({a2_desc}) ONLY—keeping {a1_label} modeled and remaining area in Stage 2's clean block-in.",
                f"ONLY subtract the painterly modeling and surface brushwork added in {a2_label}, simplifying the space left behind seamlessly into Stage 2's clean underlying planes keeping {a2_label}'s exact true average local hue and value while keeping {a1_label} 100% untouched and colour-identical with full brushwork intact—NEVER make up, add, or change structure.",
            ),
            (
                "opaque_block_in",
                f"{a3_label} Form Modeling & Brushwork",
                f"Painterly form modeling, brushwork texture, and local colour variations in {a3_label} ({a3_desc}) ONLY—completing painterly modeling across all three areas.",
                f"ONLY subtract the painterly modeling and surface brushwork added in {a3_label}, simplifying the space left behind seamlessly into Stage 2's clean underlying planes keeping {a3_label}'s exact true average local hue and value while keeping {a1_label} and {a2_label} 100% untouched and colour-identical with full brushwork intact—NEVER remove integral anatomy and NEVER make up, add, or change structure.",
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
    Call Gemini REST with 404 model fallback, 400 imageConfig fallback, bounded transient
    retries (429/5xx/timeouts), strict wall-clock budget, and structured logging/metrics.
    """
    t_start = time.monotonic()
    total_attempts = 0
    backoff_base = (2.0, 5.0)
    last_error: LayerSimError | None = None

    for model_idx, model_name in enumerate(candidates):
        _check_cancelled(cancel_event, stage_index)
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
        s = str(item or "").strip()
        if s:
            out.append(s[:max_len])
        if len(out) >= max_items:
            break
    return out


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


def _normalize_spatial_areas(raw_areas: Any, scheme: str) -> list[dict[str, str]]:
    fallbacks = _default_spatial_areas_for_scheme(scheme)
    parsed: list[dict[str, str]] = []
    if isinstance(raw_areas, list):
        for item in raw_areas[:3]:
            if isinstance(item, dict):
                label = str(item.get("label") or item.get("name") or "").strip()[:80]
                zone = str(item.get("zone_elements") or item.get("elements") or item.get("description") or "").strip()[:280]
                if label or zone:
                    idx = len(parsed)
                    parsed.append(
                        {
                            "label": label or fallbacks[idx]["label"],
                            "zone_elements": zone or fallbacks[idx]["zone_elements"],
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
                        }
                    )
                else:
                    parsed.append(
                        {
                            "label": fallbacks[idx]["label"],
                            "zone_elements": s[:280],
                        }
                    )
    while len(parsed) < 3:
        parsed.append(dict(fallbacks[len(parsed)]))
    return parsed[:3]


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
    return {
        "genre": genre,
        "spatial_scheme": spatial_scheme,
        "spatial_scheme_rationale": spatial_scheme_rationale,
        "spatial_areas": spatial_areas,
        "subject_summary": str(raw.get("subject_summary") or "").strip()[:500],
        "painting_style": str(raw.get("painting_style") or "").strip()[:300],
        "integral_elements_keep_intact": _clean_str_list(raw.get("integral_elements_keep_intact")),
        "true_thin_overlays": _clean_str_list(raw.get("true_thin_overlays")),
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
    overlay_lines = (
        "\n".join(f"  - {x}" for x in norm["true_thin_overlays"])
        if norm["true_thin_overlays"]
        else "  - NONE (this painting has NO separate thin linear overlays to delete — use Stage 6 strictly for crisp defining surface details and highlights, NEVER amputate hands/limbs/props)."
    )
    forbid_lines = "\n".join(f"  - {x}" for x in norm["peel_do_not_invent"]) or "  - Never invent new features or texture."
    sr = norm["stage_strategy_rules"]
    rule_lines = "\n".join(
        f"  - {k}: {v}"
        for k, v in (
            ("Stage 2 (Full-Canvas Major Shapes & Value Block-In)", sr["stage_2_blockin"]),
            (f"Stage 3 (Area 1 — {a1['label']})", sr["stage_3_planes"]),
            (f"Stage 4 (Area 2 — {a2['label']})", sr["stage_4_modeling"]),
            (f"Stage 5 (Area 3 — {a3['label']})", sr["stage_5_details"]),
            ("Stage 6 (Crisp Details, Thin Overlays & Final Accents)", sr["stage_6_accents"]),
        )
        if v
    )
    return (
        "PRE-ANALYSED VISUAL STRATEGY BRIEF FOR THIS EXACT PAINTING (OBEY STRICTLY):\n"
        "- NON-NEGOTIABLE SUBTRACTIVE LAW: At every stage going backwards (6 -> 5 -> 4 -> 3 -> 2), ONLY subtract "
        "elements/strokes/details and simplify the space left behind by any removed object into the continuous "
        "underlying plane. NEVER make up stuff, add stuff, or move/resize/change the structure in any way that "
        "means a wrong thing will be drawn or painted that requires fixing in later layers! NEVER make "
        "unnecessary colour changes—keep exact true local hues, values, and colour temperatures in every "
        "blocked-in mass and keep non-active areas 100% colour-identical!\n"
        f"- Detected Genre: {norm['genre']}\n"
        f"- Spatial Build-Up Scheme ({scheme}): {scheme_lbl}{rationale_part}\n"
        f"- SPATIAL AREAS FOR STAGES 3, 4, 5 (PARTITION 100% OF CANVAS):\n{area_lines}\n"
        f"- Observed Subject: {norm['subject_summary']}\n"
        f"- Painting Style: {norm['painting_style']}\n"
        f"- Bare Ground Strategy: {norm['bare_ground_strategy']}\n"
        f"- INTEGRAL ELEMENTS THAT MUST STAY INTACT ACROSS STAGES 2..6:\n{keep_lines}\n"
        f"- TRUE THIN SEPARATE OVERLAYS (ONLY remove these on Stage 6 if listed):\n{overlay_lines}\n"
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
    lines = [
        "PAINTING-SPECIFIC RULES (PRE-ANALYSED FROM THIS EXACT REFERENCE IMAGE — OBEY STRICTLY):",
        (
            f"- Finished Reference Context ({norm['genre']} — context ONLY; NEVER re-add, relocate, or invent "
            f"objects mentioned here if they were subtracted or are being subtracted on this step): "
            f"{norm['subject_summary']}"
            if norm["subject_summary"]
            else f"- Genre: {norm['genre']}"
        ),
        "- NO UNNECESSARY COLOUR CHANGES (STRICT HUE, VALUE & TEMPERATURE LOCK): Keep 100% identical pixel "
        "colours (exact hue, lightness/value, warmth/coolness, and saturation) across all untouched and "
        "already-blocked-in areas with ZERO global colour grading, white-balance drift, or re-tinting. Inside "
        "the active area being simplified, match the exact true average local colour already present in that "
        "zone of the input image—NEVER shift hues (e.g., never shift warm yellow-green land to olive, teal "
        "water to blue, or warm coral sky to cool pink) and NEVER mute or darken colours into invented "
        "underpainting tones!",
    ]
    if norm["painting_style"]:
        lines.append(f"- Brushwork & Style: {norm['painting_style']}")
    if norm["integral_elements_keep_intact"]:
        lines.append("- MUST KEEP INTACT (NEVER erase, amputate, or alter):")
        lines.extend(f"  * {x}" for x in norm["integral_elements_keep_intact"])
    if norm["peel_do_not_invent"]:
        lines.append("- DO NOT INVENT OR HALLUCINATE:")
        lines.extend(f"  * {x}" for x in norm["peel_do_not_invent"])

    sr = norm["stage_strategy_rules"]
    stage_rule_map = {
        2: sr.get("stage_3_planes") or sr.get("stage_2_blockin"),
        3: sr.get("stage_4_modeling"),
        4: sr.get("stage_5_details"),
        5: sr.get("stage_6_accents") or sr.get("stage_5_details"),
    }
    target_goal = stage_rule_map.get(target_stage_index) if target_stage_index is not None else None
    if target_goal:
        lines.append(
            f"- STAGE {target_stage_index} IN-PLACE SUBTRACTIVE BOUNDARY (ONLY subtract later-stage elements "
            "and simplify the space left behind them; keep all remaining structure pixel-locked to the input "
            f"image and NEVER make up, add, move, or re-compose shapes): {target_goal}"
        )

    is_7plus = total_stages is None or total_stages >= 7
    if is_7plus and target_stage_index in (2, 3, 4):
        a1, a2, a3 = norm["spatial_areas"]
        scheme_lbl = SPATIAL_SCHEME_LABELS.get(norm["spatial_scheme"], norm["spatial_scheme"])
        lines.append(f"- REGIONAL ISOLATION LOCK (Scheme: {scheme_lbl}):")
        if target_stage_index == 4:
            lines.append(
                f"  * ACTIVE REGION TO SIMPLIFY TO CLEAN MAJOR-VALUE BLOCK-IN (EDIT ONLY THIS AREA): "
                f"Area 3 ({a3['label']}) — {a3['zone_elements']}. Strip surface texture strokes, local "
                "brushwork dabs, and fine modulations in THIS area ONLY down to clean, calm, broad/flat major "
                "value & base-colour block-in planes while preserving Area 3's exact true average local hue, "
                "value, and warmth/coolness from the input image."
            )
            lines.append(
                "  * FROZEN REGIONS — KEEP 100% PIXEL- AND COLOUR-IDENTICAL WITH FULL PAINTERLY BRUSHWORK INTACT "
                "(ZERO HUE, VALUE, OR SATURATION SHIFT; DO NOT SIMPLIFY OR BLUR): "
                f"Area 1 ({a1['label']}: {a1['zone_elements']}) AND "
                f"Area 2 ({a2['label']}: {a2['zone_elements']})."
            )
        elif target_stage_index == 3:
            lines.append(
                f"  * ACTIVE REGION TO SIMPLIFY TO CLEAN MAJOR-VALUE BLOCK-IN (EDIT ONLY THIS AREA): "
                f"Area 2 ({a2['label']}) — {a2['zone_elements']}. Simplify ONLY this area down to clean, calm, "
                "broad/flat major value & base-colour block-in planes matching the clean block-in smoothness "
                "already visible in Area 3 while preserving Area 2's exact true average local hue, value, and "
                "temperature from the input image."
            )
            lines.append(
                "  * FROZEN MODELED REGION — KEEP 100% PIXEL- AND COLOUR-IDENTICAL WITH FULL PAINTERLY BRUSHWORK "
                f"INTACT: Area 1 ({a1['label']}: {a1['zone_elements']})."
            )
            lines.append(
                "  * FROZEN BLOCKED-IN REGION — KEEP UNTOUCHED IN CLEAN BLOCK-IN AND 100% COLOUR-IDENTICAL "
                f"(ZERO HUE OR VALUE SHIFT): Area 3 ({a3['label']}: {a3['zone_elements']})."
            )
        elif target_stage_index == 2:
            lines.append(
                f"  * ACTIVE REGION TO SIMPLIFY TO CLEAN MAJOR-VALUE BLOCK-IN (EDIT ONLY THIS AREA): "
                f"Area 1 ({a1['label']}) — {a1['zone_elements']}. Simplify ONLY this final modeled area down to "
                "clean, calm, broad/flat major value & base-colour block-in planes matching the clean block-in "
                "smoothness of Areas 2 and 3 while preserving Area 1's exact true average local hue, value, and "
                "warmth/coolness from the input image (completing the Full-Canvas Major Shapes & Value Block-In "
                "without re-tinting the canvas)."
            )
            lines.append(
                "  * FROZEN BLOCKED-IN REGIONS — KEEP UNTOUCHED IN CLEAN BLOCK-IN AND 100% PIXEL- AND "
                "COLOUR-IDENTICAL (ZERO HUE, VALUE, TEMPERATURE, OR SATURATION SHIFT—do NOT alter the colour of "
                f"land, water, or any shape in Areas 2 and 3!): Area 2 ({a2['label']}: {a2['zone_elements']}) "
                f"AND Area 3 ({a3['label']}: {a3['zone_elements']})."
            )

    is_overlay_step = (
        (target_stage_index == 5)
        if is_7plus
        else (total_stages is not None and total_stages >= 5 and target_stage_index == total_stages - 2)
    )
    if is_overlay_step:
        if norm["true_thin_overlays"]:
            lines.append("- TRUE THIN OVERLAYS TO REMOVE ON THIS STEP (reconstruct continuous background behind them):")
            lines.extend(f"  * {x}" for x in norm["true_thin_overlays"])
        else:
            lines.append(
                "- NO SEPARATE OVERLAPPING OBJECTS TO DELETE: This painting has NO thin foreground overlays to erase. "
                "Do NOT remove any hand, limb, facial part, or core structural mass — ONLY subtract crisp fine "
                "surface details/strokes and highlights explicitly named in SURGICAL LAYER REMOVAL INSTRUCTION "
                "and simplify their vacated spots into the underlying modeled oil brushwork."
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
    jpeg_bytes = _encode_rgb_to_jpeg_bytes(artwork_rgb, quality=85, max_dim=1024)
    b64_img = base64.b64encode(jpeg_bytes).decode("ascii")

    prompt = (
        "You are a master oil painting instructor inspecting a finished painting BEFORE planning a "
        "7-stage step-by-step painting breakdown (Stage 0 toned ground -> Stage 1 outlines & placement wash -> "
        "Stage 2 full-canvas clean major shapes & value block-in -> Stage 3 Area 1 form & brushwork -> "
        "Stage 4 Area 2 form & brushwork -> Stage 5 Area 3 form & brushwork -> Stage 6 crisp details, thin "
        "overlays & final accents).\n\n"
        "NON-NEGOTIABLE SUBTRACTIVE & STRUCTURAL LOCK RULE:\n"
        "At EACH stage going backwards (6 -> 5 -> 4 -> 3 -> 2), the image edit MUST ONLY subtract stuff "
        "(strokes, details, or foreground objects painted on top in later stages) AND THEN simplify the space "
        "left behind by the removed object into the continuous underlying background plane (or bare ground), "
        "or simplify internal subdivisions strictly inside a kept shape's exact outline. It must NEVER make up "
        "stuff, NEVER add stuff, and NEVER move, resize, relocate, or change the structure in any way that "
        "means a wrong thing will be drawn (in Stage 1) or painted (in Stages 2..5) that will require fixing "
        "in later layers. In addition, NEVER make unnecessary colour changes: every stage MUST preserve the "
        "painting's exact true local colours (hue, value/lightness, warmth/coolness, and saturation)—never "
        "invent muted, darkened, desaturated, or hue-shifted underpainting tones, and never shift the colour "
        "of areas outside the active region being simplified.\n\n"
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
        "`Background`, `Middle Ground`, `Foreground`, `Left Area`, or `Primary Focal Subject`) and `zone_elements` "
        "(exact painted objects/planes in that zone).\n"
        "5. `subject_summary`: 1-2 factual sentences naming what is actually depicted (for a portrait/figure: "
        "explicitly note pose, hand placement, expression, and whether the face is clean-shaven or bearded).\n"
        "6. `painting_style`: Brief description of the brushwork and oil technique observed.\n"
        "7. `integral_elements_keep_intact`: 3-6 core subject/structural elements that MUST stay pixel-locked "
        "and intact across Stages 2..6 (for portraits/figures: head, facial likeness, clean-shaven/bearded state, "
        "expression, hands resting on cheek/lap, arms, clothing silhouette, major background masses; for "
        "landscapes/waterscapes/streetscapes/still-lifes: exact horizon line, riverbanks/water channels/walls, "
        "primary foundational structural boundaries, and outer canvas/easel border if photographed on an easel).\n"
        "8. `true_thin_overlays`: ONLY list genuinely separate thin linear foreground elements painted ON TOP "
        "of a continuous background plane (e.g., bare winter twigs/branches crossing sky/walls, wrought-iron "
        "railings, lampposts, overhead wires, window muntins, boat rigging). CRITICAL: For portraits, figures, "
        "interiors, or still lifes without thin linear overlays crossing a background, return an EMPTY array "
        "`[]`! NEVER list a person's hand, fingers, arm, head, collar, or main furniture as an overlay.\n"
        "9. `bare_ground_strategy`: Note whether bare toned canvas/linen shows through and where to keep it open.\n"
        "10. `stage_strategy_rules`: Write one crisp, painting-specific **in-place subtractive boundary** for "
        "each of `stage_2_blockin`, `stage_3_planes`, `stage_4_modeling`, `stage_5_details`, `stage_6_accents`:\n"
        "    - `stage_2_blockin`: Full-canvas clean major shapes & light/shadow value block-in across all 3 areas "
        "(clean flat/broad value planes pixel-locked to final geometry, holding the exact true average local hue, "
        "value, and temperature of each painted zone with zero surface brushwork clutter, preserving bare ground; "
        "NEVER ask for shifted/muted underpainting colours or describe it as a re-composed abstract scene).\n"
        "    - `stage_3_planes`: Simplify ONLY Area 1 down to Stage 2's clean block-in (preserving Area 1's exact "
        "true average local hue, value, and temperature) while Areas 2 & 3 stay 100% colour-identical in clean "
        "block-in (forward: paint Area 1 modeling & brushwork).\n"
        "    - `stage_4_modeling`: Simplify ONLY Area 2 down to Stage 2's clean block-in (preserving Area 2's "
        "exact true average local hue, value, and temperature) while keeping Area 1 100% untouched and "
        "colour-identical with full brushwork and Area 3 100% colour-identical in clean block-in (forward: paint "
        "Area 2 modeling & brushwork).\n"
        "    - `stage_5_details`: Simplify ONLY Area 3 down to Stage 2's clean block-in (preserving Area 3's "
        "exact true average local hue, value, and temperature) while keeping Areas 1 & 2 100% untouched and "
        "colour-identical with full brushwork (forward: paint Area 3 modeling & brushwork).\n"
        "    - `stage_6_accents`: Subtract ONLY final crisp defining details, cross-area thin overlays (if any), "
        "colour flashes, and pinpoint impasto highlights across the painting while keeping all 3 areas' painterly "
        "modeling and colours intact.\n"
        "11. `peel_do_not_invent`: 3-6 specific anti-hallucination rules tailored to THIS image's risks "
        "(e.g. for landscapes/scenes: 'Do NOT invent, relocate, or resize any tree trunk, branch, animal, boat, "
        "figure, or building', 'When removing foreground objects (boats, figures, animals, trunks), fill ONLY "
        "the space they occupied with the continuous surrounding water/grass/sky — NEVER invent replacement "
        "shapes elsewhere', 'Do NOT make unnecessary colour changes or shift the hue, value, temperature, or "
        "saturation of land, water, sky, skin, or any already-blocked-in / frozen area between stages', 'NEVER "
        "alter structural geometry in any way that draws or paints a wrong thing requiring fixing in later "
        "layers'; for a clean-shaven portrait: 'Do NOT invent stubble or facial hair', 'Do NOT remove the hand "
        "resting against the cheek or leave an empty sleeve cuff', 'Do NOT alter facial identity or expression', "
        "'Do NOT sharpen background books or fabric folds').\n\n"
        "Return strict JSON matching this exact structure:\n"
        "{\n"
        '  "genre": "landscape",\n'
        '  "spatial_scheme": "back_to_front",\n'
        '  "spatial_scheme_rationale": "...",\n'
        '  "spatial_areas": [\n'
        '    { "label": "Background", "zone_elements": "..." },\n'
        '    { "label": "Middle Ground", "zone_elements": "..." },\n'
        '    { "label": "Foreground", "zone_elements": "..." }\n'
        '  ],\n'
        '  "subject_summary": "...",\n'
        '  "painting_style": "...",\n'
        '  "integral_elements_keep_intact": ["..."],\n'
        '  "true_thin_overlays": [],\n'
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
        ("gemini-3.1-pro-preview", "gemini-3.8-flash", "gemini-pro-latest", "gemini-flash-latest"),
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
        deadline_s=50.0,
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
        "clean Major Shapes & Value Block-In across the entire canvas — do NOT waste Stage 3 on another global "
        "block-in! Never model the whole canvas in one jump across Stage 4: partition the canvas across Stages 3, "
        "4, and 5 following the 3 spatial areas from the brief (`Background -> Middle Ground -> Foreground`, "
        "`Left -> Middle -> Right`, `Right -> Middle -> Left`, `Top -> Middle -> Bottom`, or `Background "
        "Surroundings -> Supporting Area -> Primary Focal Area`). Name each stage title after its specific "
        "spatial area and write its `reverse_peel_prompt` to simplify **ONLY that stage's area** back to Stage "
        "2's clean major-value block-in while freezing the other two areas!\n"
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
        "- LANDSCAPE / STREETSCAPE DE-OCCLUSION RULE: ONLY when this painting genuinely has thin separate "
        "overlapping linear elements painted over continuous background planes (winter twigs, branches, railings, "
        "lampposts, wires, window muntins, rigging), remove those cross-area thin overlays cleanly in Stage 6's "
        "peel. When subtracted, simplify ONLY the space left behind by the removed object into the continuous "
        "underlying plane, and NEVER replace removed elements with invented or relocated shapes elsewhere.\n"
        "- Indicate genuine drying breaks (`wet_on_wet`, `tacky_lean`, or `let_dry`). Crisp over-strokes and "
        "bright final accents often follow a `let_dry` break.\n"
        "- Recommend `line_drawing_aid.recommended = true` on Stage 1 and precision/structural stages.\n"
        f"- For `reverse_peel_prompt` on stages 3..{target_stages - 1}: explicitly state (1) WHICH spatial area "
        "(for Stages 3, 4, 5) or crisp top-layer details/overlays (for Stage 6) to subtract, (2) how to simplify "
        "the space left behind into Stage 2's clean major-value block-in planes (or Stage 5's modeled brushwork), "
        "(3) WHICH other areas MUST stay 100% frozen/untouched, and (4) that all remaining structural geometry "
        "MUST stay pixel-locked in place with zero invented, added, moved, or resized shapes. Preserve subject "
        "identity, pose, and bare toned ground.\n"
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
        ("gemini-3.1-pro-preview", "gemini-3.8-flash", "gemini-pro-latest", "gemini-flash-latest"),
    )
    deadline_budget = 85.0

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

    parsed, call_meta = _request_plan(prompt, deadline_budget)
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
            "STAGE DEPTH RULE (Stage 2 — Full-Canvas Major Shapes & Value Block-In, Peel Area 1 to Block-In, "
            "Preserving Bare Ground):\n"
            "- Follow SURGICAL LAYER REMOVAL INSTRUCTION to ONLY subtract the painterly surface brushwork, texture "
            "strokes, and fine modulations inside Area 1, and simplify ONLY the space left behind by removed "
            "strokes/elements into clean, calm, broad/flat major value & base-colour block-in planes matching the "
            "clean flat/broad block-in smoothness of Areas 2 and 3 while preserving Area 1's exact true local hues "
            "and values from the input image.\n"
            "- Keep Areas 2 and 3 untouched in their clean major-value block-in and 100% PIXEL- AND "
            "COLOUR-IDENTICAL to the input image (do NOT shift, mute, darken, cool, warm, or re-tint the colour "
            "of land, water, figures, or any shape in Areas 2 and 3; zero global palette shift across the canvas), "
            "and keep every remaining shape strictly inside its EXACT existing pixel boundaries and silhouette "
            "from the input image.\n"
            "- CRITICAL STAGE 2 STRUCTURAL LOCK: Stage 1's line drawing is traced directly from Stage 2. NEVER "
            "re-compose or redesign the scene, NEVER move, shift, or resize any boundary, and NEVER make up, add, "
            "or relocate any tree trunk, branch, animal, figure, boat, building, or shape so that nothing wrong is "
            "drawn or painted that would require fixing in later layers.\n"
            f"- Retain genuine oil brushwork texture on linen (NEVER flat vector polygons), and strictly leave "
            f"every {ground_hex} bare toned-ground area open and unpainted!\n\n"
        )
    elif target_stage_index == 3:
        stage_depth_rule = (
            "STAGE DEPTH RULE (Stage 3 — Regional Peel: Simplify ONLY Area 2 to Major-Value Block-In, Keep Area 1 "
            "Modeled):\n"
            "- Follow SURGICAL LAYER REMOVAL INSTRUCTION to ONLY subtract painterly surface brushwork, texture "
            "strokes, and half-tone modulations inside **Area 2**, and simplify ONLY the space left behind into "
            "clean, calm, broad/flat Stage 2 major value & base-colour block-in planes matching the clean smoothness "
            "of Area 3 while preserving Area 2's exact true average local hue and value from the input image.\n"
            "- Keep **Area 1 100% untouched and 100% PIXEL- AND COLOUR-IDENTICAL** (zero hue, value, or saturation "
            "drift) with all its rich painterly modeling and brushwork intact, and keep **Area 3** untouched and "
            "100% colour-identical in its clean block-in. Keep all structures pixel-locked with the exact same "
            f"subject layout, likeness, pose, and every bare {ground_hex} toned-ground area. NEVER make up stuff, "
            "add stuff, move boundaries, or change the structure in any way that means a wrong thing will be "
            "painted requiring fixing in later layers. NEVER add sharper texture, facial hair/stubble, wrinkles, "
            "or new details.\n\n"
        )
    elif target_stage_index == 4:
        stage_depth_rule = (
            "STAGE DEPTH RULE (Stage 4 — Regional Peel: Simplify ONLY Area 3 to Major-Value Block-In, Keep Areas "
            "1 & 2 Modeled):\n"
            "- Follow SURGICAL LAYER REMOVAL INSTRUCTION to ONLY subtract painterly surface brushwork, texture dabs, "
            "and half-tone modulations inside **Area 3**, and simplify ONLY the space left behind into clean, calm, "
            "broad/flat Stage 2 major value & base-colour block-in planes while preserving Area 3's exact true "
            "average local hue and value from the input image.\n"
            "- Keep **Area 1 and Area 2 100% untouched and 100% PIXEL- AND COLOUR-IDENTICAL** (zero hue, value, or "
            "saturation drift) with all their rich painterly modeling and brushwork intact. Leave all remaining oil "
            "forms pixel-locked underneath. NEVER make up stuff, add stuff, or change the structure, NEVER invent "
            "new details (such as stubble, extra wrinkles, or altered facial features), and NEVER amputate integral "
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
            "crisp defining micro-details, and—ONLY if explicitly named in SURGICAL LAYER REMOVAL INSTRUCTION for "
            "this painting—genuinely thin separate overlapping linear elements (such as twigs/branches, railings, "
            "lampposts, wires, window muntins, or rigging), simplifying ONLY the tiny spots/strokes left behind "
            "into the underlying modeled oil brushwork.\n"
            "- Keep all 3 spatial areas' painterly modeling, colours (100% PIXEL- AND COLOUR-IDENTICAL, zero hue, "
            "value, or saturation drift), subject likeness, pose, and structure completely intact and pixel-locked "
            "without making up, adding, re-rendering, or altering them.\n\n"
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
        "- ZERO HALLUCINATION: NEVER make up, invent, fabricate, sharpen, re-draw, or add ANY object, tree trunk, "
        "branch, animal, figure, boat, building, shadow, facial hair/stubble, extra wrinkles, altered "
        "eyes/eyebrows/nose/mouth, a different expression, a different person's likeness, sharper fabric folds, "
        "or extra background detail anywhere in the image.\n"
        "- NEVER CHANGE THE STRUCTURE ('NO WRONG PAINT TO FIX IN LATER LAYERS' RULE): NEVER move, shift, "
        "relocate, resize, re-pose, merge-into-a-new-location, or alter the structure or layout of ANY object, "
        "horizon, riverbank, wall, tree, figure, or boundary. An artist painting forward from earlier stages to "
        "later stages must NEVER draw or paint a wrong thing in an early stage that requires fixing or painting "
        "over in later layers. STRICT BINARY RULE for every element in the input image: EITHER keep it locked "
        "at its EXACT pixel coordinates and true silhouette (with simpler internal paint), OR (when instructed) "
        "subtract it completely and simplify its vacated space into the continuous surrounding background plane—"
        "NEVER replace removed elements with invented or relocated shapes!\n"
        "- NO UNNECESSARY COLOUR CHANGES (STRICT HUE, VALUE & TEMPERATURE LOCK): NEVER shift, re-tint, mute, "
        "darken, lighten, warm, cool, or globally colour-grade the image! Every untouched or already-blocked-in "
        "region outside the active edit zone (such as land, water, sky, walls, clothing, or skin) MUST remain "
        "100% PIXEL- AND COLOUR-IDENTICAL to the input image with zero hue, value, saturation, or white-balance "
        "drift. Inside the active region being simplified, smooth brushwork into the EXACT average local hue, "
        "value, and colour temperature already present in those pixels of the input image—NEVER invent shifted "
        "underpainting colours that would require repainting the colour in later layers!\n"
        "- PRESERVE IDENTITY, INTEGRAL ANATOMY & FRAMING: Keep the EXACT same subject, likeness, expression, "
        "pose, proportions, framing, camera perspective, outer canvas/easel framing (if photographed on an "
        "easel), and integral body parts (head, face, hands, limbs, main objects) in the EXACT same pixel "
        "positions. NEVER delete a hand, limb, or main subject mass to invent unseen features behind it—simplify "
        "existing forms into broader, quieter oil planes strictly inside their exact boundaries instead.\n"
        "- REALISTIC OIL PAINTING TEXTURE ONLY: Preserve the artist's palette hues, lighting, organic oil "
        "brushwork, and visible woven linen canvas texture (NEVER flat vector shapes, gouache cutouts, or "
        "cartoon poster-paint polygons).\n"
        "- Do NOT crop, zoom, pan, re-frame, add borders, or invent new objects.\n\n"
        f"{brief_peel_block}"
        f"{stage_depth_rule}"
        "SURGICAL LAYER REMOVAL INSTRUCTION:\n"
        f"{reverse_peel_prompt.strip()}"
    )

    def _build_body(include_image_config: bool) -> dict[str, Any]:
        gen_cfg: dict[str, Any] = {"responseModalities": ["TEXT", "IMAGE"]}
        if include_image_config:
            gen_cfg["imageConfig"] = {"aspectRatio": pad_meta.aspect_ratio}
        return {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": full_prompt},
                        {"inlineData": {"mimeType": "image/jpeg", "data": b64_img}},
                    ],
                }
            ],
            "generationConfig": gen_cfg,
        }

    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    candidates = _dedupe_models(
        image_model,
        ("gemini-3-pro-image", "gemini-3.1-flash-image", "gemini-2.5-flash-image"),
    )

    data, call_meta = _post_gemini_with_fallback(
        phase="peel",
        candidates=candidates,
        headers=headers,
        build_body=_build_body,
        stage_index=target_stage_index,
        transport=transport,
        cancel_event=cancel_event,
        on_progress=on_progress,
        deadline_s=95.0,
        max_retries=2,
        require_image=True,
    )
    timings["gemini"] = int(call_meta.get("elapsed_ms", 0))

    with timed_step("peel_decode_unpad", cv_metric=True, server_timing_key="cv", timings_out=timings):
        out_bytes = _extract_inline_image_bytes(data)
        edited_rgb = np.array(Image.open(io.BytesIO(out_bytes)).convert("RGB"), dtype=np.uint8)
        unpadded = unpad_to_original(edited_rgb, pad_meta)

    with timed_step("ecc_align", cv_metric=True, server_timing_key="cv", timings_out=timings):
        aligned, align_meta = align_stage_to_reference(unpadded, source_stage_rgb, allow_affine=False)

    if target_stage_index is not None and target_stage_index <= 4:
        with timed_step("ground_lock", cv_metric=True, server_timing_key="cv", timings_out=timings):
            aligned = preserve_persistent_ground_oklab(
                aligned,
                source_stage_rgb,
                ground_hex,
                finished_rgb=finished_rgb,
            )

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
