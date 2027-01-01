"""Tests for Option 1 Share Sheet quick-ingest endpoints & personal ingest tokens."""

from __future__ import annotations

import hashlib
import io
import time
from typing import Any

import cv2
import numpy as np
from PIL import Image

from backend.auth import get_current_user, get_optional_user
from backend.models import Artwork, User
from backend.routes import ingest as ingest_mod
from backend.routes import layer_plans as layer_plans_mod
from tests.conftest import make_user


def _make_png_bytes(w: int = 160, h: int = 120) -> bytes:
    img = np.full((h, w, 3), (140, 165, 195), dtype=np.uint8)
    cv2.rectangle(img, (20, 20), (110, 95), (210, 92, 60), -1)
    buf = io.BytesIO()
    Image.fromarray(img).save(buf, format="PNG")
    return buf.getvalue()


def _make_bmp_bytes(w: int = 120, h: int = 90) -> bytes:
    img = np.full((h, w, 3), (120, 148, 172), dtype=np.uint8)
    cv2.rectangle(img, (15, 15), (90, 70), (225, 165, 95), -1)
    buf = io.BytesIO()
    Image.fromarray(img).save(buf, format="BMP")
    return buf.getvalue()


def _fake_analyze_result() -> dict[str, Any]:
    return {
        "artist_summary": "Seven-stage progression.",
        "ground": {"name": "Warm Linen", "hex": "#C99A6E", "visible_evidence": "Warm undertones"},
        "strategy_brief": {
            "genre": "seascape",
            "spatial_scheme": "back_to_front",
            "subject_summary": "Harbour boats.",
            "spatial_areas": [
                {"label": "Background", "zone_elements": "Sky"},
                {"label": "Middle Ground", "zone_elements": "Boats"},
                {"label": "Foreground", "zone_elements": "Water"},
            ],
            "integral_elements_keep_intact": ["Boats"],
            "true_thin_overlays": [],
            "peel_do_not_invent": ["Never invent people"],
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
                "reverse_peel_prompt": "" if i < 3 else f"Subtract {i}",
            }
            for i in range(7)
        ],
        "meta": {"model": "fake-planner", "elapsed_ms": 10},
    }


def _wait_until(predicate, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.05)
    raise AssertionError("Timed out waiting for condition.")


def test_ingest_token_lifecycle_hashed_and_rotation(test_env):
    app = test_env["app"]
    client = test_env["client"]
    Session = test_env["Session"]
    user = make_user(Session, "sub-ing-1", "ing1@example.com", "Ingest User")

    # Signed out rejected
    assert client.get("/api/ingest/token").status_code == 401
    assert client.post("/api/ingest/token").status_code == 401
    assert client.delete("/api/ingest/token").status_code == 401

    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_optional_user] = lambda: user

    # Initially unconfigured
    st0 = client.get("/api/ingest/token")
    assert st0.status_code == 200
    assert st0.json()["configured"] is False

    # Generate token -> DB stores SHA-256 hash only
    rot1 = client.post("/api/ingest/token")
    assert rot1.status_code == 200
    raw1 = rot1.json()["token"]
    assert raw1.startswith("as_")
    assert f"/api/ingest/{raw1}?mode=layers&tier=standard&reply=text" in rot1.json()["shortcut_background_url"]
    with Session() as db:
        db_user = db.get(User, user.id)
        assert db_user.ingest_token_hash == hashlib.sha256(raw1.encode("utf-8")).hexdigest()
        assert raw1 not in (db_user.ingest_token_hash or "")

    # GET returns prefix only (never raw token)
    st1 = client.get("/api/ingest/token")
    assert st1.json()["configured"] is True
    assert "token" not in st1.json()
    assert st1.json()["token_prefix"] == rot1.json()["token_prefix"]

    # Rotate invalidates raw1
    rot2 = client.post("/api/ingest/token")
    raw2 = rot2.json()["token"]
    assert raw2 != raw1
    app.dependency_overrides.pop(get_current_user, None)
    app.dependency_overrides.pop(get_optional_user, None)
    png = _make_png_bytes()
    bad = client.post(f"/api/ingest/{raw1}?mode=save_only&reply=text", content=png, headers={"Content-Type": "image/png"})
    assert bad.status_code == 401
    assert bad.text.startswith("Art Studio:")

    ok2 = client.post(f"/api/ingest/{raw2}?mode=save_only&reply=text", content=png, headers={"Content-Type": "image/png"})
    assert ok2.status_code == 201
    assert "Saved" in ok2.text

    # Revoke deletes token
    app.dependency_overrides[get_current_user] = lambda: user
    assert client.delete("/api/ingest/token").status_code == 204
    app.dependency_overrides.pop(get_current_user, None)
    assert client.post(f"/api/ingest/{raw2}?mode=save_only", content=png, headers={"Content-Type": "image/png"}).status_code == 401


def test_shortcut_raw_binary_auto_layers_and_title_cleanup(test_env, monkeypatch):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]
    settings.gemini_api_key = "fake-key"
    settings.layer_sim_daily_limit = 10
    Session = test_env["Session"]
    user = make_user(Session, "sub-ing-2", "ing2@example.com", "Shortcut User")

    app.dependency_overrides[get_current_user] = lambda: user
    token = client.post("/api/ingest/token").json()["token"]
    app.dependency_overrides.pop(get_current_user, None)

    def _fake_analyze(rgb, **kwargs):
        return _fake_analyze_result()

    def _fake_peel(rgb, prompt, **kwargs):
        time.sleep(0.02)
        return np.clip(rgb.astype(np.int16) - 5, 0, 255).astype(np.uint8), {"model": "fake-img", "timings_ms": {"total": 10}}

    monkeypatch.setattr(layer_plans_mod, "analyze_painting_layers_vlm", _fake_analyze)
    monkeypatch.setattr(layer_plans_mod, "peel_painting_stage_vlm", _fake_peel)

    png = _make_png_bytes()
    mj_name = "jack_fauvist_harbour_boats_--ar_43_a1b2c3d4-e5f6-7890-abcd-ef1234567890_1.png"

    # Raw PNG body + reply=text (Queue in Background Shortcut mode)
    r_text = client.post(
        f"/api/ingest/{token}?mode=layers&tier=standard&reply=text",
        content=png,
        headers={"Content-Type": "application/octet-stream", "X-Filename": mj_name},
    )
    assert r_text.status_code == 202, r_text.text
    assert r_text.headers["content-type"].startswith("text/plain")
    assert "Building 7-stage layer guide" in r_text.text
    assert "a1b2c3d4" not in r_text.text
    assert "--ar" not in r_text.text

    # Raw body + reply=url (Queue & Open Live Shortcut mode)
    r_url = client.post(
        f"/api/ingest/{token}?mode=layers&reply=url",
        content=png,
        headers={"Content-Type": "image/png"},
    )
    assert r_url.status_code == 202, r_url.text
    assert "/#/artwork/" in r_url.text and r_url.text.endswith("/layers")

    # Wait for background auto-render jobs to complete
    app.dependency_overrides[get_current_user] = lambda: user
    with Session() as db:
        artworks = db.query(Artwork).filter(Artwork.user_id == user.id).all()
        assert len(artworks) == 2
        assert "Fauvist harbour boats" in {a.title for a in artworks} or any("harbour boats" in a.title.lower() for a in artworks)
    plans = client.get(f"/api/artworks/{artworks[0].id}/layer-plans").json()
    plan_id = plans[0]["id"]
    _wait_until(lambda: not client.get(f"/api/layer-plans/{plan_id}/job").json()["job"]["active"])
    assert client.get(f"/api/layer-plans/{plan_id}/job").json()["plan"]["status"] == "ready"
    app.dependency_overrides.pop(get_current_user, None)


def test_multipart_bmp_normalization_session_ingest_and_quota_fallback(test_env, monkeypatch):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]
    settings.gemini_api_key = "fake-key"
    settings.layer_sim_daily_limit = 0  # Force daily quota exceeded
    Session = test_env["Session"]
    user = make_user(Session, "sub-ing-3", "ing3@example.com", "Quota User")

    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_optional_user] = lambda: user
    token = client.post("/api/ingest/token").json()["token"]

    # Session-authenticated /api/ingest/artwork with arbitrary multipart field name + BMP image
    bmp = _make_bmp_bytes()
    res = client.post(
        "/api/ingest/artwork?mode=layers&reply=json",
        files={"media": ("my_sketch_0.bmp", bmp, "image/bmp")},
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["ok"] is True
    assert body["job_started"] is False
    assert body["warning"]  # quota warning preserved
    assert body["image_path"].endswith(".jpg")  # normalized from BMP -> JPEG
    assert client.get(body["image_path"]).status_code == 200

    # SSRF protection rejects non-HTTPS & loopback/private URLs
    app.dependency_overrides.pop(get_current_user, None)
    app.dependency_overrides.pop(get_optional_user, None)
    for bad_url in (
        "http://127.0.0.1:8000/healthz",
        "https://127.0.0.1/secret.png",
        "https://169.254.169.254/latest/meta-data/",
    ):
        r = client.post(
            f"/api/ingest/{token}?mode=save_only&reply=json",
            json={"url": bad_url},
        )
        assert r.status_code == 400, f"Expected 400 for {bad_url}, got {r.status_code}: {r.text}"
    assert ingest_mod._clean_ingest_title("", "0.png").startswith("Midjourney Study")
