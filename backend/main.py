from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from backend.auth import configure_oauth, router as auth_router
from backend.config import ROOT_DIR, get_settings
from backend.routes.artworks import router as artworks_router
from backend.routes.line_drawings import router as line_drawings_router
from backend.routes.paint_by_numbers import router as pbn_router
from backend.routes.studies import router as studies_router
from backend.routes.uploads import router as uploads_router


def create_app() -> FastAPI:
    settings = get_settings()
    configure_oauth(settings)

    app = FastAPI(
        title="Colour Eye",
        version="0.2.0",
        description="Visual colour & value training studio with Studies CRUD and Google OAuth.",
    )

    app.add_middleware(
        SessionMiddleware,
        secret_key=settings.session_secret,
        session_cookie="colour_eye_session",
        same_site="lax",
        https_only=settings.app_base_url.startswith("https://"),
        max_age=60 * 60 * 24 * 14,
    )

    # API & OAuth routes
    app.include_router(auth_router)
    app.include_router(studies_router)
    app.include_router(artworks_router)
    app.include_router(uploads_router)
    app.include_router(line_drawings_router)
    app.include_router(pbn_router)

    @app.get("/healthz", include_in_schema=False)
    def healthz():
        return {"ok": True}

    # Serve existing frontend assets cleanly from the same origin (zero CORS hassle)
    app.mount("/src", StaticFiles(directory=ROOT_DIR / "src"), name="src")
    app.mount("/assets", StaticFiles(directory=ROOT_DIR / "assets"), name="assets")

    @app.get("/styles.css", include_in_schema=False)
    def styles_css():
        return FileResponse(ROOT_DIR / "styles.css", media_type="text/css")

    @app.get("/", include_in_schema=False)
    def index_html():
        return FileResponse(ROOT_DIR / "index.html", media_type="text/html")

    return app


app = create_app()
