from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    """Application settings loaded from environment / .env (similar to Rails credentials/ENV)."""

    model_config = SettingsConfigDict(
        env_file=ROOT_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    google_client_id: str = ""
    google_client_secret: str = ""
    session_secret: str = "dev-only-change-me-in-env"
    database_url: str = f"sqlite:///{ROOT_DIR / 'data' / 'colour_eye.db'}"
    app_base_url: str = "http://localhost:8000"
    line_drawing_api_url: str = ""
    line_drawing_models_dir: str = ""
    gemini_api_key: str = ""
    gemini_planner_model: str = "gemini-3.1-pro-preview"
    gemini_image_fast_model: str = "gemini-3.1-flash-image"
    gemini_image_pro_model: str = "gemini-3-pro-image-preview"
    layer_sim_daily_limit: int = 30
    layer_sim_max_dim: int = 1408
    log_level: str = "INFO"
    log_format: str = "auto"
    metrics_port: int = 0

    @property
    def resolved_database_url(self) -> str:
        """Resolve relative SQLite URLs (sqlite:///./...) against ROOT_DIR regardless of CWD."""
        if self.database_url.startswith("sqlite:///./"):
            rel = self.database_url.removeprefix("sqlite:///./")
            return f"sqlite:///{(ROOT_DIR / rel).resolve()}"
        return self.database_url

    @property
    def google_oauth_configured(self) -> bool:
        return bool(self.google_client_id.strip() and self.google_client_secret.strip())

    @property
    def gemini_configured(self) -> bool:
        return bool(self.gemini_api_key.strip())

    @property
    def data_dir(self) -> Path:
        return ROOT_DIR / "data"

    @property
    def uploads_dir(self) -> Path:
        return self.data_dir / "uploads"

    @property
    def thumbnails_dir(self) -> Path:
        return self.data_dir / "thumbnails"

    @property
    def line_drawings_dir(self) -> Path:
        return self.data_dir / "line_drawings"

    @property
    def layer_plans_dir(self) -> Path:
        return self.data_dir / "layer_plans"

    @property
    def models_dir(self) -> Path:
        if self.line_drawing_models_dir.strip():
            return Path(self.line_drawing_models_dir.strip())
        return self.data_dir / "models"


@lru_cache
def get_settings() -> Settings:
    return Settings()
