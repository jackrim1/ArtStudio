import hashlib
import re

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from backend.auth import configure_oauth, router as auth_router
from backend.config import ROOT_DIR, get_settings
from backend.routes.artworks import router as artworks_router
from backend.routes.layer_plans import router as layer_plans_router
from backend.routes.line_drawings import router as line_drawings_router
from backend.routes.mixer import router as mixer_router
from backend.routes.paint_by_numbers import router as pbn_router
from backend.routes.studies import router as studies_router
from backend.routes.uploads import router as uploads_router

_LOCAL_JS_IMPORT_RE = re.compile(r"""(from\s+['"]\./[A-Za-z0-9_.-]+\.js)(['"])""")


def _compute_frontend_version() -> str:
    """Short content hash across CSS & JS so mobile browsers never keep stale assets."""
    h = hashlib.sha256()
    paths = [ROOT_DIR / "styles.css", *sorted((ROOT_DIR / "src").glob("*.js"))]
    for p in paths:
        if p.exists():
            stat = p.stat()
            h.update(f"{p.name}:{stat.st_size}:{stat.st_mtime_ns}".encode())
    return h.hexdigest()[:10]


def create_app() -> FastAPI:
    settings = get_settings()
    configure_oauth(settings)

    app = FastAPI(
        title="Colour Eye",
        version="0.2.0",
        description="Visual colour & value training studio with Studies CRUD and Google OAuth.",
    )

    @app.middleware("http")
    async def no_stale_frontend_cache(request: Request, call_next):
        response = await call_next(request)
        path = request.url.path
        if path in ("/", "/styles.css") or path.startswith("/src/"):
            response.headers["Cache-Control"] = "no-cache, must-revalidate"
        return response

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
    app.include_router(layer_plans_router)
    app.include_router(mixer_router)

    @app.get("/healthz", include_in_schema=False)
    def healthz():
        return {"ok": True}

    # Serve frontend ES modules with automatic versioned relative imports so iOS Safari
    # never mixes fresh app.js with a stale cached api.js / lineDrawing.js / paintByNumbers.js
    src_dir = (ROOT_DIR / "src").resolve()

    @app.get("/src/{filename:path}", include_in_schema=False)
    def serve_src(filename: str):
        target = (src_dir / filename).resolve()
        if not target.is_file() or src_dir not in target.parents:
            raise HTTPException(status_code=404, detail="Not found")
        if target.suffix == ".js":
            ver = _compute_frontend_version()
            code = target.read_text(encoding="utf-8")
            code = _LOCAL_JS_IMPORT_RE.sub(rf"\1?v={ver}\2", code)
            return Response(
                content=code,
                media_type="application/javascript; charset=utf-8",
                headers={"Cache-Control": "no-cache, must-revalidate"},
            )
        return FileResponse(target, headers={"Cache-Control": "no-cache, must-revalidate"})

    app.mount("/assets", StaticFiles(directory=ROOT_DIR / "assets"), name="assets")

    @app.get("/styles.css", include_in_schema=False)
    def styles_css():
        return FileResponse(ROOT_DIR / "styles.css", media_type="text/css")

    @app.get("/", include_in_schema=False)
    def index_html():
        ver = _compute_frontend_version()
        html = (ROOT_DIR / "index.html").read_text(encoding="utf-8")
        html = html.replace('href="./styles.css"', f'href="./styles.css?v={ver}"')
        html = html.replace('src="./src/app.js"', f'src="./src/app.js?v={ver}"')
        return HTMLResponse(
            content=html,
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )

    return app


app = create_app()
