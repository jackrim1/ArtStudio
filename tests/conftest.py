from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from backend.config import Settings, get_settings
from backend.db import Base, build_engine, get_db
from backend.main import create_app
from backend.models import User


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--run-live-gemini",
        action="store_true",
        default=False,
        help="Explicitly opt in to live paid Gemini evaluation specs.",
    )


@pytest.fixture()
def test_env(tmp_path: Path):
    db_path = tmp_path / "test.db"
    engine = build_engine(f"sqlite:///{db_path}")
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(
        bind=engine, autoflush=False, autocommit=False, expire_on_commit=False
    )

    class TestSettings(Settings):
        @property
        def data_dir(self) -> Path:
            return tmp_path / "data"

    settings = TestSettings(
        google_client_id="test-client-id",
        google_client_secret="test-client-secret",
        session_secret="test-session-secret",
        database_url=f"sqlite:///{db_path}",
        app_base_url="http://localhost:8000",
    )
    settings.uploads_dir.mkdir(parents=True, exist_ok=True)
    settings.thumbnails_dir.mkdir(parents=True, exist_ok=True)
    settings.line_drawings_dir.mkdir(parents=True, exist_ok=True)

    app = create_app()

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: settings

    with TestClient(app) as client:
        yield {
            "app": app,
            "client": client,
            "Session": TestingSession,
            "settings": settings,
        }

    engine.dispose()


def make_user(Session, sub: str, email: str, name: str) -> User:
    db = Session()
    try:
        user = User(google_sub=sub, email=email, name=name, avatar_url="https://example.com/a.png")
        db.add(user)
        db.commit()
        db.refresh(user)
        return user
    finally:
        db.close()
