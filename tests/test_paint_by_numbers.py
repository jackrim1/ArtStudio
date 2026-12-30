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
from backend.pbn_engine import ENGINE_NAME, _select_gamut_wheel_palette, generate_paint_by_numbers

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


def test_three_ring_wheel_keeps_cool_and_warm_restrained_colours_separate():
    """
    Pure unit test: two large restrained masses of the SAME mid-value (cool slate-blue wall vs
    warm umber canopy) must stay separate mixes rather than cancelling into dead neutral grey,
    while still keeping the vibrant focal accent and deep dark value floor.
    """
    h, w = 100, 100
    img = np.zeros((h, w, 3), dtype=np.uint8)
    img[:45, :50] = [115, 126, 152]   # cool restrained slate-blue wall (mid value)
    img[:45, 50:] = [145, 125, 106]   # warm restrained umber canopy (same mid value!)
    img[45:80, :65] = [176, 186, 194] # pale cool sky/path
    img[45:80, 65:] = [242, 178, 146] # vibrant sunlit salmon pink (~12%)
    img[80:, :] = [42, 38, 35]        # deep dark shadow floor

    lab = srgb_to_oklab(img)
    valid = np.ones((h, w), dtype=bool)
    centers = _select_gamut_wheel_palette(lab, valid, num_colors=5)
    assert len(centers) == 5

    # Every one of the 5 distinct paint mixes must be matched closely (cool blue != warm brown!)
    targets = srgb_to_oklab(
        np.array(
            [[115, 126, 152], [145, 125, 106], [176, 186, 194], [242, 178, 146], [42, 38, 35]],
            dtype=np.uint8,
        )
    )
    for idx, t in enumerate(targets):
        d = float(np.min(np.linalg.norm(centers - t[None, :], axis=1)))
        assert d <= 0.035, f"Target mix #{idx} lost or muddied in palette (min dE={d:.4f})"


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
    # Non-vibrant / restrained coloured-grey balance tests: subtle cool blues, skies, and
    # warm taupe shadows must keep their temperature & chroma rather than washing out to dead grey!
    assert m["restrained_de"] <= 0.115, (
        f"{tag}: restrained colour regions drifted too far (restrained_de={m['restrained_de']})"
    )
    assert m["restrained_chroma_retention"] >= 0.68, (
        f"{tag}: restrained colours washed out to grey (retained={m['restrained_chroma_retention']})"
    )
    assert m["restrained_hue_accuracy"] >= 0.58, (
        f"{tag}: restrained colours lost hue/temperature (acc={m['restrained_hue_accuracy']})"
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
def test_pbn_winter_preserves_restrained_blue_building_not_grey():
    """
    User regression: non-vibrant / restrained colours matter too — the shadowed left building on
    London Winter Sun is a cool slate/periwinkle blue (not warm/dead grey), and must stay distinct
    from BOTH the warm umber tree canopy (same mid value, opposite temperature) AND the brighter blue sky.
    """
    raw = WINTER_ART.read_bytes()
    ld_eng = get_line_drawing_engine(MODELS_DIR)
    rgb, _, _ = ld_eng.get_cached_context(raw, subject_prompt="")
    ld_png, _ = ld_eng.generate(raw, edge_threshold=85, feature_focus=30, subject_prompt="")
    res = generate_paint_by_numbers(
        raw, models_dir=MODELS_DIR, line_drawing_bytes=ld_png, num_colors=10, simplicity=55
    )

    h, w = rgb.shape[:2]
    orig_lab = srgb_to_oklab(rgb)
    pal_lab = np.vstack([np.zeros((1, 3), dtype=np.float32), srgb_to_oklab(res.palette_rgb)])
    rec_lab = pal_lab[res.color_idx_map]

    # Left shadowed building crop (x: 8..38%, y: 38..66%), filtered to its actual cool wall pixels
    sub_o = orig_lab[int(h * 0.38) : int(h * 0.66), int(w * 0.08) : int(w * 0.38)]
    sub_r = rec_lab[int(h * 0.38) : int(h * 0.66), int(w * 0.08) : int(w * 0.38)]
    oL = sub_o[..., 0]
    oC = np.hypot(sub_o[..., 1], sub_o[..., 2])
    oH = (np.degrees(np.arctan2(sub_o[..., 2], sub_o[..., 1])) + 360.0) % 360.0
    wall = (oH >= 220.0) & (oH <= 300.0) & (oC >= 0.025) & (oC <= 0.10) & (oL >= 0.42) & (oL <= 0.72)
    assert int(wall.sum()) > 1000

    wr = sub_r[wall]
    rC = np.hypot(wr[:, 1], wr[:, 2])
    rH = (np.degrees(np.arctan2(wr[:, 2], wr[:, 1])) + 360.0) % 360.0
    med_c = float(np.median(rC))
    med_h = float(np.median(rH))
    mean_b = float(wr[:, 2].mean())

    # Must genuinely read as cool slate/periwinkle blue (not collapsed into dead/warm grey!)
    assert 0.028 <= med_c <= 0.075, f"Left building chroma drifted (expected restrained blue, got C={med_c:.3f})"
    assert 225.0 <= med_h <= 295.0, f"Left building hue drifted away from blue (got H={med_h:.1f})"
    assert mean_b <= -0.020, f"Left building lost cool blue temperature (mean b={mean_b:+.3f})"

    # Palette must separately represent cool restrained mid-blue AND warm restrained mid-taupe
    cool_mid = [
        sw for sw in res.palette
        if 0.48 <= sw["oklch"]["L"] <= 0.68 and 0.028 <= sw["oklch"]["C"] <= 0.068 and 230.0 <= sw["oklch"]["H"] <= 290.0
    ]
    warm_mid = [
        sw for sw in res.palette
        if 0.48 <= sw["oklch"]["L"] <= 0.68 and 0.025 <= sw["oklch"]["C"] <= 0.070 and 35.0 <= sw["oklch"]["H"] <= 85.0
    ]
    assert cool_mid, f"Missing restrained cool slate-blue mix in winter palette: {res.palette}"
    assert warm_mid, f"Missing restrained warm taupe mix in winter palette: {res.palette}"


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_restrained_colours_separate_cool_and_warm_on_brick():
    """Overcast Brick must preserve restrained cool-vs-warm architectural greys alongside vivid accents."""
    raw = BRICK_ART.read_bytes()
    ld_eng = get_line_drawing_engine(MODELS_DIR)
    ld_png, _ = ld_eng.generate(raw, edge_threshold=85, feature_focus=30, subject_prompt="")
    res = generate_paint_by_numbers(
        raw, models_dir=MODELS_DIR, line_drawing_bytes=ld_png, num_colors=10, simplicity=55
    )
    m = res.metrics
    assert m["restrained_hue_accuracy"] >= 0.62, f"Brick restrained hue accuracy too low: {m}"
    assert 0.72 <= m["restrained_chroma_retention"] <= 1.35, f"Brick restrained chroma drift: {m}"
    # Must contain both restrained warm taupe/stone AND cool teal/slate-blue mixes
    cool_restrained = [
        sw for sw in res.palette
        if 0.25 <= sw["oklch"]["L"] <= 0.70 and sw["oklch"]["C"] >= 0.022 and 160.0 <= sw["oklch"]["H"] <= 280.0
    ]
    warm_restrained = [
        sw for sw in res.palette
        if 0.50 <= sw["oklch"]["L"] <= 0.88 and 0.024 <= sw["oklch"]["C"] <= 0.070 and 35.0 <= sw["oklch"]["H"] <= 85.0
    ]
    assert cool_restrained, f"Brick missing cool restrained mixes: {res.palette}"
    assert warm_restrained, f"Brick missing warm restrained mixes: {res.palette}"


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
def test_pbn_high_detail_preserves_all_small_windows_on_facade():
    """
    User regression: at highest detail settings (simplicity=0), all small architectural windows
    (including top-row pale/pink/dark windows) on a brick facade must be preserved cleanly
    without unassigned background holes.
    """
    # Build a synthetic London terrace scene (800x600): sky, foliage, brick facade + 3x3 small windows
    h, w = 600, 800
    img = np.zeros((h, w, 3), dtype=np.uint8)
    img[:140, :] = [156, 166, 198]          # cool pale blue-lavender sky
    img[140:440, :180] = [184, 78, 52]      # left red brick house
    img[140:440, 180:460] = [148, 102, 74]  # centre warm brown brick house
    img[140:440, 460:] = [142, 126, 108]    # right tree canopy
    img[440:, :340] = [56, 98, 86]          # dark teal bushes
    img[440:, 340:] = [194, 188, 174]       # pale stone path

    # Draw a 3x3 grid of small bi-tone windows (18x24 px each) on the centre brown brick building
    win_centers = []
    rows_y = [175, 250, 335]
    cols_x = [215, 305, 395]
    for ri, wy in enumerate(rows_y):
        for ci, wx in enumerate(cols_x):
            if ri == 0:
                # Top row small windows: pale cream, warm pink-lit, and cool pale-blue+dark
                if ci == 0:
                    img[wy : wy + 18, wx : wx + 18] = [215, 214, 206]
                elif ci == 1:
                    img[wy : wy + 18, wx : wx + 18] = [238, 168, 146]
                else:
                    img[wy : wy + 10, wx : wx + 18] = [186, 198, 212]
                    img[wy + 10 : wy + 18, wx : wx + 18] = [44, 48, 52]
                win_centers.append((wx + 9, wy + 9))
            elif ri == 1:
                # Middle row bi-tone windows (pale upper sash + dark lower sash)
                img[wy : wy + 14, wx : wx + 22] = [220, 224, 224] if ci != 1 else [238, 172, 148]
                img[wy + 14 : wy + 28, wx : wx + 22] = [46, 52, 56]
                win_centers.append((wx + 11, wy + 14))
            else:
                # Bottom row tall dark windows
                img[wy : wy + 34, wx : wx + 22] = [42, 48, 52]
                win_centers.append((wx + 11, wy + 17))

    buf = io.BytesIO()
    Image.fromarray(img, mode="RGB").save(buf, format="PNG")
    raw = buf.getvalue()

    res_hi = generate_paint_by_numbers(raw, models_dir=MODELS_DIR, num_colors=12, simplicity=0)
    res_mid = generate_paint_by_numbers(raw, models_dir=MODELS_DIR, num_colors=12, simplicity=65)

    # Zero unassigned background pixels allowed on full-scene image
    assert int((res_hi.color_idx_map == 0).sum()) == 0, "Unassigned 0-label hole leaked into result"

    # Determine dominant brick wall swatch on the centre building
    sh, sw = res_hi.height, res_hi.width
    sx, sy = sw / w, sh / h
    wall_crop = res_hi.color_idx_map[int(150 * sy) : int(430 * sy), int(185 * sx) : int(455 * sx)]
    vals, cnts = np.unique(wall_crop, return_counts=True)
    brick_swatch = int(vals[int(np.argmax(cnts))])

    # Every single one of the 9 windows must stand out distinctly from the brick wall swatch!
    detected = 0
    for cx, cy in win_centers:
        px, py = int(round(cx * sx)), int(round(cy * sy))
        patch = res_hi.color_idx_map[max(0, py - 5) : py + 6, max(0, px - 5) : px + 6]
        if bool((patch != brick_swatch).any()):
            detected += 1

    assert detected == 9, f"Expected all 9/9 windows visible at simplicity=0, only found {detected}/9"
    assert res_hi.metrics["value_corr"] >= res_mid.metrics["value_corr"]
    assert res_hi.metrics["mean_oklab_de"] <= res_mid.metrics["mean_oklab_de"]


@pytest.mark.skipif(not HAS_MODELS, reason="ONNX models not present in data/models")
def test_pbn_high_detail_improves_fidelity_on_real_artwork():
    """Highest detail (simplicity=0) on London Winter Sun must meaningfully sharpen forms & value fidelity."""
    raw = WINTER_ART.read_bytes()
    res_hi = generate_paint_by_numbers(raw, models_dir=MODELS_DIR, num_colors=16, simplicity=0)
    res_std = generate_paint_by_numbers(raw, models_dir=MODELS_DIR, num_colors=10, simplicity=55)

    assert int((res_hi.color_idx_map == 0).sum()) == 0
    assert res_hi.metrics["value_corr"] >= res_std.metrics["value_corr"] + 0.05
    assert res_hi.metrics["mean_oklab_de"] < res_std.metrics["mean_oklab_de"]
    assert len(res_hi.regions) > len(res_std.regions) * 2
    assert res_hi.elapsed_ms < 5000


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

    # Verify upper limit of 30 distinct colours is accepted (and 31 rejected)
    res30 = client.post(
        "/api/paint-by-numbers/generate?num_colors=30&simplicity=20",
        files={"file": ("church.jpg", raw, "image/jpeg")},
    )
    assert res30.status_code == 200, res30.text
    p30 = res30.json()
    assert 22 <= len(p30["palette"]) <= 30, f"Expected rich 22..30 palette, got {len(p30['palette'])}"

    res31 = client.post(
        "/api/paint-by-numbers/generate?num_colors=31&simplicity=20",
        files={"file": ("church.jpg", raw, "image/jpeg")},
    )
    assert res31.status_code == 422
