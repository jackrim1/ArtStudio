"""Unit & API route tests for Step 3: Layered Painting Simulator."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

import cv2
import httpx
import numpy as np
from PIL import Image

from backend.auth import get_current_user
from backend.layer_simulator_engine import (
    align_stage_to_reference,
    analyze_painting_layers_vlm,
    build_stage1_underdrawing_and_lines,
    normalize_plan_payload,
    pad_to_native_aspect,
    peel_painting_stage_vlm,
    preserve_persistent_ground_oklab,
    render_toned_linen_ground,
    unpad_to_original,
)
from backend.schemas import LayerPlanAnalyzeRequest
from tests.conftest import make_user

REPO_ROOT = Path(__file__).resolve().parent.parent


def _make_synthetic_painting(w: int = 320, h: int = 230) -> np.ndarray:
    """Create a structured synthetic painting with crisp edges for ECC alignment tests."""
    img = np.full((h, w, 3), (140, 156, 182), dtype=np.uint8)
    # Buildings + windows + horizon
    cv2.rectangle(img, (0, int(h * 0.72)), (w, h), (118, 110, 134), -1)
    cv2.rectangle(img, (20, 40), (130, int(h * 0.74)), (222, 168, 152), -1)
    cv2.rectangle(img, (165, 65), (275, int(h * 0.74)), (198, 72, 48), -1)
    for wy in (70, 115):
        for wx in (40, 82):
            cv2.rectangle(img, (wx, wy), (wx + 24, wy + 28), (45, 42, 48), -1)
        for wx in (185, 228):
            cv2.rectangle(img, (wx, wy + 15), (wx + 24, wy + 24 + 15), (240, 232, 200), -1)
    # Vertical trunk / lamppost
    cv2.line(img, (148, 25), (148, int(h * 0.85)), (35, 30, 34), 4)
    return img


def _rgb_to_jpeg_bytes(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_aspect_pad_and_unpad_roundtrip():
    for w, h in [(734, 528), (500, 900), (600, 600), (1200, 630)]:
        src = np.random.default_rng(7).integers(0, 255, size=(h, w, 3), dtype=np.uint8)
        padded, meta = pad_to_native_aspect(src)
        assert padded.shape[1] >= w and padded.shape[0] >= h
        assert meta.orig_w == w and meta.orig_h == h

        # Simulate Gemini outputting scaled dimensions at the same padded aspect ratio
        scaled = cv2.resize(padded, (meta.pad_w * 2, meta.pad_h * 2), interpolation=cv2.INTER_CUBIC)
        restored = unpad_to_original(scaled, meta)
        assert restored.shape == (h, w, 3)


def test_align_stage_recovers_translation_and_rejects_wild_warp():
    ref = _make_synthetic_painting(360, 260)
    # Shift by +3.4 px right, -2.2 px down
    M = np.float32([[1, 0, 3.4], [0, 1, -2.2]])
    shifted = cv2.warpAffine(ref, M, (360, 260), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101)

    aligned, meta = align_stage_to_reference(shifted, ref, allow_affine=False)
    assert meta["applied"] is True
    assert abs(meta["dx"] - 3.4) < 0.5
    assert abs(meta["dy"] + 2.2) < 0.5

    # Wild warp (35 px shift) should be safely rejected instead of distorting the painting
    M_wild = np.float32([[1, 0, 35.0], [0, 1, -28.0]])
    wild = cv2.warpAffine(ref, M_wild, (360, 260), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101)
    _, wild_meta = align_stage_to_reference(wild, ref, allow_affine=False)
    assert wild_meta["applied"] is False


def test_render_toned_linen_ground():
    ground = render_toned_linen_ground(240, 180, "#C99A6E")
    assert ground.shape == (180, 240, 3)
    assert ground.dtype == np.uint8
    mean_rgb = ground.mean(axis=(0, 1))
    # Close to #C99A6E (201, 154, 110) with natural texture variance
    assert abs(mean_rgb[0] - 201) < 12
    assert abs(mean_rgb[1] - 154) < 12
    assert abs(mean_rgb[2] - 110) < 12
    assert ground.std() > 4.0


def test_stage1_underdrawing_wash_and_line_extraction(tmp_path):
    blockin = _make_synthetic_painting(320, 230)
    ground = render_toned_linen_ground(320, 230, "#C99A6E")

    # Uses local ONNX TEED if present in data/models, else deterministic OpenCV fallback
    stage1_fb, png_fb = build_stage1_underdrawing_and_lines(blockin, ground, models_dir=tmp_path)
    assert stage1_fb.shape == (230, 320, 3)
    assert stage1_fb.dtype == np.uint8
    assert float(np.abs(stage1_fb.astype(np.float32) - ground.astype(np.float32)).mean()) > 4.0
    with Image.open(io.BytesIO(png_fb)) as im:
        assert im.format == "PNG"
        assert im.size == (320, 230)
        gray = np.array(im.convert("L"))
        assert (gray < 128).mean() > 0.002
        # Dark umber ink renders visibly darker onto Stage 1 wherever structural lines are drawn
        assert stage1_fb[gray < 128].mean() < ground[gray < 128].mean() - 30.0
        # Major building edge is retained while thin 4px pole/branch is suppressed
        assert gray[60:140, 124:136].min() < 80
        assert gray[40:65, 143:153].min() > 200

    # Default analyze schema targets 7 stages (S0 ground + S1 lines/wash + 5 build-up stages)
    assert LayerPlanAnalyzeRequest().target_stages == 7
    assert LayerPlanAnalyzeRequest(target_stages=7).target_stages == 7

    # 7-stage normalization enforces underdrawing_wash at S1 and leaves S0..S2 peel prompts empty
    raw_7 = {
        "artist_summary": "7-stage progression",
        "ground": {"name": "Raw Sienna", "hex": "#C99A6E"},
        "stages": [{"stage_index": i, "title": f"Stage {i}"} for i in range(7)],
    }
    norm = normalize_plan_payload(raw_7, target_stages=7)
    assert len(norm["stages"]) == 7
    assert norm["stages"][1]["technique"] == "underdrawing_wash"
    assert norm["stages"][1]["line_drawing_aid"]["recommended"] is True
    assert norm["stages"][0]["reverse_peel_prompt"] == ""
    assert norm["stages"][1]["reverse_peel_prompt"] == ""
    assert norm["stages"][2]["reverse_peel_prompt"] == ""
    assert norm["stages"][3]["reverse_peel_prompt"] != ""
    assert norm["stages"][6]["reverse_peel_prompt"] != ""

    # 5-stage VLM output is deterministically expanded to 7 stages when target_stages=7
    raw_5 = {
        "artist_summary": "Collapsed 5-stage VLM output",
        "ground": {"name": "Raw Sienna", "hex": "#C99A6E"},
        "stages": [{"stage_index": i, "title": f"Stage {i} · Original {i}"} for i in range(5)],
    }
    expanded = normalize_plan_payload(raw_5, target_stages=7)
    assert len(expanded["stages"]) == 7
    assert [s["stage_index"] for s in expanded["stages"]] == list(range(7))
    assert expanded["stages"][1]["technique"] == "underdrawing_wash"
    assert all(expanded["stages"][i]["reverse_peel_prompt"] == "" for i in (0, 1, 2))
    assert all(expanded["stages"][i]["reverse_peel_prompt"] != "" for i in (3, 4, 5, 6))
    assert expanded["stages"][3]["title"].startswith("Stage 3 · ")
    assert expanded["stages"][4]["title"].startswith("Stage 4 · ")
    assert expanded["stages"][6]["title"].startswith("Stage 6 · ")


def test_preserve_persistent_ground_oklab_locks_bare_ground_only():
    h, w = 160, 200
    ground_rgb = np.array((201, 154, 110), dtype=np.uint8)  # #C99A6E

    # Left half: persistent bare #C99A6E ground; Right half: bright coral-pink over-patch
    src = np.full((h, w, 3), ground_rgb, dtype=np.uint8)
    src[20:140, 110:180] = (242, 138, 122)
    finished = src.copy()

    # Peeled mistakenly overpaints left ground with saturated red, while legitimately peeling right patch to ground
    peeled = src.copy()
    peeled[30:130, 20:90] = (180, 55, 40)
    peeled[20:140, 110:180] = ground_rgb

    locked = preserve_persistent_ground_oklab(peeled, src, "#C99A6E", finished_rgb=finished)
    # Left persistent ground patch is restored back near #C99A6E
    left_mean = locked[50:110, 35:75].mean(axis=(0, 1))
    assert np.abs(left_mean - ground_rgb.astype(np.float32)).max() < 6.0
    # Right peel back to ground is preserved freely
    right_mean = locked[50:110, 125:165].mean(axis=(0, 1))
    assert np.abs(right_mean - ground_rgb.astype(np.float32)).max() < 6.0


def test_peel_prompt_includes_colour_mass_preservation_rules():
    painting = _make_synthetic_painting(240, 180)
    captured_prompts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        text = body["contents"][0]["parts"][0]["text"]
        captured_prompts.append(text)
        padded, _ = pad_to_native_aspect(painting)
        b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
        )

    peel_painting_stage_vlm(
        painting,
        "Simplify secondary value planes.",
        ground_hex="#C99A6E",
        api_key="test-key",
        target_stage_index=2,
        total_stages=7,
        transport=httpx.MockTransport(handler),
    )
    assert "Foundational Oil Washes & Core Value Masses" in captured_prompts[0]
    assert "NEVER flat vector shapes" in captured_prompts[0]
    assert "bare toned-ground area open and unpainted" in captured_prompts[0]
    assert "STRICTLY SUBTRACTIVE ONLY" in captured_prompts[0]
    assert "ZERO HALLUCINATION" in captured_prompts[0]
    assert "ANTI-SHARPENING & ANTI-PATTERN-COMPLETION GUARD" in captured_prompts[0]
    assert "OVERPAINTING PHYSICS" in captured_prompts[0]
    assert "chimney stacks" not in captured_prompts[0]

    peel_painting_stage_vlm(
        painting,
        "Soften modeled cheek planes and shirt folds.",
        ground_hex="#C99A6E",
        api_key="test-key",
        target_stage_index=3,
        total_stages=7,
        transport=httpx.MockTransport(handler),
    )
    assert "Simplify ONLY Area 2" in captured_prompts[1]
    assert "chimney stacks" not in captured_prompts[1]
    assert "bush colour blobs" not in captured_prompts[1]
    assert "facial hair/stubble" in captured_prompts[1]

    peel_painting_stage_vlm(
        painting,
        "Strip fine wrinkles and crisp collar edges.",
        ground_hex="#C99A6E",
        api_key="test-key",
        target_stage_index=4,
        total_stages=7,
        transport=httpx.MockTransport(handler),
    )
    assert "Simplify ONLY Area 3" in captured_prompts[2]
    assert "NEVER amputate integral anatomy" in captured_prompts[2]
    assert "Never paint opaque or saturated colour over ANY area" not in captured_prompts[2]

    peel_painting_stage_vlm(
        painting,
        "Remove final colour flashes.",
        ground_hex="#C99A6E",
        api_key="test-key",
        target_stage_index=5,
        total_stages=7,
        transport=httpx.MockTransport(handler),
    )
    assert "Peel Final Crisp Details, Thin Overlays & Topmost Dark/Light Accents" in captured_prompts[3]
    assert "road-curb lines" not in captured_prompts[3]
    assert "altering subject likeness, pose, or structure" in captured_prompts[3]


def test_analyze_route_upgrades_legacy_target_stages_5_to_7(test_env, monkeypatch):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]

    user = make_user(test_env["Session"], "sub-ls-upgrade", "upgrade-ls@example.com", "Upgrader")
    app.dependency_overrides[get_current_user] = lambda: user

    painting = _make_synthetic_painting(240, 180)
    up = client.post(
        "/api/uploads/photo",
        files={"file": ("street.jpg", _rgb_to_jpeg_bytes(painting), "image/jpeg")},
    )
    assert up.status_code == 201
    art = client.post("/api/artworks", json={"title": "Upgrade Street", "image_path": up.json()["path"]})
    assert art.status_code == 201
    settings.gemini_api_key = "fake-key"

    import backend.routes.layer_plans as lp_routes

    seen_targets: list[int] = []

    def fake_analyze(rgb, **kwargs):
        seen_targets.append(kwargs["target_stages"])
        raw = {
            "artist_summary": "Gradual 7-stage study",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E", "visible_evidence": "Edges"},
            "stages": [{"stage_index": i, "title": f"Stage {i} · Step"} for i in range(kwargs["target_stages"])],
        }
        return normalize_plan_payload(raw, target_stages=kwargs["target_stages"])

    monkeypatch.setattr(lp_routes, "analyze_painting_layers_vlm", fake_analyze)

    res = client.post(
        f"/api/artworks/{art.json()['id']}/layer-plans/analyze",
        json={"quality_tier": "standard", "target_stages": 5},
    )
    assert res.status_code == 201, res.text
    assert seen_targets == [7]
    assert len(res.json()["stages_json"]) == 7


def test_public_demo_and_status_endpoints(test_env):
    client = test_env["client"]

    st = client.get("/api/layer-plans/status")
    assert st.status_code == 200
    assert st.json()["demo_slug"] == "london-sunset-terrace"

    demo = client.get("/api/layer-plans/demo")
    assert demo.status_code == 200
    payload = demo.json()
    assert payload["is_demo"] is True
    assert len(payload["stages_json"]) == 5
    assert payload["line_drawing_path"] == "./assets/demos/layer_sim/stage_1_lines.png"
    assert payload["stages_json"][1]["technique"] == "underdrawing_wash"
    assert payload["stages_json"][1]["line_drawing_path"] == "./assets/demos/layer_sim/stage_1_lines.png"

    for stage in payload["stages_json"]:
        rel = stage["image_path"].lstrip("./")
        asset_path = REPO_ROOT / rel
        assert asset_path.is_file(), f"Missing demo asset: {asset_path}"
        with Image.open(asset_path) as im:
            assert im.size == (734, 528), f"Unexpected demo image dims for {rel}: {im.size}"
        ld_rel = stage.get("line_drawing_path")
        if ld_rel:
            ld_path = REPO_ROOT / ld_rel.lstrip("./")
            assert ld_path.is_file(), f"Missing demo line drawing asset: {ld_path}"
            with Image.open(ld_path) as im:
                assert im.size == (734, 528), f"Unexpected demo line dims for {ld_rel}: {im.size}"


def test_vlm_analyze_and_peel_unit_with_mock_transport():
    painting = _make_synthetic_painting(320, 230)
    peeled_expected = painting.copy()
    cv2.line(peeled_expected, (148, 25), (148, 165), (140, 156, 182), 6)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("x-goog-api-key") == "test-key"
        assert "key=" not in str(request.url)
        if "gemini-2.5-pro" in str(request.url):
            plan = {
                "artist_summary": "Warm sunset over cool road.",
                "ground": {"name": "Raw Sienna", "hex": "#c99a6e", "visible_evidence": "Edges"},
                "stages": [
                    {
                        "stage_index": 0,
                        "key": "ground",
                        "title": "Stage 0 · Ground",
                        "session": "Prep",
                        "drying_before": "let_dry",
                        "technique": "toned_ground",
                        "brush_suggestion": "Rag",
                        "line_drawing_aid": {"recommended": False, "opacity_pct": 20, "note": ""},
                        "palette_mixes": [],
                        "artist_notes": "Tone thinly.",
                        "reverse_peel_prompt": "",
                    },
                    {
                        "stage_index": 1,
                        "key": "wash",
                        "title": "Stage 1 · Wash",
                        "session": "Session 1",
                        "drying_before": "wet_on_wet",
                        "technique": "thin_wash",
                        "brush_suggestion": "#10 flat",
                        "line_drawing_aid": {"recommended": True, "opacity_pct": 40, "note": "Perspective"},
                        "palette_mixes": [{"name": "Sky", "hex": "#8C9CB6", "mix_recipe": "UB + W", "role": "Sky"}],
                        "artist_notes": "Sweep continuously.",
                        "reverse_peel_prompt": "",
                    },
                    {
                        "stage_index": 2,
                        "key": "finished",
                        "title": "Stage 2 · Details",
                        "session": "Session 2",
                        "drying_before": "let_dry",
                        "technique": "linear_overstroke",
                        "brush_suggestion": "#2 rigger",
                        "line_drawing_aid": {"recommended": True, "opacity_pct": 50, "note": "Lamppost"},
                        "palette_mixes": [{"name": "Dark", "hex": "#231E21", "mix_recipe": "UB + BU", "role": "Pole"}],
                        "artist_notes": "Add pole last.",
                        "reverse_peel_prompt": "Remove the dark vertical pole.",
                    },
                ],
            }
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(plan)}]}}]})

        padded_peeled, _ = pad_to_native_aspect(peeled_expected)
        b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded_peeled)).decode("ascii")
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
        )

    transport = httpx.MockTransport(handler)
    plan_res = analyze_painting_layers_vlm(
        painting,
        api_key="test-key",
        planner_model="gemini-2.5-pro",
        target_stages=4,
        transport=transport,
    )
    assert len(plan_res["stages"]) == 3
    assert plan_res["ground"]["hex"] == "#C99A6E"

    peeled_rgb, meta = peel_painting_stage_vlm(
        painting,
        "Remove vertical pole",
        ground_hex="#C99A6E",
        api_key="test-key",
        image_model="gemini-2.5-flash-image",
        transport=transport,
    )
    assert peeled_rgb.shape == painting.shape
    assert "aspect_ratio" in meta


def test_vlm_404_retired_model_auto_fallback():
    painting = _make_synthetic_painting(200, 150)
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        if "gemini-2.5-pro" in str(request.url):
            return httpx.Response(
                404,
                json={"error": {"code": 404, "message": "This model models/gemini-2.5-pro is no longer available."}},
            )
        plan = {
            "artist_summary": "Fallback planner succeeded.",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E", "visible_evidence": "Corners"},
            "stages": [
                {"stage_index": 0, "title": "Stage 0 · Ground", "technique": "toned_ground", "drying_before": "let_dry"},
                {"stage_index": 1, "title": "Stage 1 · Wash", "technique": "thin_wash", "drying_before": "wet_on_wet"},
                {"stage_index": 2, "title": "Stage 2 · Details", "technique": "linear_overstroke", "drying_before": "let_dry", "reverse_peel_prompt": "Remove lines."},
            ],
        }
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(plan)}]}}]})

    res = analyze_painting_layers_vlm(
        painting,
        api_key="test-key",
        planner_model="gemini-2.5-pro",
        target_stages=3,
        transport=httpx.MockTransport(handler),
    )
    assert len(res["stages"]) == 3
    assert any("gemini-2.5-pro" in u for u in seen_urls)
    assert any("gemini-3.1-pro-preview" in u for u in seen_urls)


def test_vlm_429_daily_quota_immediate_failover():
    painting = _make_synthetic_painting(200, 150)
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        seen_urls.append(url)
        if "gemini-3.1-pro-preview" in url:
            return httpx.Response(
                429,
                json={
                    "error": {
                        "code": 429,
                        "status": "RESOURCE_EXHAUSTED",
                        "message": (
                            "Quota exceeded for metric: "
                            "generativelanguage.googleapis.com/generate_requests_per_model_per_day, "
                            "limit: 250, model: gemini-3.1-pro"
                        ),
                    }
                },
            )
        plan = {
            "artist_summary": "Flash failover succeeded.",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E", "visible_evidence": "Corners"},
            "stages": [
                {"stage_index": 0, "title": "Stage 0 · Ground", "technique": "toned_ground", "drying_before": "let_dry"},
                {"stage_index": 1, "title": "Stage 1 · Wash", "technique": "thin_wash", "drying_before": "wet_on_wet"},
                {"stage_index": 2, "title": "Stage 2 · Details", "technique": "linear_overstroke", "drying_before": "let_dry", "reverse_peel_prompt": "Remove lines."},
            ],
        }
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(plan)}]}}]})

    res = analyze_painting_layers_vlm(
        painting,
        api_key="test-key",
        planner_model="gemini-3.1-pro-preview",
        target_stages=3,
        transport=httpx.MockTransport(handler),
    )
    assert len(res["stages"]) == 3
    assert res["meta"]["model"] == "gemini-3-flash-preview"
    # Immediate failover on attempt 1: zero retries on exhausted gemini-3.1-pro-preview
    assert sum("gemini-3.1-pro-preview" in u for u in seen_urls) == 1
    assert sum("gemini-3-flash-preview" in u for u in seen_urls) == 1


def test_layer_plans_full_api_lifecycle_isolation_quota_and_cleanup(test_env, monkeypatch):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]

    alice = make_user(test_env["Session"], "sub-ls-alice", "alice-ls@example.com", "Alice")
    bob = make_user(test_env["Session"], "sub-ls-bob", "bob-ls@example.com", "Bob")
    app.dependency_overrides[get_current_user] = lambda: alice

    # Upload an artwork image for Alice
    painting = _make_synthetic_painting(240, 180)
    up = client.post(
        "/api/uploads/photo",
        files={"file": ("street.jpg", _rgb_to_jpeg_bytes(painting), "image/jpeg")},
    )
    assert up.status_code == 201
    art = client.post("/api/artworks", json={"title": "Test Street", "image_path": up.json()["path"]})
    assert art.status_code == 201
    artwork_id = art.json()["id"]

    # 503 when GEMINI_API_KEY is missing
    settings.gemini_api_key = ""
    missing = client.post(
        f"/api/artworks/{artwork_id}/layer-plans/analyze",
        json={"quality_tier": "standard", "target_stages": 4},
    )
    assert missing.status_code == 503

    # Configure fake API key + limit=1 and mock engine functions
    settings.gemini_api_key = "fake-key"
    settings.layer_sim_daily_limit = 1

    import backend.routes.layer_plans as lp_routes

    def fake_analyze(rgb, **kwargs):
        return {
            "artist_summary": "Warm vs cool light.",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E", "visible_evidence": "Corners"},
            "stages": [
                {
                    "stage_index": 0,
                    "key": "ground",
                    "title": "Stage 0 · Ground",
                    "session": "Prep",
                    "drying_before": "let_dry",
                    "technique": "toned_ground",
                    "brush_suggestion": "Rag",
                    "line_drawing_aid": {"recommended": False, "opacity_pct": 25, "note": ""},
                    "palette_mixes": [{"name": "Ground", "hex": "#C99A6E", "mix_recipe": "RS", "role": "Base"}],
                    "artist_notes": "Thin coat.",
                    "reverse_peel_prompt": "",
                    "image_path": None,
                },
                {
                    "stage_index": 1,
                    "key": "block_in",
                    "title": "Stage 1 · Block-In",
                    "session": "Session 1",
                    "drying_before": "wet_on_wet",
                    "technique": "thin_wash",
                    "brush_suggestion": "#10 flat",
                    "line_drawing_aid": {"recommended": True, "opacity_pct": 40, "note": "Align roofs"},
                    "palette_mixes": [{"name": "Pink", "hex": "#E8A89A", "mix_recipe": "CR + W", "role": "Wall"}],
                    "artist_notes": "Paint straight behind poles.",
                    "reverse_peel_prompt": "",
                    "image_path": None,
                },
                {
                    "stage_index": 2,
                    "key": "masses",
                    "title": "Stage 2 · Masses",
                    "session": "Session 2",
                    "drying_before": "tacky_lean",
                    "technique": "dry_brush_scumble",
                    "brush_suggestion": "#6 filbert",
                    "line_drawing_aid": {"recommended": False, "opacity_pct": 30, "note": ""},
                    "palette_mixes": [{"name": "Green", "hex": "#398D7B", "mix_recipe": "Vir + YO", "role": "Tree"}],
                    "artist_notes": "Add foreground trunks.",
                    "reverse_peel_prompt": "Remove foreground trunks.",
                    "image_path": None,
                },
                {
                    "stage_index": 3,
                    "key": "finished",
                    "title": "Stage 3 · Details",
                    "session": "Session 3",
                    "drying_before": "let_dry",
                    "technique": "linear_overstroke",
                    "brush_suggestion": "#2 rigger",
                    "line_drawing_aid": {"recommended": True, "opacity_pct": 50, "note": "Windows"},
                    "palette_mixes": [{"name": "Dark", "hex": "#231E21", "mix_recipe": "UB + BU", "role": "Iron"}],
                    "artist_notes": "Crisp ironwork last.",
                    "reverse_peel_prompt": "Remove poles and twigs.",
                    "image_path": None,
                },
            ],
        }

    def fake_peel(source_rgb, prompt, **kwargs):
        out = source_rgb.copy()
        out[:20, :20] = (201, 154, 110)
        return out, {"aspect_ratio": "4:3", "alignment": {"applied": True, "dx": 0.0, "dy": 0.0}}

    monkeypatch.setattr(lp_routes, "analyze_painting_layers_vlm", fake_analyze)
    monkeypatch.setattr(lp_routes, "peel_painting_stage_vlm", fake_peel)

    created_res = client.post(
        f"/api/artworks/{artwork_id}/layer-plans/analyze",
        json={"quality_tier": "standard", "target_stages": 4},
    )
    assert created_res.status_code == 201, created_res.text
    plan = created_res.json()
    plan_id = plan["id"]
    stage0_url = plan["stages_json"][0]["image_path"]
    assert stage0_url.startswith("/api/media/layer_plans/")
    assert client.get(stage0_url).status_code == 200

    # Quota enforced on second analyze
    quota_res = client.post(
        f"/api/artworks/{artwork_id}/layer-plans/analyze",
        json={"quality_tier": "standard", "target_stages": 4},
    )
    assert quota_res.status_code == 429

    # PUT edits (notes + ground hex triggers Stage 0 re-render and cleans up old file)
    stages_edited = plan["stages_json"]
    stages_edited[1]["artist_notes"] = "Updated artist note!"
    upd = client.put(
        f"/api/layer-plans/{plan_id}",
        json={
            "title": "Renamed Plan",
            "quality_tier": "pro",
            "ground_json": {"name": "Cool Grey", "hex": "#8D9299", "visible_evidence": "Sky edge"},
            "stages_json": stages_edited,
        },
    )
    assert upd.status_code == 200, upd.text
    new_stage0_url = upd.json()["stages_json"][0]["image_path"]
    assert new_stage0_url != stage0_url
    old_stage0_file = settings.layer_plans_dir / str(alice.id) / Path(stage0_url).name
    assert not old_stage0_file.exists()

    # SSE render-stream succeeds even though count == daily_limit (allow_existing=True)
    stream_res = client.post(f"/api/layer-plans/{plan_id}/render-stream")
    assert stream_res.status_code == 200
    events = [
        json.loads(line[6:])
        for line in stream_res.text.splitlines()
        if line.startswith("data: ")
    ]
    event_names = [e["event"] for e in events]
    assert "peeling" in event_names
    assert event_names.count("stage_ready") == 2
    assert event_names[-1] == "complete"
    rendered_plan = events[-1]["plan"]
    stage1_old = rendered_plan["stages_json"][1]["image_path"]
    stage1_ld_old = rendered_plan["stages_json"][1]["line_drawing_path"]
    stage2_old = rendered_plan["stages_json"][2]["image_path"]
    assert stage1_old.startswith("/api/media/layer_plans/")
    assert stage1_ld_old.startswith("/api/media/layer_plans/") and stage1_ld_old.endswith(".png")
    assert rendered_plan["line_drawing_path"] == stage1_ld_old
    assert stage2_old.startswith("/api/media/layer_plans/")

    # Single-stage re-peel on Stage 2 replaces Stage 2 AND automatically refreshes Stage 1 + line drawing
    repeel_res = client.post(
        f"/api/layer-plans/{plan_id}/stages/2/repeel",
        json={"reverse_peel_prompt": "Remove twigs only", "cascade": False},
    )
    assert repeel_res.status_code == 200
    stage2_new = repeel_res.json()["stages_json"][2]["image_path"]
    stage1_mid = repeel_res.json()["stages_json"][1]["image_path"]
    stage1_ld_mid = repeel_res.json()["stages_json"][1]["line_drawing_path"]
    assert stage2_new != stage2_old
    assert stage1_mid != stage1_old
    assert stage1_ld_mid != stage1_ld_old
    assert not (settings.layer_plans_dir / str(alice.id) / Path(stage2_old).name).exists()
    assert not (settings.layer_plans_dir / str(alice.id) / Path(stage1_old).name).exists()
    assert not (settings.layer_plans_dir / str(alice.id) / Path(stage1_ld_old).name).exists()

    # Ground-hex PUT after render refreshes Stage 0 AND Stage 1 (.jpg + .png) and unlinks old files
    stages_reground = repeel_res.json()["stages_json"]
    upd2 = client.put(
        f"/api/layer-plans/{plan_id}",
        json={
            "ground_json": {"name": "Warm Ochre", "hex": "#C89B54", "visible_evidence": "Corners"},
            "stages_json": stages_reground,
        },
    )
    assert upd2.status_code == 200, upd2.text
    stage0_final = upd2.json()["stages_json"][0]["image_path"]
    stage1_new = upd2.json()["stages_json"][1]["image_path"]
    stage1_ld_new = upd2.json()["stages_json"][1]["line_drawing_path"]
    assert stage0_final != new_stage0_url
    assert stage1_new != stage1_mid
    assert stage1_ld_new != stage1_ld_mid
    assert not (settings.layer_plans_dir / str(alice.id) / Path(stage1_mid).name).exists()
    assert not (settings.layer_plans_dir / str(alice.id) / Path(stage1_ld_mid).name).exists()

    # Cross-user isolation: Bob gets 404 on plan & media
    app.dependency_overrides[get_current_user] = lambda: bob
    assert client.get(f"/api/layer-plans/{plan_id}").status_code == 404
    assert client.get(f"/api/artworks/{artwork_id}/layer-plans").status_code == 404
    assert client.get(stage2_new).status_code == 404
    assert client.get(stage1_ld_new).status_code == 404
    assert client.delete(f"/api/layer-plans/{plan_id}").status_code == 404

    # Alice deletes plan -> files (both .jpg and .png) removed from disk
    app.dependency_overrides[get_current_user] = lambda: alice
    del_res = client.delete(f"/api/layer-plans/{plan_id}")
    assert del_res.status_code == 204
    for url in (stage0_final, stage1_new, stage1_ld_new, stage2_new):
        assert not (settings.layer_plans_dir / str(alice.id) / Path(url).name).exists()


def test_gemini_error_taxonomy_bounded_retries_and_timeout():
    import pytest
    from backend.layer_simulator_engine import LayerSimError, cap_working_resolution

    painting = _make_synthetic_painting(200, 150)

    # 1. Working resolution cap protects against 12 MP uploads
    big = np.zeros((2000, 3000, 3), dtype=np.uint8)
    capped = cap_working_resolution(big, max_dim=1408)
    assert max(capped.shape[:2]) == 1408
    assert capped.shape == (939, 1408, 3)

    # 2. HTTP 402 (credits depleted) fails fast on 1 attempt with zero retries
    calls_402 = 0

    def handler_402(_request: httpx.Request) -> httpx.Response:
        nonlocal calls_402
        calls_402 += 1
        return httpx.Response(402, json={"error": {"message": "Your prepayment credits are depleted."}})

    with pytest.raises(LayerSimError) as exc402:
        peel_painting_stage_vlm(
            painting,
            "Remove poles.",
            api_key="test-key",
            transport=httpx.MockTransport(handler_402),
        )
    assert calls_402 == 1
    assert exc402.value.code == "gemini_credits_depleted"
    assert exc402.value.retryable is False

    # 3. Transient 503 retries and recovers on attempt 3 while emitting retry progress events
    attempts_503 = 0
    retry_events: list[dict[str, Any]] = []

    def handler_503(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts_503
        attempts_503 += 1
        if attempts_503 < 3:
            return httpx.Response(503, json={"error": {"message": "Model overloaded"}})
        padded, _ = pad_to_native_aspect(painting)
        b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
        )

    out_rgb, meta = peel_painting_stage_vlm(
        painting,
        "Remove poles.",
        api_key="test-key",
        target_stage_index=4,
        transport=httpx.MockTransport(handler_503),
        on_progress=retry_events.append,
    )
    assert out_rgb.shape == painting.shape
    assert attempts_503 == 3
    assert meta["attempts"] == 3
    assert len(retry_events) == 2
    assert all(ev["event"] == "retrying" for ev in retry_events)

    # 4. ReadTimeout wraps cleanly as structured LayerSimError (never raw httpx exception)
    def handler_timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    with pytest.raises(LayerSimError) as exc_to:
        peel_painting_stage_vlm(
            painting,
            "Remove poles.",
            api_key="test-key",
            transport=httpx.MockTransport(handler_timeout),
        )
    assert exc_to.value.code == "gemini_timeout"
    assert exc_to.value.retryable is True

    # 5. Safety block fails fast with actionable error
    def handler_safety(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"candidates": [{"finishReason": "SAFETY", "content": {"parts": []}}]})

    with pytest.raises(LayerSimError) as exc_safe:
        peel_painting_stage_vlm(
            painting,
            "Remove poles.",
            api_key="test-key",
            transport=httpx.MockTransport(handler_safety),
        )
    assert exc_safe.value.code == "gemini_safety_blocked"
    assert exc_safe.value.retryable is False


def test_analyze_stream_resume_cancel_reaper_and_observability(test_env, monkeypatch):
    from sqlalchemy import text
    from backend.layer_jobs import reap_stale_rendering_plans
    from backend.models import PaintingLayerPlan
    from backend.observability import redact_text, register_secret_values, render_metrics_text

    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]

    # Secret redaction (Core Invariant #5)
    register_secret_values("my-super-secret-value-999")
    assert "[REDACTED]" in redact_text("key=my-super-secret-value-999")
    assert "AQ." not in redact_text("x-goog-api-key: AQ.Ab8RN6L_test_secret_token_xyz")
    assert "AIza" not in redact_text("key AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12345")

    alice = make_user(test_env["Session"], "sub-ls-obs", "obs-ls@example.com", "Observer")
    app.dependency_overrides[get_current_user] = lambda: alice

    # SQLite WAL mode verified on test engine
    db_check = test_env["Session"]()
    try:
        journal_mode = db_check.execute(text("PRAGMA journal_mode")).scalar()
        assert str(journal_mode).lower() == "wal"
    finally:
        db_check.close()

    painting = _make_synthetic_painting(240, 180)
    up = client.post(
        "/api/uploads/photo",
        files={"file": ("obs.jpg", _rgb_to_jpeg_bytes(painting), "image/jpeg")},
    )
    assert up.status_code == 201
    assert "x-request-id" in up.headers
    assert "server-timing" in up.headers

    # Immutable private caching on uploaded media
    media_res = client.get(up.json()["path"])
    assert media_res.status_code == 200
    assert "private" in media_res.headers.get("cache-control", "")
    assert "immutable" in media_res.headers.get("cache-control", "")

    art = client.post("/api/artworks", json={"title": "Obs Painting", "image_path": up.json()["path"]})
    artwork_id = art.json()["id"]
    settings.gemini_api_key = "fake-key"

    import backend.routes.layer_plans as lp_routes

    def fake_analyze(rgb, **kwargs):
        raw = {
            "artist_summary": "Streamed plan.",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E", "visible_evidence": "Edges"},
            "stages": [{"stage_index": i, "title": f"Stage {i} · Step"} for i in range(4)],
        }
        norm = normalize_plan_payload(raw, target_stages=4)
        norm["meta"] = {"model": "gemini-3.1-pro-preview", "attempts": 1, "elapsed_ms": 120}
        return norm

    peel_calls: list[int] = []

    def fake_peel(source_rgb, prompt, **kwargs):
        idx = kwargs.get("target_stage_index")
        peel_calls.append(idx)
        return source_rgb.copy(), {
            "aspect_ratio": "4:3",
            "model": "gemini-3.1-flash-image",
            "attempts": 1,
            "alignment": {"applied": True, "dx": 0.1, "dy": -0.2, "cc": 0.9},
            "timings_ms": {"total": 50},
        }

    monkeypatch.setattr(lp_routes, "analyze_painting_layers_vlm", fake_analyze)
    monkeypatch.setattr(lp_routes, "peel_painting_stage_vlm", fake_peel)

    # Phase 1 SSE analyze-stream
    a_res = client.post(
        f"/api/artworks/{artwork_id}/layer-plans/analyze-stream",
        json={"quality_tier": "standard", "target_stages": 4},
    )
    assert a_res.status_code == 200
    a_events = [json.loads(line[6:]) for line in a_res.text.splitlines() if line.startswith("data: ")]
    assert a_events[-1]["event"] == "complete"
    plan_id = a_events[-1]["plan"]["id"]

    # First render peels Stage 2 (1 Gemini peel call) + Stage 1 (local wash)
    r1 = client.post(f"/api/layer-plans/{plan_id}/render-stream")
    assert r1.status_code == 200
    assert peel_calls == [2]

    # Resume render skips already-rendered stages on disk -> 0 new Gemini peel calls!
    r2 = client.post(f"/api/layer-plans/{plan_id}/render-stream?resume=true")
    assert r2.status_code == 200
    r2_events = [json.loads(line[6:]) for line in r2.text.splitlines() if line.startswith("data: ")]
    assert r2_events[-1]["event"] == "complete"
    assert peel_calls == [2]
    assert any(ev.get("meta", {}).get("skipped_resume") is True for ev in r2_events if ev.get("event") == "stage_ready")

    # Job snapshot endpoint works
    job_res = client.get(f"/api/layer-plans/{plan_id}/job")
    assert job_res.status_code == 200
    assert job_res.json()["plan"]["status"] == "ready"

    # Simulate orphaned `rendering` plan -> startup reaper marks it failed with resume guidance
    db_s = test_env["Session"]()
    try:
        p = db_s.get(PaintingLayerPlan, plan_id)
        p.status = "rendering"
        db_s.commit()
        bind = db_s.get_bind()
    finally:
        db_s.close()

    reaped_count = reap_stale_rendering_plans(bind)
    assert reaped_count == 1
    after_reap = client.get(f"/api/layer-plans/{plan_id}").json()
    assert after_reap["status"] == "failed"
    assert "Resume" in (after_reap["error_message"] or "")

    # Cancel endpoint also resets a stuck rendering row cleanly
    db_s2 = test_env["Session"]()
    try:
        p = db_s2.get(PaintingLayerPlan, plan_id)
        p.status = "rendering"
        db_s2.commit()
    finally:
        db_s2.close()

    cancel_res = client.post(f"/api/layer-plans/{plan_id}/cancel")
    assert cancel_res.status_code == 200
    assert cancel_res.json()["status"] == "cancelled"

    # Prometheus metrics exposition contains our custom app metrics
    metrics_body = render_metrics_text()
    assert "artstudio_http_requests_total" in metrics_body
    assert "artstudio_gemini_calls_total" in metrics_body
    assert "artstudio_layer_sim_active_jobs" in metrics_body


def test_phase0_strategy_brief_flows_through_planner_peel_and_api(test_env, monkeypatch):
    from backend.layer_simulator_engine import analyze_painting_brief_vlm

    painting = _make_synthetic_painting(220, 170)
    seen_prompts: list[str] = []
    progress_events: list[dict[str, Any]] = []

    portrait_brief_payload = {
        "genre": "portrait",
        "subject_summary": "Oil portrait of an older clean-shaven man resting his cheek on his right hand.",
        "painting_style": "Painterly representational oil on toned linen.",
        "integral_elements_keep_intact": [
            "Right hand resting against his cheek",
            "Clean-shaven jaw and gentle expression",
        ],
        "true_thin_overlays": [],
        "bare_ground_strategy": "Keep warm ground subtle in shadow edges.",
        "stage_strategy_rules": {
            "stage_2_blockin": "Big quiet masses for head, hand, shirt, lamp, and shelves.",
            "stage_3_planes": "Major lit vs shadow planes across face, hand, and shirt.",
            "stage_4_modeling": "Soft cheek, nose, collar, and bookshelf colour modeling.",
            "stage_5_details": "Crisp eyes, hair wisps, and shirt seams without removing hand.",
            "stage_6_accents": "Rosy cheek flushes and bright nose/collar highlights.",
        },
        "peel_do_not_invent": [
            "Do NOT invent grey stubble or facial hair",
            "Do NOT remove his right hand or leave an empty cuff",
        ],
    }

    def two_step_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        text = body["contents"][0]["parts"][0]["text"]
        seen_prompts.append(text)
        if len(seen_prompts) == 1:
            return httpx.Response(
                200,
                json={"candidates": [{"content": {"parts": [{"text": json.dumps(portrait_brief_payload)}]}}]},
            )
        plan_json = {
            "artist_summary": "Portrait simplified strictly subtractively.",
            "ground": {"name": "Warm Buff", "hex": "#C99A6E", "visible_evidence": "Shadow edges"},
            "stages": [{"stage_index": i, "title": f"Stage {i} · Portrait Step"} for i in range(7)],
        }
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": json.dumps(plan_json)}]}}]},
        )

    # Full Phase 0 -> Phase 1 flow with mock transport
    plan_res = analyze_painting_layers_vlm(
        painting,
        api_key="test-key",
        target_stages=7,
        run_pre_brief=True,
        transport=httpx.MockTransport(two_step_handler),
        on_progress=progress_events.append,
    )
    assert len(seen_prompts) == 2
    assert "integral_elements_keep_intact" in seen_prompts[0]
    assert "PRE-ANALYSED VISUAL STRATEGY BRIEF" in seen_prompts[1]
    assert "Detected Genre: portrait" in seen_prompts[1]
    assert "Right hand resting against his cheek" in seen_prompts[1]
    assert "Do NOT invent grey stubble or facial hair" in seen_prompts[1]
    assert "NONE (this painting has NO separate thin-brush over-strokes" in seen_prompts[1]
    assert any(ev.get("event") == "brief_ready" for ev in progress_events)
    assert plan_res["strategy_brief"]["genre"] == "portrait"

    # Direct Phase 0 standalone call works
    brief_direct = analyze_painting_brief_vlm(
        painting,
        api_key="test-key",
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(
                200,
                json={"candidates": [{"content": {"parts": [{"text": json.dumps(portrait_brief_payload)}]}}]},
            )
        ),
    )
    assert brief_direct["genre"] == "portrait"
    assert brief_direct["true_thin_overlays"] == []

    # Phase 2 injects portrait brief (no overlays to delete) vs streetscape brief (explicit thin overlays)
    peel_prompts: list[str] = []

    def peel_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        peel_prompts.append(body["contents"][0]["parts"][0]["text"])
        padded, _ = pad_to_native_aspect(painting)
        b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
        )

    peel_painting_stage_vlm(
        painting,
        "Strip crisp eye and collar details.",
        api_key="test-key",
        target_stage_index=5,
        total_stages=7,
        strategy_brief=plan_res["strategy_brief"],
        transport=httpx.MockTransport(peel_handler),
    )
    assert "PAINTING-SPECIFIC RULES" in peel_prompts[0]
    assert "Right hand resting against his cheek" in peel_prompts[0]
    assert "Do NOT invent grey stubble or facial hair" in peel_prompts[0]
    assert "NO SEPARATE THIN-BRUSH OVER-STROKES TO DELETE" in peel_prompts[0]

    streetscape_brief = {
        **portrait_brief_payload,
        "genre": "streetscape",
        "true_thin_overlays": ["Bare winter twigs across the sky", "Wrought-iron railings"],
    }
    peel_painting_stage_vlm(
        painting,
        "Remove bare winter twigs and railings.",
        api_key="test-key",
        target_stage_index=5,
        total_stages=7,
        strategy_brief=streetscape_brief,
        transport=httpx.MockTransport(peel_handler),
    )
    assert "THIN-BRUSH OVER-STROKES TO REMOVE ON THIS STEP" in peel_prompts[1]
    assert "Bare winter twigs across the sky" in peel_prompts[1]

    # Regional peel on Stage 4 isolates Area 3 and freezes Areas 1 & 2
    peel_painting_stage_vlm(
        painting,
        "Simplify Area 3 brushwork back to soft-edged foundational oil washes.",
        api_key="test-key",
        target_stage_index=4,
        total_stages=7,
        strategy_brief=streetscape_brief,
        transport=httpx.MockTransport(peel_handler),
    )
    assert "ACTIVE REGION TO SIMPLIFY" in peel_prompts[2]
    assert "FROZEN REGIONS" in peel_prompts[2]

    # API lifecycle persists strategy_brief_json, allows PUT edits, and forwards brief to Phase 2 peel
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]
    user = make_user(test_env["Session"], "sub-ls-brief", "brief-ls@example.com", "Strategist")
    app.dependency_overrides[get_current_user] = lambda: user

    up = client.post(
        "/api/uploads/photo",
        files={"file": ("portrait.jpg", _rgb_to_jpeg_bytes(painting), "image/jpeg")},
    )
    art = client.post("/api/artworks", json={"title": "Portrait Study", "image_path": up.json()["path"]})
    settings.gemini_api_key = "fake-key"

    import backend.routes.layer_plans as lp_routes

    def fake_analyze_with_brief(rgb, **kwargs):
        raw = {
            "artist_summary": "Portrait strategy.",
            "ground": {"name": "Warm Buff", "hex": "#C99A6E", "visible_evidence": "Edges"},
            "stages": [{"stage_index": i, "title": f"Stage {i} · Step"} for i in range(4)],
        }
        norm = normalize_plan_payload(raw, target_stages=4)
        norm["strategy_brief"] = portrait_brief_payload
        return norm

    received_briefs: list[Any] = []

    def fake_peel_capture(source_rgb, prompt, **kwargs):
        received_briefs.append(kwargs.get("strategy_brief"))
        return source_rgb.copy(), {"aspect_ratio": "4:3", "alignment": {"applied": True, "dx": 0.0, "dy": 0.0}}

    monkeypatch.setattr(lp_routes, "analyze_painting_layers_vlm", fake_analyze_with_brief)
    monkeypatch.setattr(lp_routes, "peel_painting_stage_vlm", fake_peel_capture)

    created = client.post(
        f"/api/artworks/{art.json()['id']}/layer-plans/analyze",
        json={"quality_tier": "standard", "target_stages": 4},
    )
    assert created.status_code == 201
    p_data = created.json()
    assert p_data["strategy_brief_json"]["genre"] == "portrait"

    # Artist adds a custom guardrail via PUT before rendering
    edited_brief = dict(p_data["strategy_brief_json"])
    edited_brief["peel_do_not_invent"] = [*edited_brief["peel_do_not_invent"], "Keep glasses untouched"]
    upd = client.put(f"/api/layer-plans/{p_data['id']}", json={"strategy_brief_json": edited_brief})
    assert upd.status_code == 200
    assert "Keep glasses untouched" in upd.json()["strategy_brief_json"]["peel_do_not_invent"]

    # Render forwards the edited brief to peel_painting_stage_vlm
    r_res = client.post(f"/api/layer-plans/{p_data['id']}/render-stream")
    assert r_res.status_code == 200
    assert len(received_briefs) == 1
    assert "Keep glasses untouched" in received_briefs[0]["peel_do_not_invent"]


def test_strict_subtractive_no_invented_structure_rules_across_all_phases():
    from backend.layer_simulator_engine import (
        _make_bridge_stage,
        _stage_blueprint_lines,
        analyze_painting_brief_vlm,
    )

    painting = _make_synthetic_painting(240, 180)

    # 1. Phase 0 brief prompt enforces subtractive-only + vacated-space rule & landscape examples
    phase0_prompts: list[str] = []

    def brief_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        phase0_prompts.append(body["contents"][0]["parts"][0]["text"])
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "genre": "landscape",
                                            "subject_summary": "River landscape with cows, a boat, and distant trees.",
                                            "painting_style": "Loose oil on canvas photographed on an easel.",
                                            "integral_elements_keep_intact": ["Horizon line and riverbanks"],
                                            "true_thin_overlays": [],
                                            "bare_ground_strategy": "Keep ground along edges.",
                                            "stage_strategy_rules": {
                                                "stage_2_blockin": "Subtract trees/boat/cows and simplify vacated grass/water.",
                                                "stage_3_planes": "Subtract secondary foliage subdivisions in place.",
                                                "stage_4_modeling": "Subtract midrange boat and soft shadow transitions.",
                                                "stage_5_details": "Subtract small cows/figures on banks and water.",
                                                "stage_6_accents": "Subtract final specular water highlights.",
                                            },
                                            "peel_do_not_invent": ["Do NOT invent tree trunks or cows."],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    brief = analyze_painting_brief_vlm(
        painting,
        api_key="test-key",
        transport=httpx.MockTransport(brief_handler),
    )
    assert len(phase0_prompts) == 1
    assert "ONLY subtract" in phase0_prompts[0]
    assert "simplify the space left behind by the removed object" in phase0_prompts[0]
    assert "NEVER make up stuff" in phase0_prompts[0]
    assert "require fixing in later layers" in phase0_prompts[0]
    for obj in ("tree trunk", "animal", "boat", "figure"):
        assert obj in phase0_prompts[0]

    # 2. Phase 1 blueprints, bridge stages, fallback peel prompts & planner prompt
    bp7 = _stage_blueprint_lines(7)
    assert "ONLY subtract" in bp7
    assert "continuous sky/water/wall" in bp7
    assert "NEVER turning sparse dabs into a solid opaque block" in bp7
    assert "wrong lines that require fixing in later layers" in bp7
    assert "requiring fixing in later layers" in bp7
    assert "NEVER make up, add, move, resize, or re-compose any structure" in bp7

    bp5 = _stage_blueprint_lines(5)
    assert "ONLY subtract" in bp5
    assert "continuous sky/water/wall" in bp5
    assert "NEVER merging sparse dabs into a solid opaque block" in bp5
    assert "NEVER make up, add, sharpen loose dabs, or change structure" in bp5

    for missing_idx in (0, 1):
        bridge = _make_bridge_stage(3 + missing_idx, missing_idx)
        rp = bridge["reverse_peel_prompt"]
        assert "Subtract ONLY" in rp
        assert "NEVER make up stuff" in rp
        assert "solid opaque block" in rp
        assert "big-brush oil base-colour block-in shapes" not in rp

    norm = normalize_plan_payload(
        {
            "artist_summary": "River study",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E"},
            "stages": [{"stage_index": i, "title": f"Stage {i}"} for i in range(7)],
        },
        target_stages=7,
    )
    for idx in range(3, 7):
        rp = norm["stages"][idx]["reverse_peel_prompt"]
        assert "Subtract ONLY" in rp
        assert "space left behind" in rp
        assert "NEVER make up stuff" in rp

    planner_prompts: list[str] = []

    def planner_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        planner_prompts.append(body["contents"][0]["parts"][0]["text"])
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "artist_summary": "River study",
                                            "ground": {"name": "Raw Sienna", "hex": "#C99A6E"},
                                            "stages": [{"stage_index": i, "title": f"Stage {i}"} for i in range(7)],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    analyze_painting_layers_vlm(
        painting,
        api_key="test-key",
        target_stages=7,
        strategy_brief=brief,
        transport=httpx.MockTransport(planner_handler),
    )
    assert len(planner_prompts) == 1
    assert "NON-NEGOTIABLE SUBTRACTIVE & OVERPAINTING PHYSICS LAW" in planner_prompts[0]
    assert "ONLY SUBTRACT & SIMPLIFY VACATED SPACE" in planner_prompts[0]
    assert "require fixing in later layers" in planner_prompts[0]
    assert "NEVER replace removed elements with invented or relocated shapes" in planner_prompts[0]

    # 3. Phase 2 peel prompts across Stages 2, 3, 4, 5 with a landscape brief
    peel_prompts: dict[int, str] = {}

    def make_peel_handler(stage_idx: int):
        def _handler(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode("utf-8"))
            peel_prompts[stage_idx] = body["contents"][0]["parts"][0]["text"]
            padded, _ = pad_to_native_aspect(painting)
            b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
            return httpx.Response(
                200,
                json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
            )

        return _handler

    for idx in (2, 3, 4, 5):
        peel_painting_stage_vlm(
            painting,
            f"Subtract only Stage {idx + 1} additions and simplify vacated spaces.",
            ground_hex="#C99A6E",
            api_key="test-key",
            target_stage_index=idx,
            total_stages=7,
            strategy_brief=brief,
            transport=httpx.MockTransport(make_peel_handler(idx)),
        )
        p = peel_prompts[idx]
        assert "STRICTLY LOCALIZED, IN-PLACE SUBTRACTIVE edit" in p
        assert "ONLY subtract" in p
        assert "simplify ONLY the space left behind" in p
        assert "NEVER make up" in p
        assert "NEVER CHANGE THE STRUCTURE" in p
        assert "requires fixing" in p
        assert "Detected Genre: landscape" in p
        assert "River landscape with cows, a boat, and distant trees." not in p
        assert "#10–#12 flat hog bristle" not in p
        assert "squinting local-colour" not in p
        assert f"TARGET STAGE {idx} VISUAL GOAL" not in p

    assert "CRITICAL STAGE 2 STRUCTURAL LOCK" in peel_prompts[2]
    assert "STAGE 2 IN-PLACE SUBTRACTIVE BOUNDARY" in peel_prompts[2]
    assert "SURGICAL LAYER REMOVAL INSTRUCTION" in peel_prompts[2]
    assert "Stage 1's line drawing is traced directly from Stage 2" in peel_prompts[2]


def test_vision_spatial_schemes_and_regional_stage_progression():
    from backend.layer_simulator_engine import (
        _stage_blueprint_lines,
        analyze_painting_brief_vlm,
        normalize_strategy_brief,
    )

    painting = _make_synthetic_painting(240, 180)

    # 1. Phase 0 prompt asks Vision to choose spatial_scheme & 3 spatial_areas
    seen_p0: list[str] = []

    def p0_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_p0.append(body["contents"][0]["parts"][0]["text"])
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "genre": "landscape",
                                            "spatial_scheme": "back_to_front",
                                            "spatial_scheme_rationale": "Strong river depth planes.",
                                            "spatial_areas": [
                                                {"label": "Background", "zone_elements": "Pink sky and far shoreline"},
                                                {"label": "Middle Ground", "zone_elements": "Trees, trunks, river, and canoe"},
                                                {"label": "Foreground", "zone_elements": "Lily-pad water and near grass bank"},
                                            ],
                                            "subject_summary": "River painting with trees, canoe, and grassy bank.",
                                            "stage_strategy_rules": {
                                                "stage_2_blockin": "Full-canvas clean major shapes & value block-in.",
                                                "stage_3_planes": "Simplify Background to clean S2 value planes.",
                                                "stage_4_modeling": "Simplify Middle Ground to clean S2 value planes.",
                                                "stage_5_details": "Simplify Foreground to clean S2 value planes.",
                                                "stage_6_accents": "Subtract final pinpoint highlights and crisp strokes.",
                                            },
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    brief_btf = analyze_painting_brief_vlm(
        painting,
        api_key="test-key",
        transport=httpx.MockTransport(p0_handler),
    )
    assert len(seen_p0) == 1
    for scheme_name in ("back_to_front", "left_to_right", "right_to_left", "top_to_bottom", "surroundings_to_focal"):
        assert scheme_name in seen_p0[0]
    assert "spatial_areas" in seen_p0[0]

    # 2. normalize_strategy_brief handles explicit schemes and genre-inferred defaults
    assert brief_btf["spatial_scheme"] == "back_to_front"
    assert [a["label"] for a in brief_btf["spatial_areas"]] == ["Background", "Middle Ground", "Foreground"]

    ltr = normalize_strategy_brief(
        {
            "genre": "still_life",
            "spatial_scheme": "left_to_right",
            "spatial_areas": [
                "Left Side: Ceramic jug and shadow",
                "Center: Fruit bowl and cloth fold",
                "Right Side: Glass bottle and rim",
            ],
        }
    )
    assert ltr["spatial_scheme"] == "left_to_right"
    assert [a["label"] for a in ltr["spatial_areas"]] == ["Left Side", "Center", "Right Side"]
    assert ltr["spatial_areas"][1]["zone_elements"] == "Fruit bowl and cloth fold"

    portrait_default = normalize_strategy_brief({"genre": "portrait"})
    assert portrait_default["spatial_scheme"] == "surroundings_to_focal"
    assert len(portrait_default["spatial_areas"]) == 3

    landscape_default = normalize_strategy_brief({"genre": "landscape"})
    assert landscape_default["spatial_scheme"] == "back_to_front"
    assert [a["label"] for a in landscape_default["spatial_areas"]] == ["Background", "Middle Ground", "Foreground"]

    # 3. _stage_blueprint_lines(7, strategy_brief=...) maps S2 washes, S3-S5 areas, S6 accents
    bp = _stage_blueprint_lines(7, strategy_brief=brief_btf)
    assert "Foundational Oil Washes & Core Value Masses" in bp
    assert "do NOT waste Stage 3 on another global block-in" in bp
    assert "Stage 3 (`opaque_block_in`, Background Form Modeling & Brushwork)" in bp
    assert "Stage 4 (`opaque_block_in`, Middle Ground Form Modeling & Brushwork)" in bp
    assert "Stage 5 (`opaque_block_in`, Foreground Form Modeling & Brushwork)" in bp
    assert "Crisp Details, Thin-Brush Over-Strokes & Final Accents" in bp

    # 4. Phase 2 peel prompts enforce exact regional isolation across S6->S5->S4->S3->S2
    peel_map: dict[int, str] = {}

    def make_handler(stage_idx: int):
        def _h(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode("utf-8"))
            peel_map[stage_idx] = body["contents"][0]["parts"][0]["text"]
            padded, _ = pad_to_native_aspect(painting)
            b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
            return httpx.Response(
                200,
                json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
            )

        return _h

    for idx in (5, 4, 3, 2):
        peel_painting_stage_vlm(
            painting,
            f"Regional peel step targeting Stage {idx}.",
            ground_hex="#C99A6E",
            api_key="test-key",
            target_stage_index=idx,
            total_stages=7,
            strategy_brief=brief_btf,
            transport=httpx.MockTransport(make_handler(idx)),
        )

    assert "Peel Final Crisp Details, Thin Overlays & Topmost Dark/Light Accents" in peel_map[5]
    assert "NO SEPARATE THIN-BRUSH OVER-STROKES TO DELETE" in peel_map[5]
    assert "ACTIVE REGION TO SIMPLIFY TO SOFT-EDGED FOUNDATIONAL OIL WASHES" in peel_map[4]
    assert "Area 3 (Foreground)" in peel_map[4]
    assert "Area 1 (Background" in peel_map[4] and "Area 2 (Middle Ground" in peel_map[4]
    assert "ACTIVE REGION TO SIMPLIFY TO SOFT-EDGED FOUNDATIONAL OIL WASHES" in peel_map[3]
    assert "Area 2 (Middle Ground)" in peel_map[3]
    assert "FROZEN MODELED REGION" in peel_map[3]
    assert "FROZEN WASH REGION" in peel_map[3]
    assert "Area 1" not in peel_map[2]
    assert "Area 2" not in peel_map[2]
    assert "Area 3" not in peel_map[2]
    assert "STRICTLY SUBTRACTIVE ONLY" in peel_map[2]
    assert "CRITICAL STAGE 2 STRUCTURAL LOCK" in peel_map[2]


def test_no_unnecessary_colour_changes_across_all_phases():
    from backend.layer_simulator_engine import (
        _make_bridge_stage,
        _stage_blueprint_lines,
        analyze_painting_brief_vlm,
    )

    painting = _make_synthetic_painting(240, 180)
    phase0_prompts: list[str] = []

    def p0_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        phase0_prompts.append(body["contents"][0]["parts"][0]["text"])
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "genre": "landscape",
                                            "spatial_scheme": "back_to_front",
                                            "spatial_areas": [
                                                {"label": "Background", "zone_elements": "Sky and distant trees"},
                                                {"label": "Middle Ground", "zone_elements": "River, canoe, and banks"},
                                                {"label": "Foreground", "zone_elements": "Warm yellow-green land bank"},
                                            ],
                                            "subject_summary": "River painting with warm yellow-green land.",
                                            "stage_strategy_rules": {
                                                "stage_2_blockin": "Hold exact true local hues across all 3 areas.",
                                                "stage_3_planes": "Simplify Background only; keep land/water 100% colour-identical.",
                                                "stage_4_modeling": "Simplify Middle Ground only; freeze Background and Foreground colours.",
                                                "stage_5_details": "Simplify Foreground only; freeze Background and Middle Ground colours.",
                                                "stage_6_accents": "Subtract final pinpoint highlights only.",
                                            },
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    brief = analyze_painting_brief_vlm(
        painting,
        api_key="test-key",
        transport=httpx.MockTransport(p0_handler),
    )
    assert "NEVER make unnecessary colour changes" in phase0_prompts[0]

    bp7 = _stage_blueprint_lines(7, strategy_brief=brief)
    assert "NO unnecessary colour changes" in bp7
    assert "100% untouched and colour-identical" in bp7
    for idx in (0, 1, 2):
        assert "colour-identical" in _make_bridge_stage(3 + idx, idx)["reverse_peel_prompt"]

    planner_prompts: list[str] = []

    def planner_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        planner_prompts.append(body["contents"][0]["parts"][0]["text"])
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "artist_summary": "Colour locked plan.",
                                            "ground": {"name": "Raw Sienna", "hex": "#C99A6E"},
                                            "stages": [{"stage_index": i, "title": f"Stage {i}"} for i in range(7)],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    analyze_painting_layers_vlm(
        painting,
        api_key="test-key",
        target_stages=7,
        strategy_brief=brief,
        transport=httpx.MockTransport(planner_handler),
    )
    assert "NO UNNECESSARY COLOUR CHANGES" in planner_prompts[0]
    assert "100% colour-identical" in planner_prompts[0]

    peel_map: dict[int, str] = {}

    def make_handler(stage_idx: int):
        def _h(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode("utf-8"))
            peel_map[stage_idx] = body["contents"][0]["parts"][0]["text"]
            padded, _ = pad_to_native_aspect(painting)
            b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
            return httpx.Response(
                200,
                json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
            )

        return _h

    for idx in (2, 3, 4, 5):
        peel_painting_stage_vlm(
            painting,
            f"Peel step targeting Stage {idx}.",
            ground_hex="#C99A6E",
            api_key="test-key",
            target_stage_index=idx,
            total_stages=7,
            strategy_brief=brief,
            transport=httpx.MockTransport(make_handler(idx)),
        )
        assert "NO UNNECESSARY COLOUR CHANGES" in peel_map[idx]
        if idx >= 3:
            assert "100% PIXEL- AND COLOUR-IDENTICAL" in peel_map[idx]

    assert "do NOT shift, mute, darken, cool, warm, or re-tint the colour of land, water, figures" in peel_map[2]
    assert "so the entire canvas is now a unified" not in peel_map[2]


def test_mobile_hold_to_peek_buttons_prevent_text_selection_across_pages():
    import re

    css = (REPO_ROOT / "styles.css").read_text(encoding="utf-8")

    # Shared .btn and .ld-stage-bar rules block mobile selection/callouts
    for selector in (r"\.btn\s*\{[^}]+\}", r"\.ld-stage-bar\s*\{[^}]+\}"):
        m = re.search(selector, css)
        assert m, f"Missing CSS rule for {selector}"
        block = m.group(0)
        assert "user-select: none" in block
        assert "-webkit-user-select: none" in block
        assert "-webkit-touch-callout: none" in block

    # Explicit hold-to-peek rule covers all 3 pages' peek buttons
    peek_rule_m = re.search(r"#ld-btn-peek-orig[\s\S]*?\}", css)
    assert peek_rule_m, "Missing explicit hold-to-peek CSS rule"
    peek_block = peek_rule_m.group(0)
    for token in (
        "#ld-btn-peek-orig",
        "#pbn-btn-peek-orig",
        "#ls-btn-peek-final",
        "touch-action: none",
        "-webkit-user-select: none",
        "user-select: none",
        "-webkit-touch-callout: none",
    ):
        assert token in peek_block, f"Missing {token!r} in peek CSS rule"

    # Each controller wires non-passive touchstart, contextmenu, selectstart, and setPointerCapture
    for rel_path, btn_ref in (
        ("src/lineDrawing.js", "dom.btnPeekOrig"),
        ("src/paintByNumbers.js", "dom.btnPeekOrig"),
        ("src/layerSimulator.js", "dom.btnPeekFinal"),
    ):
        src = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
        assert f"{btn_ref}.setPointerCapture" in src, f"Missing setPointerCapture in {rel_path}"
        assert "passive: false" in src and "'touchstart'" in src, f"Missing non-passive touchstart in {rel_path}"
        assert f"{btn_ref}.addEventListener('contextmenu'" in src, f"Missing contextmenu guard in {rel_path}"
        assert f"{btn_ref}.addEventListener('selectstart'" in src, f"Missing selectstart guard in {rel_path}"


def test_perforated_overlays_normalization_and_eval_cv_metrics(tmp_path):
    from backend.layer_sim_eval import CORPUS_CASES, compute_progression_cv_metrics, save_eval_artifacts
    from backend.layer_simulator_engine import normalize_strategy_brief

    brief = normalize_strategy_brief(
        {
            "genre": "landscape",
            "perforated_or_dabbed_overlays": ["Sparse green leaf dabs over bright blue sky", "  ", "Water-lily dabs"],
        }
    )
    assert brief["perforated_or_dabbed_overlays"] == [
        "Sparse green leaf dabs over bright blue sky",
        "Water-lily dabs",
    ]
    assert normalize_strategy_brief({"genre": "portrait"})["perforated_or_dabbed_overlays"] == []
    assert len(CORPUS_CASES) == 6
    for case in CORPUS_CASES:
        assert case.path.is_file(), f"Missing corpus fixture: {case.path}"

    # Verify CV metric catches a solid dark-green blob expanding over bright sky
    h, w = 120, 160
    s6 = np.full((h, w, 3), (120, 175, 232), dtype=np.uint8)
    # Scatter a few small green leaf dabs in upper half
    s6[10:40:6, 20:80:6] = (48, 92, 52)
    s6[70:, :] = (195, 180, 148)
    s2_bad = s6.copy()
    s2_bad[5:55, 10:120] = (38, 82, 42)  # solid opaque dark-green cutout over sky!
    bad_metrics = compute_progression_cv_metrics({2: s2_bad, 3: s6, 4: s6, 5: s6, 6: s6})
    assert bad_metrics["sky_occlusion_expansion_pct"] > 25.0

    # Verify CV metric catches a mere Gaussian-blur clone of S5
    s5_tex = s6.copy()
    s5_tex[12:52:4, 12:148:4] = (38, 88, 42)
    s2_blur = cv2.GaussianBlur(s5_tex, (0, 0), sigmaX=3.2, sigmaY=3.2)
    blur_metrics = compute_progression_cv_metrics({2: s2_blur, 3: s2_blur, 4: s5_tex, 5: s5_tex, 6: s5_tex})
    assert blur_metrics["is_mere_blur_of_s5"] is True

    # Clean subtractive peel exposes continuous sky -> 0% sky occlusion expansion and lower S2 detail energy
    s2_clean = np.full((h, w, 3), (120, 175, 232), dtype=np.uint8)
    s2_clean[70:, :] = (195, 180, 148)
    good_metrics = compute_progression_cv_metrics({2: s2_clean, 3: s2_clean, 4: s5_tex, 5: s5_tex, 6: s5_tex})
    assert good_metrics["sky_occlusion_expansion_pct"] == 0.0
    assert good_metrics["is_mere_blur_of_s5"] is False
    assert good_metrics["detail_energy_by_stage"][2] < good_metrics["detail_energy_by_stage"][6]
    assert 0.0 <= good_metrics["max_step_share"] <= 1.0

    sheet_path, report_path = save_eval_artifacts(
        tmp_path,
        "smoke",
        {"stages": [{"stage_index": i, "title": f"Stage {i}"} for i in range(7)]},
        {i: s2_clean for i in range(7)},
        good_metrics,
        {"overall_pass": True, "defects": []},
        {"overall_pass": True, "pacing_score": 4},
    )
    assert sheet_path.is_file() and report_path.is_file()


def test_spatial_zone_compositing_and_7stage_two_peel_pipeline(test_env, monkeypatch):
    from backend.layer_simulator_engine import (
        build_stage2_foundational_peel_prompt,
        compose_regional_stages_oklab,
    )

    h, w = 180, 240
    # Synthetic S2 (smooth washes) vs S5 (rich modeled colors) across 3 horizontal zones
    s2 = np.full((h, w, 3), (120, 140, 160), dtype=np.uint8)
    s5 = np.full((h, w, 3), (200, 100, 60), dtype=np.uint8)
    # Give S5 subtle structure so SLIC superpixels stay cleanly inside each band
    s5[:60, :] = (165, 195, 228)
    s5[60:120, :] = (118, 168, 92)
    s5[120:, :] = (204, 152, 88)

    # 1. Explicit Vision polygons
    poly_brief = {
        "genre": "landscape",
        "spatial_scheme": "back_to_front",
        "spatial_areas": [
            {"label": "Background", "zone_elements": "Sky", "polygons": [[[0, 0], [1000, 0], [1000, 333], [0, 333]]]},
            {"label": "Middle Ground", "zone_elements": "Land", "polygons": [[[0, 333], [1000, 333], [1000, 667], [0, 667]]]},
            {"label": "Foreground", "zone_elements": "Bank", "polygons": [[[0, 667], [1000, 667], [1000, 1000], [0, 1000]]]},
        ],
    }
    s3, s4, meta = compose_regional_stages_oklab(s2, s5, poly_brief)
    assert meta["source"] == "vision_polygons_slic"
    assert s3.shape == s5.shape and s4.shape == s5.shape
    # Frozen interior pixels are exact byte-identical copies of S2/S5
    assert np.array_equal(s3[10:35, :], s5[10:35, :])
    assert np.array_equal(s3[145:170, :], s2[145:170, :])
    assert np.array_equal(s4[10:35, :], s5[10:35, :])
    assert np.array_equal(s4[80:100, :], s5[80:100, :])
    assert np.array_equal(s4[145:170, :], s2[145:170, :])

    # 2. Fallback scheme prior when polygons omitted
    s3_fb, s4_fb, meta_fb = compose_regional_stages_oklab(s2, s5, {"genre": "portrait"})
    assert meta_fb["source"] == "scheme_prior_slic"
    assert meta_fb["scheme"] == "surroundings_to_focal"
    assert np.array_equal(s3_fb[0:15, 0:15], s5[0:15, 0:15])
    assert np.array_equal(s4_fb[65:85, 110:130], s2[65:85, 110:130])

    # Monotonic pixel progression distance S2 -> S3 -> S4 -> S5
    d3 = float(np.abs(s3.astype(np.float32) - s2.astype(np.float32)).mean())
    d4 = float(np.abs(s4.astype(np.float32) - s2.astype(np.float32)).mean())
    d5 = float(np.abs(s5.astype(np.float32) - s2.astype(np.float32)).mean())
    assert 0.0 < d3 < d4 < d5

    # Digit/area-number sanitizer for Stage 2 prompt
    s2_prompt = build_stage2_foundational_peel_prompt(
        [{"stage_index": i, "reverse_peel_prompt": ""} for i in range(7)],
        {
            **poly_brief,
            "perforated_or_dabbed_overlays": ["Sparse green leaf dabs over blue sky"],
            "stage_strategy_rules": {"stage_2_blockin": "Soften Area 1, Area 2, and Area 3 into Stage 2 washes."},
        },
    )
    assert "Area 1" not in s2_prompt and "Area 2" not in s2_prompt and "Area 3" not in s2_prompt
    assert "Sparse green leaf dabs over blue sky" in s2_prompt

    # 3. 7-stage render-stream executes ONLY 2 peel calls (5 and 2) and emits stage_ready for 5, 4, 3, 2, 1
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]
    user = make_user(test_env["Session"], "sub-ls-2peel", "twopeel@example.com", "TwoPeel")
    app.dependency_overrides[get_current_user] = lambda: user
    up = client.post(
        "/api/uploads/photo",
        files={"file": ("seven.jpg", _rgb_to_jpeg_bytes(s5), "image/jpeg")},
    )
    art = client.post("/api/artworks", json={"title": "Seven Stage", "image_path": up.json()["path"]})
    settings.gemini_api_key = "fake-key"

    import backend.routes.layer_plans as lp_routes

    def fake_analyze_7(rgb, **kwargs):
        raw = {
            "artist_summary": "7-stage 2-peel test.",
            "ground": {"name": "Raw Sienna", "hex": "#C99A6E"},
            "stages": [{"stage_index": i, "title": f"Stage {i}"} for i in range(7)],
        }
        norm = normalize_plan_payload(raw, target_stages=7)
        norm["strategy_brief"] = poly_brief
        return norm

    peel_targets: list[int] = []

    def fake_peel_7(src_rgb, prompt, **kwargs):
        t_idx = kwargs.get("target_stage_index")
        peel_targets.append(t_idx)
        return (s2.copy() if t_idx == 2 else src_rgb.copy()), {
            "aspect_ratio": "4:3",
            "model": "mock-img",
            "attempts": 1,
            "alignment": {"applied": True, "dx": 0.0, "dy": 0.0, "cc": 1.0},
            "timings_ms": {"total": 25},
        }

    monkeypatch.setattr(lp_routes, "analyze_painting_layers_vlm", fake_analyze_7)
    monkeypatch.setattr(lp_routes, "peel_painting_stage_vlm", fake_peel_7)

    plan_res = client.post(
        f"/api/artworks/{art.json()['id']}/layer-plans/analyze",
        json={"quality_tier": "pro", "target_stages": 7},
    )
    assert plan_res.status_code == 201
    plan_id = plan_res.json()["id"]

    stream = client.post(f"/api/layer-plans/{plan_id}/render-stream")
    assert stream.status_code == 200
    events = [json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")]
    ready_indices = [ev["stage_index"] for ev in events if ev.get("event") == "stage_ready"]
    assert peel_targets == [5, 2]
    assert ready_indices == [5, 4, 3, 2, 1]
    assert events[-1]["event"] == "complete"


def test_chromatic_mass_hue_lock_and_deterministic_fallbacks():
    from backend.layer_simulator_engine import (
        _deterministic_stage2_oil_wash_oklab,
        _deterministic_stage5_accent_peel_oklab,
        _sobel_mean,
        preserve_coherent_chromatic_masses_oklab,
    )

    h, w = 160, 200
    src = np.full((h, w, 3), (115, 175, 235), dtype=np.uint8)
    # Coherent 28x28 bright red café chair mass
    src[90:118, 25:53] = (215, 48, 38)
    # Bright orange canoe with a small dark low-chroma paddler silhouette inside (must NOT absorb orange!)
    src[110:128, 100:152] = (232, 118, 32)
    src[112:120, 122:128] = (34, 30, 28)
    # Tiny scattered green foliage dab over sky
    src[20:26, 120:126] = (48, 108, 52)

    peeled = src.copy()
    # Coherent red chair drifted to muddy olive-brown at similar lightness
    peeled[90:118, 25:53] = (128, 122, 72)
    # Canoe drifted dull brown while dark paddler stayed dark neutral
    peeled[110:128, 100:152] = (118, 112, 86)
    peeled[112:120, 122:128] = (34, 30, 28)
    # Green foliage dab subtracted cleanly to expose continuous bright blue sky
    peeled[20:26, 120:126] = (115, 175, 235)

    locked = preserve_coherent_chromatic_masses_oklab(peeled, src)
    chair_mean = locked[98:110, 33:45].mean(axis=(0, 1))
    assert chair_mean[0] > chair_mean[1] + 45.0, f"Expected red chair hue restored, got {chair_mean}"
    paddler_mean = locked[113:119, 123:127].mean(axis=(0, 1))
    assert paddler_mean[0] < 60.0 and abs(paddler_mean[0] - paddler_mean[2]) < 20.0, (
        f"Expected dark paddler to stay neutral without orange bleed, got {paddler_mean}"
    )
    sky_patch = locked[20:26, 120:126].mean(axis=(0, 1))
    assert sky_patch[2] > sky_patch[1] + 35.0, f"Expected continuous blue sky kept, got {sky_patch}"

    # Deterministic fallbacks preserve shape/dtype and reduce Sobel detail monotonically on real oil brushwork
    with Image.open(REPO_ROOT / "assets" / "demos" / "layer_sim" / "stage_3_finished.jpg") as im:
        textured = np.array(im.convert("RGB"), dtype=np.uint8)
    s5_fb = _deterministic_stage5_accent_peel_oklab(textured)
    s2_fb = _deterministic_stage2_oil_wash_oklab(textured)
    assert s5_fb.shape == textured.shape and s5_fb.dtype == np.uint8
    assert s2_fb.shape == textured.shape and s2_fb.dtype == np.uint8
    assert _sobel_mean(s2_fb) < _sobel_mean(s5_fb) < _sobel_mean(textured)


def test_thin_brush_overlay_crops_open_mesh_chroma_gate_and_stage2_acceptance():
    from backend.layer_simulator_engine import (
        extract_thin_overlay_crops,
        normalize_strategy_brief,
        preserve_coherent_chromatic_masses_oklab,
        should_accept_stage2_peel,
    )

    # 1. Structured thin_brush_overlays normalization + backward-compat true_thin_overlays
    brief = normalize_strategy_brief(
        {
            "genre": "figure",
            "thin_brush_overlays": [
                {
                    "description": "Open red diamond fishing-net mesh",
                    "underlying_surface": "white and olive trousers, green chair legs, sandy ground",
                    "box_2d": [450, 320, 960, 840],
                },
                {
                    "description": "Oversized box ignored for crop",
                    "underlying_surface": "whole canvas",
                    "box_2d": [0, 0, 990, 990],
                },
            ],
        }
    )
    assert len(brief["thin_overlay_regions"]) == 2
    assert brief["thin_overlay_regions"][0]["box_2d"] == [450, 320, 960, 840]
    assert "Open red diamond fishing-net mesh" in brief["true_thin_overlays"][0]
    assert "white and olive trousers" in brief["true_thin_overlays"][0]
    # Re-normalizing an already-normalized brief must NOT duplicate thin_overlay_regions or true_thin_overlays
    renorm = normalize_strategy_brief(brief)
    assert len(renorm["thin_overlay_regions"]) == len(brief["thin_overlay_regions"])
    assert len(renorm["true_thin_overlays"]) == len(brief["true_thin_overlays"])
    # Portrait hair wisps must never be scheduled for erasure, and dict items in perforated_or_dabbed_overlays unpack cleanly
    p_guard = normalize_strategy_brief(
        {
            "genre": "portrait",
            "perforated_or_dabbed_overlays": [{"description": "Sparse leaf dabs", "underlying_surface": "blue sky"}],
            "thin_brush_overlays": [{"description": "Fine grey hair wisps over forehead", "box_2d": [100, 280, 350, 720]}],
        }
    )
    assert p_guard["true_thin_overlays"] == []
    assert p_guard["perforated_or_dabbed_overlays"] == ["Sparse leaf dabs (over blue sky)"]

    # 2. Crop extractor returns zoomed JPEG only for non-full-canvas valid boxes
    painting = _make_synthetic_painting(320, 240)
    crops = extract_thin_overlay_crops(painting, brief, max_crops=3)
    assert len(crops) == 1
    assert crops[0]["description"] == "Open red diamond fishing-net mesh"
    assert len(crops[0]["b64_jpeg"]) > 200

    # 3. peel_painting_stage_vlm attaches crop inlineData BEFORE final full-canvas inlineData, keeping parts[0] text
    captured_parts: list[list[dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_parts.append(body["contents"][0]["parts"])
        padded, _ = pad_to_native_aspect(painting)
        b64 = base64.b64encode(_rgb_to_jpeg_bytes(padded)).decode("ascii")
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/jpeg", "data": b64}}]}}]},
        )

    peel_painting_stage_vlm(
        painting,
        "Subtract the fine red fishing-net lines over trousers and ground.",
        ground_hex="#C99A6E",
        api_key="test-key",
        target_stage_index=5,
        total_stages=7,
        strategy_brief=brief,
        transport=httpx.MockTransport(handler),
    )
    assert len(captured_parts) == 1
    parts = captured_parts[0]
    assert "text" in parts[0] and "SURGICAL LAYER REMOVAL INSTRUCTION" in parts[0]["text"]
    inline_indices = [i for i, p in enumerate(parts) if "inlineData" in p]
    assert len(inline_indices) == 2  # [crop_image, full_canvas_image]
    assert inline_indices[-1] == len(parts) - 1
    assert "ZOOMED DETAIL REFERENCE CROP #1" in parts[inline_indices[0] - 1]["text"]
    assert "PRIMARY FULL-CANVAS PAINTING" in parts[inline_indices[-1] - 1]["text"]

    # 4. Morphological opening in chroma lock must NOT restore a removed 2px red fishing-net lattice,
    #    while still restoring solid 28x28 red chairs.
    h, w = 220, 280
    src = np.full((h, w, 3), (225, 222, 215), dtype=np.uint8)
    # Draw connected 2px red criss-cross lattice mesh over right half
    for offset in range(-120, 180, 14):
        cv2.line(src, (130, 80 + offset), (260, 20 + offset), (220, 38, 32), 2)
        cv2.line(src, (130, 20 + offset), (260, 80 + offset), (220, 38, 32), 2)
    # Solid 32x32 bright red chair on left half
    src[110:142, 30:62] = (218, 42, 34)

    peeled = np.full((h, w, 3), (225, 222, 215), dtype=np.uint8)
    # Chair drifted muddy olive-brown while net lattice was cleanly subtracted back to white/sand
    peeled[110:142, 30:62] = (128, 122, 74)
    locked = preserve_coherent_chromatic_masses_oklab(peeled, src)
    chair_mean = locked[118:134, 38:54].mean(axis=(0, 1))
    assert chair_mean[0] > chair_mean[1] + 40.0, f"Expected solid red chair restored, got {chair_mean}"
    net_region_diff = np.abs(locked[80:160, 150:240].astype(np.float32) - peeled[80:160, 150:240].astype(np.float32)).max()
    assert net_region_diff < 2.0, f"Removed thin red net lattice must NOT be restored by chroma lock, got diff={net_region_diff}"

    # 5. Stage 2 acceptance accepts legitimate large-canopy subtraction (cc=0.21, dE=0.16, sky_occ=0.9%)
    ok, accept_over_fb = should_accept_stage2_peel(
        {"applied": True, "cc": 0.2118},
        0.1563,
        0.86,
        has_overlays=True,
    )
    assert ok is True and accept_over_fb is True
    # Rejects catastrophic unaligned warp or massive sky darkening
    bad_ok, bad_fb = should_accept_stage2_peel(
        {"applied": False, "cc": 0.05},
        0.42,
        24.0,
        has_overlays=True,
    )
    assert bad_ok is False and bad_fb is False






