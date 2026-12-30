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
    pad_to_native_aspect,
    peel_painting_stage_vlm,
    render_toned_linen_ground,
    unpad_to_original,
)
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


def test_public_demo_and_status_endpoints(test_env):
    client = test_env["client"]

    st = client.get("/api/layer-plans/status")
    assert st.status_code == 200
    assert st.json()["demo_slug"] == "london-sunset-terrace"

    demo = client.get("/api/layer-plans/demo")
    assert demo.status_code == 200
    payload = demo.json()
    assert payload["is_demo"] is True
    assert len(payload["stages_json"]) == 4

    for stage in payload["stages_json"]:
        rel = stage["image_path"].lstrip("./")
        asset_path = REPO_ROOT / rel
        assert asset_path.is_file(), f"Missing demo asset: {asset_path}"
        with Image.open(asset_path) as im:
            assert im.size == (734, 528), f"Unexpected demo image dims for {rel}: {im.size}"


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
    stage2_old = rendered_plan["stages_json"][2]["image_path"]
    assert stage1_old.startswith("/api/media/layer_plans/")
    assert stage2_old.startswith("/api/media/layer_plans/")

    # Single-stage re-peel replaces file and removes superseded file
    repeel_res = client.post(
        f"/api/layer-plans/{plan_id}/stages/2/repeel",
        json={"reverse_peel_prompt": "Remove twigs only", "cascade": False},
    )
    assert repeel_res.status_code == 200
    stage2_new = repeel_res.json()["stages_json"][2]["image_path"]
    assert stage2_new != stage2_old
    assert not (settings.layer_plans_dir / str(alice.id) / Path(stage2_old).name).exists()

    # Cross-user isolation: Bob gets 404 on plan & media
    app.dependency_overrides[get_current_user] = lambda: bob
    assert client.get(f"/api/layer-plans/{plan_id}").status_code == 404
    assert client.get(f"/api/artworks/{artwork_id}/layer-plans").status_code == 404
    assert client.get(stage2_new).status_code == 404
    assert client.delete(f"/api/layer-plans/{plan_id}").status_code == 404

    # Alice deletes plan -> files removed from disk
    app.dependency_overrides[get_current_user] = lambda: alice
    del_res = client.delete(f"/api/layer-plans/{plan_id}")
    assert del_res.status_code == 204
    for url in (new_stage0_url, stage1_old, stage2_new):
        assert not (settings.layer_plans_dir / str(alice.id) / Path(url).name).exists()
