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
