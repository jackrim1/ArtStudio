"""Tests for server-side background jobs across all Art Studio features."""

from __future__ import annotations

import io
import threading
import time
from typing import Any

import cv2
import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from backend.auth import get_current_user, get_optional_user
from backend.background_jobs import compute_job_manager
from backend.layer_jobs import job_manager as layer_job_manager
from backend.layer_jobs import reap_stale_rendering_plans
from backend.models import MixerConfig, MixerSession, PaintingLayerPlan
from backend.routes import layer_plans as layer_plans_mod
from backend.routes import line_drawings as line_drawings_mod
from backend.routes import paint_by_numbers as pbn_mod
from tests.conftest import make_user


def _make_png_bytes(w: int = 128, h: int = 96) -> bytes:
    img = np.full((h, w, 3), (145, 165, 195), dtype=np.uint8)
    cv2.rectangle(img, (10, 20), (60, 80), (210, 90, 65), -1)
    buf = io.BytesIO()
    Image.fromarray(img).save(buf, format="PNG")
    return buf.getvalue()


def _make_jpg_bytes(w: int = 160, h: int = 120) -> bytes:
    img = np.full((h, w, 3), (150, 168, 190), dtype=np.uint8)
    cv2.rectangle(img, (18, 24), (78, 96), (220, 140, 90), -1)
    cv2.rectangle(img, (92, 34), (142, 102), (62, 104, 138), -1)
    buf = io.BytesIO()
    Image.fromarray(img).save(buf, format="JPEG", quality=90)
    return buf.getvalue()


def _fake_analyze_result() -> dict[str, Any]:
    return {
        "artist_summary": "Seven-stage oil progression.",
        "ground": {"name": "Warm Linen", "hex": "#C99A6E", "visible_evidence": "Warm undertones"},
        "strategy_brief": {
            "genre": "streetscape",
            "spatial_scheme": "back_to_front",
            "subject_summary": "Two buildings.",
            "spatial_areas": [
                {"label": "Background", "zone_elements": "Sky"},
                {"label": "Middle Ground", "zone_elements": "Facades"},
                {"label": "Foreground", "zone_elements": "Ground"},
            ],
            "integral_elements_keep_intact": ["Buildings"],
            "true_thin_overlays": ["Wires"],
            "peel_do_not_invent": ["Never add cars"],
        },
        "stages": [
            {
                "stage_index": i,
                "key": f"s{i}",
                "title": f"Stage {i}",
                "session": "Session 1",
                "drying_before": "wet_on_wet",
                "technique": "underdrawing_wash" if i == 1 else "opaque_block_in",
                "brush_suggestion": "#6 flat",
                "line_drawing_aid": {"recommended": i == 1, "opacity_pct": 40, "note": ""},
                "palette_mixes": [],
                "artist_notes": f"Notes {i}",
                "reverse_peel_prompt": "" if i < 3 else f"Subtract pass {i}",
            }
            for i in range(7)
        ],
        "meta": {"model": "fake-planner", "elapsed_ms": 12},
    }


def _upload_artwork(client: TestClient) -> dict[str, Any]:
    up = client.post(
        "/api/uploads/photo",
        files={"file": ("art.jpg", _make_jpg_bytes(), "image/jpeg")},
    )
    assert up.status_code == 201, up.text
    created = client.post(
        "/api/artworks",
        json={"title": "Harbour Test", "image_path": up.json()["path"]},
    )
    assert created.status_code == 201, created.text
    return created.json()


def _wait_until(predicate, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.05)
    raise AssertionError("Timed out waiting for condition.")


def test_guest_jobs_list_returns_200_empty(test_env):
    client = test_env["client"]
    res = client.get("/api/jobs")
    assert res.status_code == 200
    assert res.json() == {"jobs": []}


def test_line_drawing_job_guest_upload_source_path_and_isolation(test_env, monkeypatch):
    client = test_env["client"]
    png_bytes = _make_png_bytes()

    class _FakeEngine:
        def generate(self, raw: bytes, **kwargs: Any):
            on_progress = kwargs.get("on_progress")
            if on_progress:
                on_progress(45, "Tracing edges…")
            time.sleep(0.08)
            return png_bytes, {"cache_hit": False, "used_mask": False, "box_count": 0}

    monkeypatch.setattr(line_drawings_mod, "get_line_drawing_engine", lambda _dir: _FakeEngine())

    # 1) Guest file upload
    start = client.post(
        "/api/line-drawing/jobs?edge_threshold=80&feature_focus=40&title=Guest+Lines",
        files={"file": ("ref.png", png_bytes, "image/png")},
    )
    assert start.status_code == 202, start.text
    job_id = start.json()["job_id"]
    assert start.json()["kind"] == "line_drawing"

    _wait_until(lambda: not client.get(f"/api/jobs/{job_id}").json()["active"])
    status_snap = client.get(f"/api/jobs/{job_id}").json()
    assert status_snap["status"] == "ready"
    res = client.get(f"/api/jobs/{job_id}/result")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("image/png")
    assert res.headers["x-line-drawing-engine"] == "onnx-cpu"
    assert res.content == png_bytes

    # 2) Bundled asset source_path without uploading file bytes
    start_asset = client.post(
        "/api/line-drawing/jobs?edge_threshold=70&feature_focus=30",
        data={"source_path": "./assets/styles/london-winter-sun.jpg"},
    )
    assert start_asset.status_code == 202, start_asset.text
    asset_job_id = start_asset.json()["job_id"]
    _wait_until(lambda: not client.get(f"/api/jobs/{asset_job_id}").json()["active"])
    assert client.get(f"/api/jobs/{asset_job_id}/result").status_code == 200

    # 3) Different guest/client cannot inspect or fetch result (404)
    other_client = TestClient(test_env["app"])
    assert other_client.get(f"/api/jobs/{job_id}").status_code == 404
    assert other_client.get(f"/api/jobs/{job_id}/result").status_code == 404


def test_pbn_job_guest_and_source_path(test_env, monkeypatch):
    client = test_env["client"]

    def _fake_pbn(raw: bytes, **kwargs: Any):
        on_progress = kwargs.get("on_progress")
        if on_progress:
            on_progress(50, "Clustering colours…")
        time.sleep(0.06)
        return {"ok_payload": True}

    monkeypatch.setattr(pbn_mod, "generate_paint_by_numbers", _fake_pbn)
    monkeypatch.setattr(
        pbn_mod,
        "serialize_pbn_result",
        lambda _r: {"width": 100, "height": 80, "region_count": 3, "palette": [], "regions": []},
    )

    start = client.post(
        "/api/paint-by-numbers/jobs?num_colors=8&simplicity=50&title=Guest+PBN",
        data={"source_path": "./assets/styles/london-winter-sun.jpg"},
    )
    assert start.status_code == 202, start.text
    job_id = start.json()["job_id"]
    _wait_until(lambda: not client.get(f"/api/jobs/{job_id}").json()["active"])
    result = client.get(f"/api/jobs/{job_id}/result")
    assert result.status_code == 200
    assert result.json()["region_count"] == 3


def test_layer_analyze_survives_disconnect_auto_render_and_quota(test_env, monkeypatch):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]
    settings.gemini_api_key = "test-key-offline"
    settings.layer_sim_daily_limit = 5

    SessionLocal = test_env["Session"]
    user = make_user(SessionLocal, "sub-bg-1", "bg1@example.com", "BG User")
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_optional_user] = lambda: user

    artwork = _upload_artwork(client)

    started_evt = threading.Event()
    release_evt = threading.Event()

    def _fake_analyze(rgb, **kwargs):
        started_evt.set()
        release_evt.wait(timeout=5.0)
        on_progress = kwargs.get("on_progress")
        if on_progress:
            on_progress({"event": "analyzing", "label": "Inspecting strokes", "progress_pct": 55})
        return _fake_analyze_result()

    def _fake_peel(rgb, prompt, **kwargs):
        time.sleep(0.03)
        return np.clip(rgb.astype(np.int16) - 6, 0, 255).astype(np.uint8), {"model": "fake-img", "timings_ms": {"total": 20}}

    monkeypatch.setattr(layer_plans_mod, "analyze_painting_layers_vlm", _fake_analyze)
    monkeypatch.setattr(layer_plans_mod, "peel_painting_stage_vlm", _fake_peel)

    # Start analyze-job with auto_render=True
    start = client.post(
        f"/api/artworks/{artwork['id']}/layer-plans/analyze-job",
        json={"quality_tier": "standard", "target_stages": 7, "auto_render": True},
    )
    assert start.status_code == 202, start.text
    plan_id = start.json()["plan"]["id"]
    assert start.json()["plan"]["status"] == "analyzing"
    assert start.json()["job"]["active"] is True

    # Ensure it appears in unified /api/jobs
    active_list = client.get("/api/jobs").json()["jobs"]
    assert any(j["job_id"] == f"layer-{plan_id}" and j["active"] for j in active_list)

    # Verify job started and does NOT cancel if caller never attaches/disconnects
    assert started_evt.wait(timeout=3.0)
    release_evt.set()

    _wait_until(lambda: not client.get(f"/api/layer-plans/{plan_id}/job").json()["job"]["active"])
    snap = client.get(f"/api/layer-plans/{plan_id}/job").json()
    assert snap["plan"]["status"] == "ready"
    assert all(s.get("image_path") for s in snap["plan"]["stages_json"])

    # Re-attaching to job-stream on finished plan emits a single terminal complete event
    with client.stream("GET", f"/api/layer-plans/{plan_id}/job-stream") as sse:
        assert sse.status_code == 200
        body = "".join(sse.iter_text())
        assert '"event": "complete"' in body

    # Trigger repeel-job on Stage 5
    rp = client.post(
        f"/api/layer-plans/{plan_id}/stages/5/repeel-job",
        json={"reverse_peel_prompt": "Remove fine highlights", "quality_tier": "standard", "cascade": False},
    )
    assert rp.status_code == 202, rp.text
    _wait_until(lambda: not client.get(f"/api/layer-plans/{plan_id}/job").json()["job"]["active"])
    assert client.get(f"/api/layer-plans/{plan_id}/job").json()["plan"]["status"] == "ready"

    # analysis_failed row does NOT count toward daily limit
    with SessionLocal() as db:
        db.add(
            PaintingLayerPlan(
                user_id=user.id,
                artwork_id=artwork["id"],
                title="Failed Try",
                status="analysis_failed",
                quality_tier="standard",
                stages_json=[],
            )
        )
        db.commit()
        count = layer_plans_mod._check_daily_limit(user, db, settings, allow_existing=True)
        assert count is None  # did not raise; excluded from quota

    # Verify analyze-stream also returns complete cleanly (and survives background execution)
    def _quick_analyze(rgb, **kwargs):
        return _fake_analyze_result()

    monkeypatch.setattr(layer_plans_mod, "analyze_painting_layers_vlm", _quick_analyze)
    with client.stream(
        "POST",
        f"/api/artworks/{artwork['id']}/layer-plans/analyze-stream",
        json={"quality_tier": "standard", "target_stages": 7, "auto_render": False},
    ) as sse:
        assert sse.status_code == 200
        text = "".join(sse.iter_text())
        assert '"event": "complete"' in text

    app.dependency_overrides.pop(get_current_user, None)
    app.dependency_overrides.pop(get_optional_user, None)


def test_mixer_background_dispense_and_abort(test_env):
    app = test_env["app"]
    client = test_env["client"]
    SessionLocal = test_env["Session"]
    user = make_user(SessionLocal, "sub-mx-bg", "mxbg@example.com", "MX BG User")
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_optional_user] = lambda: user

    # Arm shed first & speed up simulator slightly
    client.patch("/api/mixer/config", json={"speed_multiplier": 8.0})
    arm = client.post("/api/mixer/hardware/arm")
    assert arm.status_code == 200

    # Background dispense completes asynchronously
    started = client.post(
        "/api/mixer/sessions",
        json={
            "target_hex": "#C89275",
            "volume_ml": 1.0,
            "dispense_mode": "remote_tray",
            "auto_dispense": True,
            "background": True,
        },
    )
    assert started.status_code == 201, started.text
    job_id = started.json()["job"]["job_id"]
    _wait_until(lambda: not client.get(f"/api/jobs/{job_id}").json()["active"], timeout=10.0)
    result = client.get(f"/api/jobs/{job_id}/result")
    assert result.status_code == 200
    assert result.json()["session"]["status"] == "waiting_on_palette"

    # Slow simulator dispense stops promptly on Emergency Stop (/api/mixer/hardware/abort)
    client.patch("/api/mixer/config", json={"speed_multiplier": 0.5})
    assert client.post("/api/mixer/hardware/arm").status_code == 200
    slow = client.post(
        "/api/mixer/sessions",
        json={
            "target_hex": "#586238",
            "volume_ml": 1.5,
            "dispense_mode": "remote_tray",
            "auto_dispense": True,
            "background": True,
        },
    )
    assert slow.status_code == 201
    slow_job_id = slow.json()["job"]["job_id"]
    time.sleep(0.1)
    assert client.post("/api/mixer/hardware/abort").status_code == 200
    _wait_until(lambda: not client.get(f"/api/jobs/{slow_job_id}").json()["active"], timeout=5.0)
    assert client.get(f"/api/mixer/bootstrap").json()["config"]["shed_armed_state"] == "disarmed"

    app.dependency_overrides.pop(get_current_user, None)
    app.dependency_overrides.pop(get_optional_user, None)


def test_reaper_cleans_orphaned_layer_and_mixer_rows(test_env):
    SessionLocal = test_env["Session"]
    user = make_user(SessionLocal, "sub-reap", "reap@example.com", "Reap User")
    with SessionLocal() as db:
        from backend.models import Artwork

        art = Artwork(user_id=user.id, title="Reap Art", image_path="/api/media/uploads/x.jpg")
        db.add(art)
        db.flush()

        p_an = PaintingLayerPlan(user_id=user.id, artwork_id=art.id, title="A", status="analyzing", stages_json=[])
        p_re = PaintingLayerPlan(user_id=user.id, artwork_id=art.id, title="R", status="rendering", stages_json=[{"stage_index": 0}])
        p_rp = PaintingLayerPlan(user_id=user.id, artwork_id=art.id, title="P", status="repeeling", stages_json=[{"stage_index": 0}])
        cfg = MixerConfig(user_id=user.id, adapter_type="simulator", shed_armed_state="dispensing")
        ms = MixerSession(
            user_id=user.id,
            target_hex="#C89275",
            requested_volume_ml=1.0,
            predicted_hex="#C89275",
            status="dispensing",
            items_json=[],
        )
        db.add_all([p_an, p_re, p_rp, cfg, ms])
        db.commit()
        ids = (p_an.id, p_re.id, p_rp.id, ms.id, cfg.id)
        bind_engine = db.get_bind()

    reap_stale_rendering_plans(bind_engine)

    with SessionLocal() as db:
        assert db.get(PaintingLayerPlan, ids[0]).status == "analysis_failed"
        assert db.get(PaintingLayerPlan, ids[1]).status == "failed"
        assert db.get(PaintingLayerPlan, ids[2]).status == "failed"
        assert db.get(MixerSession, ids[3]).status == "faulted"
        assert db.get(MixerConfig, ids[4]).shed_armed_state == "fault"
