import asyncio
import contextlib
import hashlib
import os
import re
import shutil
import time
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from backend.auth import configure_oauth, router as auth_router
from backend.background_jobs import compute_job_manager
from backend.config import ROOT_DIR, get_settings
from backend.db import engine as default_db_engine
from backend.layer_jobs import job_manager as layer_job_manager, reap_stale_rendering_plans
from backend.observability import (
    EVENTLOOP_LAG_SECONDS,
    HTTP_REQUEST_DURATION,
    HTTP_REQUESTS_TOTAL,
    configure_logging,
    ctx_plan_id,
    ctx_request_id,
    ctx_server_timings,
    ctx_user_id,
    format_server_timing,
    get_logger,
    get_rss_mb,
    start_metrics_server,
    update_rss_metric,
)
from backend.routes.artworks import router as artworks_router
from backend.routes.ingest import router as ingest_router
from backend.routes.jobs import router as jobs_router
from backend.routes.layer_plans import router as layer_plans_router
from backend.routes.line_drawings import router as line_drawings_router
from backend.routes.mixer import router as mixer_router
from backend.routes.paint_by_numbers import router as pbn_router
from backend.routes.studies import router as studies_router
from backend.routes.uploads import router as uploads_router

_LOCAL_JS_IMPORT_RE = re.compile(r"""(from\s+['"]\./[A-Za-z0-9_.-]+\.js)(['"])""")
_SAFE_REQ_ID_RE = re.compile(r"^[A-Za-z0-9._-]{4,48}$")
_CACHED_PROD_FRONTEND_VERSION: str | None = None
_log = get_logger("http")
_boot_log = get_logger("boot")


def _compute_frontend_version() -> str:
    """Short content hash across CSS & JS so mobile browsers never keep stale assets."""
    global _CACHED_PROD_FRONTEND_VERSION
    is_fly = bool(os.environ.get("FLY_APP_NAME"))
    if is_fly and _CACHED_PROD_FRONTEND_VERSION is not None:
        return _CACHED_PROD_FRONTEND_VERSION

    h = hashlib.sha256()
    paths = [ROOT_DIR / "styles.css", *sorted((ROOT_DIR / "src").glob("*.js"))]
    for p in paths:
        if p.exists():
            stat = p.stat()
            h.update(f"{p.name}:{stat.st_size}:{stat.st_mtime_ns}".encode())
    ver = h.hexdigest()[:10]
    if is_fly:
        _CACHED_PROD_FRONTEND_VERSION = ver
    return ver


async def _runtime_health_monitor() -> None:
    """Sample asyncio event-loop lag and live process RSS every 5s for Prometheus/Grafana."""
    interval = 5.0
    while True:
        t0 = time.perf_counter()
        await asyncio.sleep(interval)
        lag = max(0.0, (time.perf_counter() - t0) - interval)
        EVENTLOOP_LAG_SECONDS.set(lag)
        rss_mb = update_rss_metric()
        if lag >= 0.5:
            _boot_log.warning(
                "eventloop_lag_spike",
                extra={"lag_ms": int(round(lag * 1000)), "rss_mb": rss_mb},
            )


def _route_label(request: Request) -> str:
    route = request.scope.get("route")
    path_tmpl = getattr(route, "path", None)
    if isinstance(path_tmpl, str):
        return path_tmpl
    path = request.url.path
    if path.startswith("/src/"):
        return "/src/{file}"
    if path.startswith("/assets/"):
        return "/assets/{file}"
    return "unmatched"


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(
        level=settings.log_level,
        log_format=settings.log_format,
        secrets=(
            settings.gemini_api_key,
            settings.session_secret,
            settings.google_client_secret,
        ),
    )
    configure_oauth(settings)

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        boot_t0 = time.perf_counter()
        metrics_started = False
        if settings.metrics_port > 0:
            try:
                metrics_started = start_metrics_server(settings.metrics_port)
            except OSError as exc:
                _boot_log.warning("metrics_server_bind_failed", extra={"port": settings.metrics_port, "err": str(exc)})

        reaped = reap_stale_rendering_plans(default_db_engine)
        disk_free_mb = None
        try:
            usage = shutil.disk_usage(settings.data_dir)
            disk_free_mb = round(usage.free / (1024 * 1024), 1)
        except OSError:
            pass

        monitor_task = asyncio.create_task(_runtime_health_monitor())
        _boot_log.info(
            "app_startup",
            extra={
                "fly_region": os.environ.get("FLY_REGION", "local"),
                "fly_machine_id": os.environ.get("FLY_MACHINE_ID", "local"),
                "gemini_configured": settings.gemini_configured,
                "planner_model": settings.gemini_planner_model,
                "image_fast_model": settings.gemini_image_fast_model,
                "image_pro_model": settings.gemini_image_pro_model,
                "layer_sim_max_dim": settings.layer_sim_max_dim,
                "metrics_port": settings.metrics_port if metrics_started else 0,
                "reaped_stale_plans": reaped,
                "disk_free_mb": disk_free_mb,
                "rss_mb": update_rss_metric(),
                "startup_ms": int(round((time.perf_counter() - boot_t0) * 1000)),
            },
        )
        try:
            yield
        finally:
            active_layer = layer_job_manager.active_count()
            active_compute = compute_job_manager.active_count()
            if active_layer > 0 or active_compute > 0:
                _boot_log.warning(
                    "draining_active_background_jobs",
                    extra={"active_layer": active_layer, "active_compute": active_compute},
                )
                await asyncio.to_thread(
                    lambda: (
                        layer_job_manager.wait_for_idle(270.0),
                        compute_job_manager.wait_for_idle(270.0),
                    )
                )
            monitor_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await monitor_task
            _boot_log.info("app_shutdown", extra={"rss_mb": get_rss_mb()})

    app = FastAPI(
        title="Colour Eye",
        version="0.2.0",
        description="Visual colour & value training studio with Studies CRUD and Google OAuth.",
        lifespan=lifespan,
    )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception):
        req_id = ctx_request_id.get()
        _log.exception(
            "unhandled_exception",
            extra={
                "method": request.method,
                "path": request.url.path,
                "route": _route_label(request),
                "err_type": type(exc).__name__,
            },
        )
        return JSONResponse(
            status_code=500,
            content={"detail": f"Internal server error (ref {req_id}).", "request_id": req_id},
            headers={"X-Request-ID": req_id},
        )

    @app.middleware("http")
    async def observability_and_cache_middleware(request: Request, call_next):
        incoming_id = (request.headers.get("x-request-id") or "").strip()
        req_id = incoming_id if _SAFE_REQ_ID_RE.match(incoming_id) else uuid.uuid4().hex[:12]
        t_req = ctx_request_id.set(req_id)
        t_usr = ctx_user_id.set(None)
        t_pln = ctx_plan_id.set(None)
        timings: dict[str, float] = {}
        t_srv = ctx_server_timings.set(timings)

        t0 = time.perf_counter()
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            path = request.url.path
            if path in ("/", "/styles.css") or path.startswith("/src/"):
                response.headers["Cache-Control"] = "no-cache, must-revalidate"

            elapsed_s = time.perf_counter() - t0
            elapsed_ms = round(elapsed_s * 1000.0, 1)
            timings["total"] = elapsed_ms
            response.headers["X-Request-ID"] = req_id
            response.headers["Server-Timing"] = format_server_timing(timings)

            route_lbl = _route_label(request)
            status_class = f"{status_code // 100}xx"
            is_sse = "text/event-stream" in (response.headers.get("content-type") or "")
            if not is_sse and path != "/healthz":
                HTTP_REQUEST_DURATION.labels(
                    route=route_lbl, method=request.method, status_class=status_class
                ).observe(elapsed_s)
            HTTP_REQUESTS_TOTAL.labels(
                route=route_lbl, method=request.method, status_class=status_class
            ).inc()

            should_log = (
                path.startswith("/api/")
                or path.startswith("/auth/")
                or status_code >= 400
                or elapsed_ms >= 1500.0
            )
            if path == "/healthz" and status_code == 200 and elapsed_ms < 250.0:
                should_log = False
            if should_log:
                level_fn = _log.error if status_code >= 500 else (_log.warning if (status_code >= 400 or elapsed_ms >= 1500.0) else _log.info)
                log_path = (
                    "/api/ingest/[token]"
                    if path.startswith("/api/ingest/") and path not in ("/api/ingest/token", "/api/ingest/artwork")
                    else path
                )
                level_fn(
                    "http_request_stream_open" if is_sse else "http_request",
                    extra={
                        "method": request.method,
                        "path": log_path,
                        "route": route_lbl,
                        "status": status_code,
                        "elapsed_ms": elapsed_ms,
                        "streaming": is_sse,
                        "rss_mb": get_rss_mb(),
                    },
                )
            return response
        finally:
            ctx_server_timings.reset(t_srv)
            ctx_plan_id.reset(t_pln)
            ctx_user_id.reset(t_usr)
            ctx_request_id.reset(t_req)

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
    app.include_router(ingest_router)
    app.include_router(jobs_router)
    app.include_router(studies_router)
    app.include_router(artworks_router)
    app.include_router(uploads_router)
    app.include_router(line_drawings_router)
    app.include_router(pbn_router)
    app.include_router(layer_plans_router)
    app.include_router(mixer_router)

    @app.get("/healthz", include_in_schema=False)
    async def healthz():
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
