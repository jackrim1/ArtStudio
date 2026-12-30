"""
Automated quality & regression tests for the built-in ONNX CPU line-drawing engine.

Guards against the exact regressions observed during manual testing:
  - Single-phrase Grounding DINO drop (missing 'people', 'trees', 'windows' in multi-phrase prompts)
  - Blobby thick lines on small artworks (386x512) at high Edge sensitivity (95)
  - Hard rectangular box chop leaving upper/middle thirds blank
  - Non-monotonic slider responses or broken LRU caching
"""

from __future__ import annotations

import io
import time
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from backend.line_drawing_engine import LineDrawingEngine, _nms_boxes

REPO_ROOT = Path(__file__).resolve().parents[1]
MODELS_DIR = REPO_ROOT / "data" / "models"
WINTER_ART = REPO_ROOT / "assets" / "styles" / "london-winter-sun.jpg"
BRICK_ART = REPO_ROOT / "assets" / "styles" / "london-overcast-brick.jpg"

HAS_MODELS = (MODELS_DIR / "teed" / "teed.onnx").is_file() and (
    MODELS_DIR / "gdino" / "onnx" / "model_fp16.onnx"
).is_file()


def _decode_ink_mask(png_bytes: bytes) -> np.ndarray:
    """Return boolean (H, W) array where True marks dark ink pixels (< 128)."""
    img = Image.open(io.BytesIO(png_bytes)).convert("L")
    return np.asarray(img, dtype=np.uint8) < 128


def _ink_pct(ink: np.ndarray) -> float:
    return float(ink.mean() * 100.0)


# ----- Pure unit tests (always run, no ONNX models required) -----


def test_normalize_prompt_handles_blank_dots_and_case():
    assert LineDrawingEngine._normalize_prompt("") == ""
    assert LineDrawingEngine._normalize_prompt("   .  . ") == ""
    assert (
        LineDrawingEngine._normalize_prompt("  Path . PEOPLE .  trees . windows ")
        == "path . people . trees . windows ."
    )
    assert LineDrawingEngine._normalize_prompt("building.") == "building ."


def test_nms_boxes_suppresses_duplicates_and_keeps_distinct_regions():
    boxes = np.array(
        [
            [10, 10, 100, 100],
            [12, 12, 98, 99],  # near-duplicate of box 0
            [200, 200, 300, 300],  # distinct object
        ],
        dtype=np.float32,
    )
    scores = np.array([0.90, 0.85, 0.70], dtype=np.float32)
    kept_boxes, kept_scores = _nms_boxes(boxes, scores, iou_threshold=0.65)
    assert len(kept_boxes) == 2
    assert kept_scores.tolist() == pytest.approx([0.90, 0.70])


# ----- Real ONNX engine integration & visual-quality regression tests -----


@pytest.fixture(scope="module")
def engine() -> LineDrawingEngine:
    if not HAS_MODELS:
        pytest.skip("ONNX line-drawing weights not present in data/models")
    return LineDrawingEngine(models_dir=MODELS_DIR)


@pytest.fixture(scope="module")
def winter_bytes() -> bytes:
    return WINTER_ART.read_bytes()


@pytest.fixture(scope="module")
def brick_bytes() -> bytes:
    return BRICK_ART.read_bytes()


def test_whole_image_upscales_small_artwork_with_crisp_lines(engine, winter_bytes):
    png, meta = engine.generate(
        winter_bytes,
        edge_threshold=80,
        feature_focus=40,
        subject_prompt="",
        thin_lines=False,
    )
    assert meta["used_mask"] is False
    assert meta["box_count"] == 0
    assert meta["cache_hit"] is False

    ink = _decode_ink_mask(png)
    h, w = ink.shape
    # Small 386x512 painting is upscaled to >=768 longest edge for fine, crisp lines
    assert max(h, w) >= 768
    pct = _ink_pct(ink)
    assert 3.0 <= pct <= 22.0, f"Unexpected ink ratio for whole-scene default: {pct:.2f}%"

    # Ink should be present across top, middle, and bottom thirds of the painting
    t = h // 3
    assert _ink_pct(ink[:t, :]) >= 2.0
    assert _ink_pct(ink[t : 2 * t, :]) >= 3.0
    assert _ink_pct(ink[2 * t :, :]) >= 2.0


def test_sliders_are_monotonic_non_blobby_and_hit_cache(engine, winter_bytes):
    t0 = time.perf_counter()
    png_high, meta_high = engine.generate(
        winter_bytes, edge_threshold=95, feature_focus=12, subject_prompt="", thin_lines=False
    )
    dt = time.perf_counter() - t0
    assert meta_high["cache_hit"] is True
    assert dt < 0.8, f"Cached slider tweak should be fast, took {dt:.2f}s"

    png_mid, _ = engine.generate(
        winter_bytes, edge_threshold=80, feature_focus=40, subject_prompt="", thin_lines=False
    )
    png_low, _ = engine.generate(
        winter_bytes, edge_threshold=30, feature_focus=40, subject_prompt="", thin_lines=False
    )
    png_big_shapes, _ = engine.generate(
        winter_bytes, edge_threshold=80, feature_focus=85, subject_prompt="", thin_lines=False
    )

    ink_high = _ink_pct(_decode_ink_mask(png_high))
    ink_mid = _ink_pct(_decode_ink_mask(png_mid))
    ink_low = _ink_pct(_decode_ink_mask(png_low))
    ink_big = _ink_pct(_decode_ink_mask(png_big_shapes))

    assert ink_high >= ink_mid >= ink_low > 0.5
    # Even at Edge 95 / Focus 12, lines stay crisp rather than thick black clumps
    assert ink_high <= 24.0, f"Edge 95 / Focus 12 looks too blobby ({ink_high:.2f}% ink)"
    # Higher shape focus drops small isolated details
    assert ink_big <= ink_mid


def test_thin_lines_reduces_stroke_weight(engine, winter_bytes):
    png_norm, _ = engine.generate(
        winter_bytes, edge_threshold=80, feature_focus=40, subject_prompt="", thin_lines=False
    )
    t0 = time.perf_counter()
    png_thin, meta_thin = engine.generate(
        winter_bytes, edge_threshold=80, feature_focus=40, subject_prompt="", thin_lines=True
    )
    dt = time.perf_counter() - t0
    assert meta_thin["cache_hit"] is True
    assert dt < 1.0

    ink_norm = _ink_pct(_decode_ink_mask(png_norm))
    ink_thin = _ink_pct(_decode_ink_mask(png_thin))
    assert 1.5 <= ink_thin < ink_norm


def test_multi_phrase_prompt_covers_full_scene_subjects_regression(engine, winter_bytes):
    """Regression test for screenshot bug: 'path . people . trees . windows' on London Winter Sun."""
    png, meta = engine.generate(
        winter_bytes,
        edge_threshold=95,
        feature_focus=12,
        subject_prompt="path . people . trees . windows",
        thin_lines=False,
    )
    # Multi-phrase Grounding DINO must detect many boxes across windows, trees, and people
    assert meta["box_count"] >= 6, f"Expected multi-phrase detections, got {meta['box_count']}"
    assert meta["cache_hit"] is False

    ink = _decode_ink_mask(png)
    h = ink.shape[0]
    t = h // 3
    # Previously upper and middle thirds were 0.0% because only 1 bottom 'path' box was detected
    assert _ink_pct(ink[:t, :]) >= 2.0, "Upper third (trees) is missing!"
    assert _ink_pct(ink[t : 2 * t, :]) >= 3.0, "Middle third (windows/trees) is missing!"
    assert _ink_pct(ink[2 * t :, :]) >= 2.0, "Lower third (people/path) is missing!"
    assert _ink_pct(ink) <= 24.0

    # Tweaking sliders with the same prompt must hit the mask cache immediately
    t0 = time.perf_counter()
    _, meta2 = engine.generate(
        winter_bytes,
        edge_threshold=70,
        feature_focus=35,
        subject_prompt="path . people . trees . windows",
        thin_lines=False,
    )
    assert meta2["cache_hit"] is True
    assert time.perf_counter() - t0 < 0.8


def test_localized_multi_phrase_isolates_requested_subjects(engine, winter_bytes, brick_bytes):
    """Localized prompts must isolate ONLY the named subjects across multiple regions."""
    png_pw, meta_pw = engine.generate(
        winter_bytes,
        edge_threshold=85,
        feature_focus=20,
        subject_prompt="people . windows",
        thin_lines=False,
    )
    assert meta_pw["box_count"] >= 4
    assert meta_pw["used_mask"] is True

    ink_pw = _decode_ink_mask(png_pw)
    h = ink_pw.shape[0]
    t = h // 3
    # Upper sky/canopy excluded, middle windows + lower walking person included
    assert _ink_pct(ink_pw[:t, :]) < 0.8
    assert _ink_pct(ink_pw[t : 2 * t, :]) >= 0.4
    assert _ink_pct(ink_pw[2 * t :, :]) >= 0.4

    # On London Overcast Brick, 'path . people . trees . windows' spans left windows + right trees
    png_brick, meta_brick = engine.generate(
        brick_bytes,
        edge_threshold=95,
        feature_focus=12,
        subject_prompt="path . people . trees . windows",
        thin_lines=False,
    )
    assert meta_brick["box_count"] >= 5
    assert meta_brick["used_mask"] is True

    ink_brick = _decode_ink_mask(png_brick)
    _, bw = ink_brick.shape
    assert _ink_pct(ink_brick[:, : bw // 3]) >= 1.5, "Left windows missing on brick artwork"
    assert _ink_pct(ink_brick[:, bw // 2 :]) >= 4.0, "Right trees missing on brick artwork"
    assert _ink_pct(ink_brick) <= 20.0


def test_segment_boxes_returns_full_scene_on_high_union_and_never_collapses_large_boxes():
    """Large multi-colour boxes or >76% combined union must not let GrabCut carve holes."""
    rng = np.random.default_rng(7)
    rgb = rng.integers(0, 255, size=(300, 400, 3), dtype=np.uint8)

    # Combined union > 76% -> full scene (None mask) even when no single box exceeds 78%
    two_halves = np.array([[0, 0, 220, 300], [180, 0, 400, 300]], dtype=np.float32)
    assert LineDrawingEngine.segment_boxes_grabcut(rgb, two_halves) is None

    # A single 55% box covering the right half must retain almost all pixels inside the box
    right_box = np.array([[180, 0, 400, 300]], dtype=np.float32)
    mask = LineDrawingEngine.segment_boxes_grabcut(rgb, right_box)
    assert mask is not None
    # Left strip stays excluded, interior of right box is preserved (no GrabCut collapse)
    assert float((mask[:, :120] > 128).mean()) < 0.05
    assert float((mask[20:280, 210:380] > 128).mean()) > 0.90
