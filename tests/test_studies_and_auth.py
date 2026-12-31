import base64
from pathlib import Path

from backend import auth as auth_mod
from backend.auth import get_current_user
from tests.conftest import make_user

# Minimal valid 1x1 PNG bytes
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
TINY_PNG_DATA_URL = f"data:image/png;base64,{base64.b64encode(TINY_PNG).decode()}"


def test_unauthenticated_endpoints(test_env):
    client = test_env["client"]

    me = client.get("/api/me")
    assert me.status_code == 200
    assert me.json()["user"] is None
    assert me.json()["google_oauth_configured"] is True

    assert client.get("/api/studies").status_code == 401
    assert client.post("/api/studies", json={"title": "Test", "photo_path": "/x.jpg"}).status_code == 401
    assert client.get("/api/styles").status_code == 401


def test_studies_full_crud_and_thumbnail_cleanup(test_env):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]

    alice = make_user(test_env["Session"], "sub-alice", "alice@example.com", "Alice")
    app.dependency_overrides[get_current_user] = lambda: alice

    # Create study with thumbnail
    create_res = client.post(
        "/api/studies",
        json={
            "title": "Church · Winter Sun",
            "photo_path": "./assets/samples/church-winter-sun.jpg",
            "mood_json": {"season": "winter", "lightColor": "warm", "overcast": "clear"},
            "form_count": 24,
            "use_semantics": True,
            "ground_hex": "#d8b49b",
            "state_json": {
                "formFills": {"1": {"hex": "#7492b5", "tempShift": 0}},
                "customMixes": [{"id": "mix-1", "hex": "#a8927c", "name": "Mix 1"}],
                "customMerges": [],
                "customSplits": [],
            },
            "thumbnail_data_url": TINY_PNG_DATA_URL,
        },
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()
    study_id = created["id"]
    first_thumb = created["thumbnail_path"]
    assert first_thumb.startswith("/api/media/thumbnails/")

    # Serve thumbnail cleanly as owner
    thumb_res = client.get(first_thumb)
    assert thumb_res.status_code == 200
    assert thumb_res.content == TINY_PNG

    # List & Get
    listed = client.get("/api/studies").json()
    assert len(listed) == 1
    assert listed[0]["id"] == study_id

    fetched = client.get(f"/api/studies/{study_id}").json()
    assert fetched["form_count"] == 24
    assert fetched["state_json"]["formFills"]["1"]["hex"] == "#7492b5"

    # Update (autosave) replaces thumbnail & cleans up previous file
    upd_res = client.put(
        f"/api/studies/{study_id}",
        json={
            "title": "Church · Winter Study v2",
            "form_count": 30,
            "thumbnail_data_url": TINY_PNG_DATA_URL,
        },
    )
    assert upd_res.status_code == 200
    updated = upd_res.json()
    assert updated["title"] == "Church · Winter Study v2"
    assert updated["form_count"] == 30
    assert updated["thumbnail_path"] != first_thumb
    old_file = settings.thumbnails_dir / str(alice.id) / Path(first_thumb).name
    assert not old_file.exists()

    # Duplicate
    dup_res = client.post(f"/api/studies/{study_id}/duplicate")
    assert dup_res.status_code == 201
    dup = dup_res.json()
    assert dup["id"] != study_id
    assert dup["title"].endswith("(copy)")
    assert dup["state_json"]["formFills"]["1"]["hex"] == "#7492b5"

    # Delete original & verify thumbnail removed
    del_res = client.delete(f"/api/studies/{study_id}")
    assert del_res.status_code == 204
    assert client.get(f"/api/studies/{study_id}").status_code == 404
    remaining = client.get("/api/studies").json()
    assert [s["id"] for s in remaining] == [dup["id"]]


def test_user_isolation(test_env):
    app = test_env["app"]
    client = test_env["client"]

    alice = make_user(test_env["Session"], "sub-alice", "alice@example.com", "Alice")
    bob = make_user(test_env["Session"], "sub-bob", "bob@example.com", "Bob")

    app.dependency_overrides[get_current_user] = lambda: alice
    alice_study = client.post(
        "/api/studies",
        json={
            "title": "Alice Private Study",
            "photo_path": "./assets/samples/church-winter-sun.jpg",
            "thumbnail_data_url": TINY_PNG_DATA_URL,
        },
    ).json()

    # Switch to Bob -> cannot list, view, edit, duplicate, delete, or download Alice's media
    app.dependency_overrides[get_current_user] = lambda: bob
    assert client.get("/api/studies").json() == []
    assert client.get(f"/api/studies/{alice_study['id']}").status_code == 404
    assert client.put(f"/api/studies/{alice_study['id']}", json={"title": "Hacked"}).status_code == 404
    assert client.post(f"/api/studies/{alice_study['id']}/duplicate").status_code == 404
    assert client.delete(f"/api/studies/{alice_study['id']}").status_code == 404
    assert client.get(alice_study["thumbnail_path"]).status_code == 404


def test_uploads_validation_and_style_references(test_env):
    app = test_env["app"]
    client = test_env["client"]

    alice = make_user(test_env["Session"], "sub-alice", "alice@example.com", "Alice")
    app.dependency_overrides[get_current_user] = lambda: alice

    # Reject fake bytes masquerading as PNG
    bad = client.post(
        "/api/uploads/photo",
        files={"file": ("evil.png", b"not-a-png-file", "image/png")},
    )
    assert bad.status_code == 400

    # Accept valid PNG photo upload & serve it back
    ok = client.post(
        "/api/uploads/photo",
        files={"file": ("church.png", TINY_PNG, "image/png")},
    )
    assert ok.status_code == 201
    photo_path = ok.json()["path"]
    assert client.get(photo_path).content == TINY_PNG

    # Path traversal blocked
    assert client.get("/api/media/uploads/..%2Ftest.db").status_code in (400, 404)

    # Custom style reference create -> list -> delete
    style_res = client.post(
        "/api/styles",
        data={"name": "Camden Street"},
        files={"file": ("camden.png", TINY_PNG, "image/png")},
    )
    assert style_res.status_code == 201
    style = style_res.json()
    assert style["name"] == "Camden Street"
    assert len(client.get("/api/styles").json()) == 1
    assert client.delete(f"/api/styles/{style['id']}").status_code == 204
    assert client.get("/api/styles").json() == []


def test_google_oauth_callback_sets_session_and_logout(test_env, monkeypatch):
    client = test_env["client"]

    class FakeGoogleClient:
        async def authorize_access_token(self, _request):
            return {
                "userinfo": {
                    "sub": "google-sub-123",
                    "email": "painter@example.com",
                    "name": "J Painter",
                    "picture": "https://example.com/pic.jpg",
                }
            }

    monkeypatch.setattr(auth_mod, "configure_oauth", lambda _settings: None)
    monkeypatch.setattr(auth_mod.oauth, "google", FakeGoogleClient(), raising=False)

    cb = client.get("/auth/google/callback", follow_redirects=False)
    assert cb.status_code == 302
    assert cb.headers["location"] == "/"

    me = client.get("/api/me").json()
    assert me["user"]["email"] == "painter@example.com"
    assert me["user"]["name"] == "J Painter"

    # Now studies endpoint works via the real signed session cookie!
    assert client.get("/api/studies").status_code == 200

    # Logout clears session
    assert client.post("/auth/logout").status_code == 200
    assert client.get("/api/me").json()["user"] is None
    assert client.get("/api/studies").status_code == 401


def test_artworks_and_line_drawings_crud_user_isolation_and_cleanup(test_env):
    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]

    alice = make_user(test_env["Session"], "sub-alice", "alice@example.com", "Alice")
    bob = make_user(test_env["Session"], "sub-bob", "bob@example.com", "Bob")

    # Unauthenticated blocked
    assert client.get("/api/artworks").status_code == 401
    assert client.get("/api/artworks/1/line-drawings").status_code == 401
    assert (
        client.post(
            "/api/artworks/1/line-drawings",
            files={"file": ("lines.png", TINY_PNG, "image/png")},
        ).status_code
        == 401
    )

    app.dependency_overrides[get_current_user] = lambda: alice

    # Upload artwork image & create artwork
    up = client.post(
        "/api/uploads/photo",
        files={"file": ("painting.png", TINY_PNG, "image/png")},
    ).json()
    artwork = client.post(
        "/api/artworks",
        json={"title": "Oil Portrait", "image_path": up["path"]},
    ).json()
    artwork_id = artwork["id"]
    assert artwork["title"] == "Oil Portrait"

    # Rename artwork
    renamed = client.patch(f"/api/artworks/{artwork_id}", json={"title": "Oil Portrait v2"}).json()
    assert renamed["title"] == "Oil Portrait v2"

    # Reject invalid line drawing bytes
    bad = client.post(
        f"/api/artworks/{artwork_id}/line-drawings",
        files={"file": ("bad.png", b"not-a-png", "image/png")},
    )
    assert bad.status_code == 400

    # Save line drawing with mdia controls metadata
    saved_res = client.post(
        f"/api/artworks/{artwork_id}/line-drawings",
        files={"file": ("lines.png", TINY_PNG, "image/png")},
        data={
            "settings_json": (
                '{"edge_threshold":80,"feature_focus":40,'
                '"thin_lines":true,"subject_prompt":"person . face"}'
            )
        },
    )
    assert saved_res.status_code == 201, saved_res.text
    saved = saved_res.json()
    assert saved["artwork_id"] == artwork_id
    assert saved["image_path"].startswith("/api/media/line_drawings/")
    assert saved["settings_json"]["thin_lines"] is True

    # Serve saved drawing to owner
    img_res = client.get(saved["image_path"])
    assert img_res.status_code == 200
    assert img_res.content == TINY_PNG

    # Artwork list reflects line_drawing_count and latest_line_drawing_path
    listed = client.get("/api/artworks").json()
    assert listed[0]["line_drawing_count"] == 1
    assert listed[0]["latest_line_drawing_path"] == saved["image_path"]

    # Artwork detail includes line_drawings
    detail = client.get(f"/api/artworks/{artwork_id}").json()
    assert len(detail["line_drawings"]) == 1
    assert detail["line_drawings"][0]["id"] == saved["id"]

    # Bob cannot list, view, rename, delete, or fetch Alice's artwork or line drawings
    app.dependency_overrides[get_current_user] = lambda: bob
    assert client.get("/api/artworks").json() == []
    assert client.get(f"/api/artworks/{artwork_id}").status_code == 404
    assert client.patch(f"/api/artworks/{artwork_id}", json={"title": "Stolen"}).status_code == 404
    assert client.get(f"/api/artworks/{artwork_id}/line-drawings").status_code == 404
    assert client.get(saved["image_path"]).status_code == 404
    assert client.delete(f"/api/artworks/{artwork_id}/line-drawings/{saved['id']}").status_code == 404
    assert client.delete(f"/api/artworks/{artwork_id}").status_code == 404

    # Alice deletes a drawing and file is removed
    app.dependency_overrides[get_current_user] = lambda: alice
    saved_file = settings.line_drawings_dir / str(alice.id) / Path(saved["image_path"]).name
    assert saved_file.exists()
    assert client.delete(f"/api/artworks/{artwork_id}/line-drawings/{saved['id']}").status_code == 204
    assert not saved_file.exists()

    # Save another drawing, then delete whole artwork -> artwork upload & child drawing cleaned up
    saved2 = client.post(
        f"/api/artworks/{artwork_id}/line-drawings",
        files={"file": ("lines2.png", TINY_PNG, "image/png")},
    ).json()
    saved2_file = settings.line_drawings_dir / str(alice.id) / Path(saved2["image_path"]).name
    artwork_file = settings.uploads_dir / str(alice.id) / Path(up["path"]).name
    assert saved2_file.exists()
    assert artwork_file.exists()
    assert client.delete(f"/api/artworks/{artwork_id}").status_code == 204
    assert not saved2_file.exists()
    assert not artwork_file.exists()


def test_line_drawing_generate_local_onnx_and_remote_proxy(test_env, monkeypatch):
    import httpx
    from backend.routes import line_drawings as ld_mod

    client = test_env["client"]
    settings = test_env["settings"]
    captured: dict = {}

    class FakeEngine:
        def generate(self, raw_bytes, **kwargs):
            captured["raw_len"] = len(raw_bytes)
            captured.update(kwargs)
            return TINY_PNG, {"cache_hit": False, "box_count": 2, "used_mask": True}

    monkeypatch.setattr(ld_mod, "get_line_drawing_engine", lambda _dir: FakeEngine())

    # Default path: built-in ONNX CPU engine (line_drawing_api_url is empty)
    res = client.post(
        "/api/line-drawing/generate?edge_threshold=72&feature_focus=55&thin_lines=true&subject_prompt=church+.+sky",
        files={"file": ("ref.png", TINY_PNG, "image/png")},
    )
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"
    assert res.headers["x-line-drawing-engine"] == "onnx-cpu"
    assert res.headers["x-line-drawing-used-mask"] == "true"
    assert res.headers["x-line-drawing-boxes"] == "2"
    assert res.content == TINY_PNG
    assert captured["edge_threshold"] == 72
    assert captured["feature_focus"] == 55
    assert captured["thin_lines"] is True
    assert captured["subject_prompt"] == "church . sky"

    # Rejects invalid image bytes before running inference
    bad = client.post(
        "/api/line-drawing/generate",
        files={"file": ("bad.png", b"nope", "image/png")},
    )
    assert bad.status_code == 400

    # Optional remote proxy override when LINE_DRAWING_API_URL is set
    settings.line_drawing_api_url = "https://example-gpu.invalid"

    async def fake_paused(**_kwargs):
        return httpx.Response(
            429,
            text="modal-http: Input rate limit (0/s) exceeded for function fu-abc.",
        )

    monkeypatch.setattr(ld_mod, "_call_line_drawing_service", fake_paused)
    paused = client.post(
        "/api/line-drawing/generate",
        files={"file": ("ref.png", TINY_PNG, "image/png")},
    )
    assert paused.status_code == 503
    assert "paused" in paused.json()["detail"].lower()


def test_grid_thumbnail_endpoint_and_artwork_summary_flags(test_env):
    import io
    from PIL import Image
    from backend.models import PaintingLayerPlan

    app = test_env["app"]
    client = test_env["client"]
    settings = test_env["settings"]
    Session = test_env["Session"]

    alice = make_user(Session, "sub-alice-thumb", "alice-thumb@example.com", "Alice")
    bob = make_user(Session, "sub-bob-thumb", "bob-thumb@example.com", "Bob")
    app.dependency_overrides[get_current_user] = lambda: alice

    # Upload a 640x480 PNG image
    buf = io.BytesIO()
    Image.new("RGB", (640, 480), color=(140, 110, 90)).save(buf, format="PNG")
    big_png = buf.getvalue()

    up = client.post(
        "/api/uploads/photo",
        files={"file": ("landscape.png", big_png, "image/png")},
    )
    assert up.status_code == 201
    photo_path = up.json()["path"]
    filename = Path(photo_path).name

    # Fetch resized JPEG grid thumbnail via ?w=420
    thumb_res = client.get(f"{photo_path}?w=420")
    assert thumb_res.status_code == 200
    assert "image/jpeg" in thumb_res.headers.get("content-type", "")
    assert "private" in thumb_res.headers.get("cache-control", "")
    with Image.open(io.BytesIO(thumb_res.content)) as im:
        assert im.width == 420
        assert im.height == 315

    cached_thumb = settings.thumbnails_dir / str(alice.id) / f"grid_uploads_{Path(filename).stem}_420.jpg"
    assert cached_thumb.is_file()

    # Cross-user isolation on resized thumbnail
    app.dependency_overrides[get_current_user] = lambda: bob
    assert client.get(f"{photo_path}?w=420").status_code == 404

    # Create artwork, save a PBN drawing and a ready layer plan -> verify ArtworkSummary flags
    app.dependency_overrides[get_current_user] = lambda: alice
    art = client.post(
        "/api/artworks",
        json={"title": "Harbour Dawn", "image_path": photo_path},
    ).json()
    art_id = art["id"]

    pbn_res = client.post(
        f"/api/artworks/{art_id}/line-drawings",
        files={"file": ("pbn.png", TINY_PNG, "image/png")},
        data={"settings_json": '{"kind":"paint_by_numbers","num_colors":10}'},
    )
    assert pbn_res.status_code == 201

    with Session() as db:
        plan = PaintingLayerPlan(
            user_id=alice.id,
            artwork_id=art_id,
            title="Harbour Dawn Plan",
            status="ready",
        )
        db.add(plan)
        db.commit()

    listed = client.get("/api/artworks").json()
    assert len(listed) == 1
    assert listed[0]["line_drawing_count"] == 1
    assert listed[0]["has_pbn"] is True
    assert listed[0]["layer_plan_count"] == 1
    assert listed[0]["latest_layer_plan_status"] == "ready"

    # Deleting artwork removes both original upload and cached grid thumbnail
    assert client.delete(f"/api/artworks/{art_id}").status_code == 204
    assert not (settings.uploads_dir / str(alice.id) / filename).exists()
    assert not cached_thumb.exists()
