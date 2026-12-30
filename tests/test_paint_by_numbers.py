"""
Automated quality, API, and visual-comparison tests for the Paint-by-Numbers engine.

Shared identically across experimental PBN branches so both approaches are verified against
the exact same painterly main-form, colour/value fidelity, and API contract criteria.

Set `PBN_VISUAL_OUT=/path/to/dir` to also emit visual 4-panel contact sheets during test runs.
"""

from __future__ import annotations

import base64
import io
import os
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from backend.line_drawing_engine import get_line_drawing_engine
from backend.pbn_common import (
    _load_font,
    adjudicate_distinct_palette,
    oklab_to_srgb,
    render_numbered_sheet_png,
    render_painted_preview_png,
    srgb_to_oklab,
)
from backend.pbn_engine import ENGINE_NAME, generate_paint_by_numbers

REPO_ROOT = Path(__file__).resolve().parents[1]
MODELS_DIR = REPO_ROOT / "data" / "models"
WINTER_ART = REPO_ROOT / "assets" / "styles" / "london-winter-sun.jpg"
BRICK_ART = REPO_ROOT / "assets" / "styles" / "london-overcast-brick.jpg"
CHURCH_ART = REPO_ROOT / "assets" / "samples" / "church-winter-sun.jpg"

HAS_MODELS = (MODELS_DIR / "teed" / "teed.onnx").is_file() and (
    MODELS_DIR / "gdino" / "onnx" / "model_fp16.onnx"
).is_file()


# ----- Pure unit tests -----


def test_oklab_roundtrip_accuracy():
    sample = np.array(
        [[255, 255, 255], [0, 0, 0], [212, 149, 116], [116, 146, 181], [206, 95, 68], [92, 118, 84]],
        dtype=np.uint8,
    )
    lab = srgb_to_oklab(sample)
    back = oklab_to_srgb(lab)
    assert np.max(np.abs(sample.astype(int) - back.astype(int))) <= 1


def test_adjudicate_distinct_palette_merges_duplicates_and_keeps_accents():
    # Two huge near-identical sky blues + one moderate terracotta + one dark shadow
    pts = srgb_to_oklab(
        np.array(
            [
                [120, 165, 215],
                [124, 169, 219],  # near-duplicate sky blue
                [205, 102, 72],   # distinct terracotta accent
                [38, 42, 48],     # distinct dark shadow
            ],
            dtype=np.uint8,
        )
    )
    areas = np.array([5000.0, 4800.0, 800.0, 1200.0], dtype=np.float64)
    centers, assign = adjudicate_distinct_palette(pts, areas, num_colors=3)
    assert len(centers) == 3
    # The two near-identical sky blues should merge into the same swatch
    assert assign[0] == assign[1]
    assert len({int(assign[0]), int(assign[2]), int(assign[3])}) == 3


# ----- Real PBN engine quality & visual inspection tests -----


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
@pytest.mark.parametrize(
    ("tag", "img_path", "min_val_corr"),
    [
        ("winter", WINTER_ART, 0.58),
        ("brick", BRICK_ART, 0.62),
        ("church", CHURCH_ART, 0.85),
    ],
)
def test_pbn_main_forms_fidelity_and_simplicity(tag: str, img_path: Path, min_val_corr: float):
    raw = img_path.read_bytes()
    ld_eng = get_line_drawing_engine(MODELS_DIR)
    ld_png, _ = ld_eng.generate(raw, edge_threshold=85, feature_focus=30, subject_prompt="")

    res = generate_paint_by_numbers(
        raw,
        models_dir=MODELS_DIR,
        line_drawing_bytes=ld_png,
        num_colors=10,
        simplicity=55,
        subject_prompt="",
    )
    m = res.metrics

    # Guiding principle: 80-90% of main forms/colours/values, NOT tiny leaf confetti
    assert 6 <= len(res.palette) <= 10
    assert 15 <= len(res.regions) <= 140, f"{tag}: unexpected region count {len(res.regions)}"
    assert m["labeled_count"] >= min(12, len(res.regions))
    assert m["mean_oklab_de"] <= 0.115, f"{tag}: colour/value drift too high (dE={m['mean_oklab_de']})"
    assert m["value_corr"] >= min_val_corr, f"{tag}: value correlation too low ({m['value_corr']})"
    assert m["chroma_retention"] >= 0.65, f"{tag}: palette washed out ({m['chroma_retention']})"
    # Balance tests: keep the vibrant 10% alive WITHOUT fake cartoon oversaturation!
    assert m["p95_chroma_retention"] >= 0.80, (
        f"{tag}: top-10% vibrancy lost (p95_chroma_retention={m['p95_chroma_retention']})"
    )
    assert m["max_chroma_ratio"] <= 1.15, (
        f"{tag}: palette artificially oversaturated (max_chroma_ratio={m['max_chroma_ratio']})"
    )
    assert m["vibrant_de"] <= 0.105, (
        f"{tag}: vibrant focal areas drifted too far from original (vibrant_de={m['vibrant_de']})"
    )
    assert m["vibrant_hue_recall"] >= 0.65, (
        f"{tag}: vibrant colour families dropped (recall={m['vibrant_hue_recall']})"
    )
    assert res.elapsed_ms < 5000, f"{tag}: too slow ({res.elapsed_ms}ms)"

    # Palette must be cleanly sorted Lightest -> Darkest
    lightnesses = [sw["oklch"]["L"] for sw in res.palette]
    assert lightnesses == sorted(lightnesses, reverse=True)

    # Optional visual contact sheet export for human/agent inspection
    vis_dir = os.environ.get("PBN_VISUAL_OUT")
    if vis_dir:
        out = Path(vis_dir)
        out.mkdir(parents=True, exist_ok=True)
        painted = render_painted_preview_png(res.color_idx_map, res.palette_rgb)
        sheet = render_numbered_sheet_png(res.color_idx_map, res.regions, show_borders=True)
        (out / f"{ENGINE_NAME}_{tag}_painted.png").write_bytes(painted)
        (out / f"{ENGINE_NAME}_{tag}_sheet.png").write_bytes(sheet)


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_winter_preserves_vibrant_pink_vs_cold_blue_contrast():
    """User regression: London Winter Sun must keep luminous sunlit pink contrasting cold blue."""
    raw = WINTER_ART.read_bytes()
    ld_eng = get_line_drawing_engine(MODELS_DIR)
    ld_png, _ = ld_eng.generate(raw, edge_threshold=85, feature_focus=30, subject_prompt="")
    res = generate_paint_by_numbers(
        raw, models_dir=MODELS_DIR, line_drawing_bytes=ld_png, num_colors=10, simplicity=55
    )

    pink_swatches = [
        sw for sw in res.palette
        if sw["oklch"]["L"] >= 0.72 and sw["oklch"]["C"] >= 0.072 and 15.0 <= sw["oklch"]["H"] <= 68.0
    ]
    blue_swatches = [
        sw for sw in res.palette
        if sw["oklch"]["C"] >= 0.068 and 220.0 <= sw["oklch"]["H"] <= 275.0
    ]
    assert pink_swatches, f"Lost vibrant sunlit pink in winter palette: {res.palette}"
    assert blue_swatches, f"Lost cold vibrant blue in winter palette: {res.palette}"

    # Verify strong warm-vs-cool contrast between the two focal colours
    p_lab = srgb_to_oklab(np.array(pink_swatches[0]["rgb"], dtype=np.uint8))
    b_lab = srgb_to_oklab(np.array(blue_swatches[0]["rgb"], dtype=np.uint8))
    contrast_de = float(np.linalg.norm(p_lab - b_lab))
    assert contrast_de >= 0.16, f"Pink vs cold blue contrast too weak (dE={contrast_de:.3f})"


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_brick_preserves_centre_pink_building_and_deep_terracotta():
    """User regression: London Overcast Brick must keep the centre pink terrace & deep terracotta reds."""
    raw = BRICK_ART.read_bytes()
    ld_eng = get_line_drawing_engine(MODELS_DIR)
    ld_png, _ = ld_eng.generate(raw, edge_threshold=85, feature_focus=30, subject_prompt="")
    res = generate_paint_by_numbers(
        raw, models_dir=MODELS_DIR, line_drawing_bytes=ld_png, num_colors=10, simplicity=55
    )

    # Luminous blush/pink centre building (L >= 0.72, warm rose/pink hue, distinct from dull beige)
    pink_swatches = [
        sw for sw in res.palette
        if sw["oklch"]["L"] >= 0.72
        and sw["oklch"]["C"] >= 0.055
        and (sw["oklch"]["H"] <= 52.0 or sw["oklch"]["H"] >= 340.0)
        and sw["area_pct"] >= 1.0
    ]
    # Rich deep terracotta reds (C >= 0.095, red-orange hue 15..52, mid/dark L 0.45..0.68)
    terracotta_swatches = [
        sw for sw in res.palette
        if 0.45 <= sw["oklch"]["L"] <= 0.69
        and sw["oklch"]["C"] >= 0.095
        and 15.0 <= sw["oklch"]["H"] <= 52.0
        and sw["area_pct"] >= 1.5
    ]
    assert pink_swatches, f"Lost light pink centre building in brick palette: {res.palette}"
    assert terracotta_swatches, f"Lost deep terracotta reds in brick palette: {res.palette}"


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_simplicity_and_color_count_controls():
    raw = WINTER_ART.read_bytes()
    res_detail = generate_paint_by_numbers(
        raw, models_dir=MODELS_DIR, num_colors=12, simplicity=20
    )
    res_simple = generate_paint_by_numbers(
        raw, models_dir=MODELS_DIR, num_colors=6, simplicity=85
    )
    assert len(res_simple.palette) <= 6
    assert len(res_detail.palette) >= 10
    assert len(res_simple.regions) < len(res_detail.regions)


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_respects_localized_subject_mask():
    raw = WINTER_ART.read_bytes()
    ld_eng = get_line_drawing_engine(MODELS_DIR)
    ld_png, _ = ld_eng.generate(
        raw, edge_threshold=85, feature_focus=20, subject_prompt="people . windows"
    )
    res = generate_paint_by_numbers(
        raw,
        models_dir=MODELS_DIR,
        line_drawing_bytes=ld_png,
        num_colors=8,
        simplicity=40,
        subject_prompt="people . windows",
    )
    # Exterior unmasked background must remain unnumbered (0)
    unmasked_pct = float((res.color_idx_map == 0).mean() * 100.0)
    assert unmasked_pct >= 50.0, f"Expected localized mask to leave background white, got {unmasked_pct:.1f}%"
    assert len(res.regions) >= 4


# ----- API endpoint contract test -----


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_api_endpoint_contract(test_env):
    client = test_env["client"]
    settings = test_env["settings"]
    settings.line_drawing_models_dir = str(MODELS_DIR)

    # Reject non-image bytes cleanly
    bad = client.post(
        "/api/paint-by-numbers/generate",
        files={"file": ("bad.png", b"not-an-image", "image/png")},
    )
    assert bad.status_code == 400

    raw = CHURCH_ART.read_bytes()
    res = client.post(
        "/api/paint-by-numbers/generate?num_colors=8&simplicity=60",
        files={"file": ("church.jpg", raw, "image/jpeg")},
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["engine"] == ENGINE_NAME
    assert payload["width"] >= 768 or payload["height"] >= 768
    assert 4 <= len(payload["palette"]) <= 8
    assert payload["region_count"] == len(payload["regions"])
    assert payload["region_count"] >= 10

    # Verify all 3 returned PNGs decode cleanly to exact dimensions
    for key in ("label_map_png_b64", "painted_preview_png_b64", "numbered_sheet_png_b64"):
        img = Image.open(io.BytesIO(base64.b64decode(payload[key])))
        assert img.size == (payload["width"], payload["height"])
