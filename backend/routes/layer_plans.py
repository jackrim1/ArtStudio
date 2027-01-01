"""API routes for Step 3: Layered Painting Simulator (Phase 1 VLM Strategist + Phase 2 Reverse Peel)."""

from __future__ import annotations

import asyncio
import json
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Any

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import StreamingResponse
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload, sessionmaker

from backend.auth import get_current_user
from backend.config import Settings, get_settings
from backend.db import get_db
from backend.layer_jobs import LayerRenderJob, format_sse, job_manager, stream_job_sse
from backend.layer_simulator_engine import (
    LayerSimError,
    analyze_painting_layers_vlm,
    build_stage1_underdrawing_and_lines,
    build_stage2_foundational_peel_prompt,
    cap_working_resolution,
    compose_regional_stages_oklab,
    compute_spatial_zone_weights,
    get_demo_layer_plan,
    normalize_strategy_brief,
    peel_painting_stage_vlm,
    render_toned_linen_ground,
)
from backend.pbn_common import oklab_to_srgb, srgb_to_oklab
from backend.models import Artwork, PaintingLayerPlan, User, utcnow
from backend.observability import (
    LAYER_STAGE_DURATION,
    ctx_plan_id,
    ctx_request_id,
    ctx_user_id,
    get_logger,
    get_rss_mb,
)
from backend.schemas import (
    LayerPlanAnalyzeRequest,
    LayerPlanUpdateRequest,
    PaintingLayerPlanOut,
    StageRepeelRequest,
)

router = APIRouter(tags=["layer simulator"])
_log = get_logger("layer_plans")


def _resolve_image_file(image_path: str, user_id: int, settings: Settings) -> Path | None:
    """Resolve an owned /api/media/... path safely to disk."""
    if image_path.startswith("/api/media/uploads/"):
        return settings.uploads_dir / str(user_id) / Path(image_path).name
    if image_path.startswith("/api/media/layer_plans/"):
        return settings.layer_plans_dir / str(user_id) / Path(image_path).name
    if image_path.startswith("/api/media/line_drawings/"):
        return settings.line_drawings_dir / str(user_id) / Path(image_path).name
    if image_path.startswith("./assets/") or image_path.startswith("/assets/"):
        rel = image_path.lstrip("./")
        candidate = (settings.data_dir.parent / rel).resolve()
        assets_root = (settings.data_dir.parent / "assets").resolve()
        if assets_root in candidate.parents and candidate.is_file():
            return candidate
    return None


def _media_file_exists(image_path: str | None, user_id: int, settings: Settings) -> bool:
    if not image_path:
        return False
    path = _resolve_image_file(image_path, user_id, settings)
    return path is not None and path.is_file()


def _load_rgb(
    image_path: str,
    user_id: int,
    settings: Settings,
    *,
    cap_max_dim: bool = True,
) -> np.ndarray:
    path = _resolve_image_file(image_path, user_id, settings)
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="Source artwork image not found on disk.")
    with Image.open(path) as im:
        arr = np.array(im.convert("RGB"), dtype=np.uint8)
    if cap_max_dim and settings.layer_sim_max_dim > 0:
        orig_h, orig_w = arr.shape[:2]
        arr = cap_working_resolution(arr, max_dim=settings.layer_sim_max_dim)
        if arr.shape[:2] != (orig_h, orig_w):
            _log.info(
                "layer_sim_downscaled_source",
                extra={
                    "orig_dims": f"{orig_w}x{orig_h}",
                    "work_dims": f"{arr.shape[1]}x{arr.shape[0]}",
                },
            )
    return arr


def _save_stage_jpeg(rgb: np.ndarray, user_id: int, settings: Settings) -> str:
    user_dir = settings.layer_plans_dir / str(user_id)
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.jpg"
    Image.fromarray(rgb).save(user_dir / filename, format="JPEG", quality=92)
    return f"/api/media/layer_plans/{filename}"


def _save_stage_png(png_bytes: bytes, user_id: int, settings: Settings) -> str:
    user_dir = settings.layer_plans_dir / str(user_id)
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.png"
    (user_dir / filename).write_bytes(png_bytes)
    return f"/api/media/layer_plans/{filename}"


def _delete_layer_file(image_path: str | None, user_id: int, settings: Settings) -> None:
    if not image_path or not image_path.startswith("/api/media/layer_plans/"):
        return
    target = settings.layer_plans_dir / str(user_id) / Path(image_path).name
    if target.is_file():
        target.unlink(missing_ok=True)


def _refresh_stage1_from_blockin(
    stages: list[dict[str, Any]],
    blockin_rgb: np.ndarray,
    ground_rgb: np.ndarray,
    user_id: int,
    settings: Settings,
) -> tuple[str, str, str | None, str | None]:
    stage1_rgb, line_png = build_stage1_underdrawing_and_lines(
        blockin_rgb,
        ground_rgb,
        models_dir=settings.models_dir,
    )
    old_img = stages[1].get("image_path")
    old_ld = stages[1].get("line_drawing_path")
    new_img = _save_stage_jpeg(stage1_rgb, user_id, settings)
    new_ld = _save_stage_png(line_png, user_id, settings)
    stages[1]["image_path"] = new_img
    stages[1]["line_drawing_path"] = new_ld
    return new_img, new_ld, old_img, old_ld


def _map_layer_sim_http_status(exc: LayerSimError) -> int:
    mapping = {
        "gemini_credits_depleted": status.HTTP_402_PAYMENT_REQUIRED,
        "gemini_rate_limit": status.HTTP_429_TOO_MANY_REQUESTS,
        "gemini_timeout": status.HTTP_504_GATEWAY_TIMEOUT,
        "gemini_overloaded": status.HTTP_503_SERVICE_UNAVAILABLE,
        "gemini_not_configured": status.HTTP_503_SERVICE_UNAVAILABLE,
        "gemini_safety_blocked": status.HTTP_422_UNPROCESSABLE_ENTITY,
        "cancelled": status.HTTP_409_CONFLICT,
    }
    return mapping.get(exc.code, status.HTTP_502_BAD_GATEWAY)


def _get_owned_artwork(artwork_id: int, user: User, db: Session) -> Artwork:
    artwork = db.scalar(
        select(Artwork)
        .options(selectinload(Artwork.line_drawings))
        .where(Artwork.id == artwork_id, Artwork.user_id == user.id)
    )
    if artwork is None:
        raise HTTPException(status_code=404, detail="Artwork not found.")
    return artwork


def _get_owned_plan(plan_id: int, user_id: int, db: Session) -> PaintingLayerPlan:
    plan = db.scalar(
        select(PaintingLayerPlan)
        .options(selectinload(PaintingLayerPlan.artwork).selectinload(Artwork.line_drawings))
        .where(PaintingLayerPlan.id == plan_id, PaintingLayerPlan.user_id == user_id)
    )
    if plan is None:
        raise HTTPException(status_code=404, detail="Layer plan not found.")
    ctx_plan_id.set(plan.id)
    return plan


def _serialize_plan(plan: PaintingLayerPlan) -> PaintingLayerPlanOut:
    stages = plan.stages_json or []
    auto_ld = None
    if len(stages) > 1 and isinstance(stages[1], dict) and isinstance(stages[1].get("line_drawing_path"), str):
        auto_ld = stages[1]["line_drawing_path"] or None
    if not auto_ld:
        for st in stages:
            if isinstance(st, dict) and isinstance(st.get("line_drawing_path"), str) and st["line_drawing_path"]:
                auto_ld = st["line_drawing_path"]
                break

    latest_artwork_ld = None
    if plan.artwork and plan.artwork.line_drawings:
        latest_artwork_ld = plan.artwork.line_drawings[0].image_path
    return PaintingLayerPlanOut(
        id=plan.id,
        artwork_id=plan.artwork_id,
        title=plan.title,
        quality_tier=plan.quality_tier,
        status=plan.status,
        artist_summary=plan.artist_summary,
        ground_json=plan.ground_json or {},
        strategy_brief_json=plan.strategy_brief_json,
        stages_json=stages,
        error_message=plan.error_message,
        is_demo=False,
        line_drawing_path=auto_ld or latest_artwork_ld,
        created_at=plan.created_at,
        updated_at=plan.updated_at,
    )


def _check_daily_limit(user: User, db: Session, settings: Settings, *, allow_existing: bool = False) -> None:
    now = datetime.now(timezone.utc)
    start_of_day = datetime(now.year, now.month, now.day, tzinfo=timezone.utc)
    count = db.scalar(
        select(func.count(PaintingLayerPlan.id)).where(
            PaintingLayerPlan.user_id == user.id,
            PaintingLayerPlan.created_at >= start_of_day,
        )
    ) or 0
    exceeded = count > settings.layer_sim_daily_limit if allow_existing else count >= settings.layer_sim_daily_limit
    if exceeded:
        raise HTTPException(
            status_code=429,
            detail=f"Daily Layer Simulator limit reached ({settings.layer_sim_daily_limit}/day).",
        )


def _pick_image_model(quality_tier: str, settings: Settings) -> str:
    return settings.gemini_image_pro_model if quality_tier == "pro" else settings.gemini_image_fast_model


def _make_session_factory(db: Session) -> sessionmaker:
    return sessionmaker(bind=db.get_bind(), autoflush=False, autocommit=False, expire_on_commit=False)


def _persist_analyzed_plan(
    *,
    artwork_id: int,
    artwork_title: str,
    artwork_image_path: str,
    artwork_rgb: np.ndarray,
    result: dict[str, Any],
    quality_tier: str,
    user_id: int,
    settings: Settings,
    db: Session,
) -> PaintingLayerPlanOut:
    h, w = artwork_rgb.shape[:2]
    ground_hex = result["ground"]["hex"]
    ground_rgb = render_toned_linen_ground(w, h, ground_hex)
    ground_path = _save_stage_jpeg(ground_rgb, user_id, settings)

    stages = result["stages"]
    stages[0]["image_path"] = ground_path
    stages[-1]["image_path"] = artwork_image_path

    raw_brief = result.get("strategy_brief")
    brief_clean = normalize_strategy_brief(raw_brief) if isinstance(raw_brief, dict) and raw_brief else None

    plan = PaintingLayerPlan(
        user_id=user_id,
        artwork_id=artwork_id,
        title=f"{artwork_title} · Layer Plan",
        quality_tier=quality_tier,
        status="planned",
        artist_summary=result["artist_summary"],
        ground_json=result["ground"],
        strategy_brief_json=brief_clean,
        stages_json=stages,
    )
    db.add(plan)
    db.commit()
    return _serialize_plan(_get_owned_plan(plan.id, user_id, db))


@router.get("/api/layer-plans/status")
def layer_sim_status(settings: Annotated[Settings, Depends(get_settings)]) -> dict[str, Any]:
    return {
        "gemini_configured": settings.gemini_configured,
        "daily_limit": settings.layer_sim_daily_limit,
        "demo_slug": "london-sunset-terrace",
    }


@router.get("/api/layer-plans/demo", response_model=PaintingLayerPlanOut)
def get_demo_plan() -> dict[str, Any]:
    return get_demo_layer_plan()


@router.get("/api/artworks/{artwork_id}/layer-plans", response_model=list[PaintingLayerPlanOut])
def list_artwork_layer_plans(
    artwork_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[PaintingLayerPlanOut]:
    _get_owned_artwork(artwork_id, user, db)
    stmt = (
        select(PaintingLayerPlan)
        .options(selectinload(PaintingLayerPlan.artwork).selectinload(Artwork.line_drawings))
        .where(PaintingLayerPlan.artwork_id == artwork_id, PaintingLayerPlan.user_id == user.id)
        .order_by(PaintingLayerPlan.updated_at.desc(), PaintingLayerPlan.id.desc())
    )
    return [_serialize_plan(p) for p in db.scalars(stmt).all()]


@router.get("/api/layer-plans/{plan_id}", response_model=PaintingLayerPlanOut)
def get_layer_plan(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> PaintingLayerPlanOut:
    return _serialize_plan(_get_owned_plan(plan_id, user.id, db))


@router.get("/api/layer-plans/{plan_id}/job")
def get_layer_plan_job(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    plan = _get_owned_plan(plan_id, user.id, db)
    job = job_manager.get(plan.id, user.id)
    return {
        "plan": _serialize_plan(plan).model_dump(mode="json"),
        "job": job.snapshot() if job is not None else None,
    }


@router.post("/api/layer-plans/{plan_id}/cancel", response_model=PaintingLayerPlanOut)
def cancel_layer_plan_render(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user.id, db)
    cancelled_active = job_manager.cancel(plan.id, user.id)
    if not cancelled_active and plan.status == "rendering":
        plan.status = "cancelled"
        plan.error_message = "Render cancelled — already-rendered stages were kept."
        plan.updated_at = utcnow()
        db.commit()
    _log.info(
        "layer_render_cancel_endpoint",
        extra={"plan_id": plan.id, "had_active_job": cancelled_active, "status": plan.status},
    )
    return _serialize_plan(_get_owned_plan(plan.id, user.id, db))


@router.post(
    "/api/artworks/{artwork_id}/layer-plans/analyze",
    response_model=PaintingLayerPlanOut,
    status_code=status.HTTP_201_CREATED,
)
def analyze_artwork_layers(
    artwork_id: int,
    payload: LayerPlanAnalyzeRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PaintingLayerPlanOut:
    artwork = _get_owned_artwork(artwork_id, user, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet. Try the bundled London demo ($0) while offline.",
        )
    _check_daily_limit(user, db, settings)

    artwork_rgb = _load_rgb(artwork.image_path, user.id, settings)
    effective_target_stages = 7 if payload.target_stages == 5 else payload.target_stages
    _log.info(
        "layer_analyze_start",
        extra={
            "artwork_id": artwork.id,
            "quality_tier": payload.quality_tier,
            "target_stages": effective_target_stages,
            "dims": f"{artwork_rgb.shape[1]}x{artwork_rgb.shape[0]}",
        },
    )
    try:
        result = analyze_painting_layers_vlm(
            artwork_rgb,
            api_key=settings.gemini_api_key,
            planner_model=settings.gemini_planner_model,
            target_stages=effective_target_stages,
        )
    except LayerSimError as exc:
        _log.warning("layer_analyze_failed", extra={"artwork_id": artwork.id, "code": exc.code, "err": str(exc)})
        raise HTTPException(status_code=_map_layer_sim_http_status(exc), detail=str(exc)) from exc

    return _persist_analyzed_plan(
        artwork_id=artwork.id,
        artwork_title=artwork.title,
        artwork_image_path=artwork.image_path,
        artwork_rgb=artwork_rgb,
        result=result,
        quality_tier=payload.quality_tier,
        user_id=user.id,
        settings=settings,
        db=db,
    )


@router.post("/api/artworks/{artwork_id}/layer-plans/analyze-stream")
async def analyze_artwork_layers_stream(
    artwork_id: int,
    payload: LayerPlanAnalyzeRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> StreamingResponse:
    """SSE streaming Phase 1 analysis with 12s heartbeats so slow VLM calls never hit Fly's 60s timeout."""
    artwork = _get_owned_artwork(artwork_id, user, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet. Try the bundled London demo ($0) while offline.",
        )
    _check_daily_limit(user, db, settings)

    artwork_rgb = _load_rgb(artwork.image_path, user.id, settings)
    artwork_title = artwork.title
    artwork_image_path = artwork.image_path
    effective_target_stages = 7 if payload.target_stages == 5 else payload.target_stages
    session_factory = _make_session_factory(db)
    req_id = ctx_request_id.get()
    user_id = user.id

    async def _stream():
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        cancel_ev = threading.Event()
        t0 = time.monotonic()

        def _emit(ev: dict[str, Any]) -> None:
            item = dict(ev)
            item.setdefault("elapsed_s", round(time.monotonic() - t0, 1))
            item.setdefault("request_id", req_id)
            if not loop.is_closed():
                loop.call_soon_threadsafe(queue.put_nowait, item)

        def _worker() -> None:
            t_req = ctx_request_id.set(req_id)
            t_usr = ctx_user_id.set(user_id)
            try:
                _emit(
                    {
                        "event": "analyzing",
                        "label": "Starting visual painting inspection…",
                        "progress_pct": 10,
                    }
                )
                result = analyze_painting_layers_vlm(
                    artwork_rgb,
                    api_key=settings.gemini_api_key,
                    planner_model=settings.gemini_planner_model,
                    target_stages=effective_target_stages,
                    cancel_event=cancel_ev,
                    on_progress=_emit,
                )
                _emit(
                    {
                        "event": "analyzing",
                        "label": "Generating Stage 0 toned linen ground & saving plan…",
                        "progress_pct": 88,
                    }
                )
                wdb = session_factory()
                try:
                    plan_out = _persist_analyzed_plan(
                        artwork_id=artwork_id,
                        artwork_title=artwork_title,
                        artwork_image_path=artwork_image_path,
                        artwork_rgb=artwork_rgb,
                        result=result,
                        quality_tier=payload.quality_tier,
                        user_id=user_id,
                        settings=settings,
                        db=wdb,
                    )
                finally:
                    wdb.close()

                _emit(
                    {
                        "event": "complete",
                        "progress_pct": 100,
                        "meta": result.get("meta") or {},
                        "plan": plan_out.model_dump(mode="json"),
                    }
                )
            except LayerSimError as exc:
                _log.warning(
                    "layer_analyze_stream_failed",
                    extra={"artwork_id": artwork_id, "code": exc.code, "err": str(exc)},
                )
                _emit(
                    {
                        "event": "cancelled" if exc.code == "cancelled" else "error",
                        "code": exc.code,
                        "retryable": exc.retryable,
                        "http_status": _map_layer_sim_http_status(exc),
                        "detail": str(exc),
                    }
                )
            except Exception as exc:
                _log.exception("layer_analyze_stream_crash", extra={"artwork_id": artwork_id})
                _emit(
                    {
                        "event": "error",
                        "code": "internal_error",
                        "retryable": True,
                        "http_status": 500,
                        "detail": f"Analysis failed unexpectedly (ref {req_id}): {exc}",
                    }
                )
            finally:
                if not loop.is_closed():
                    loop.call_soon_threadsafe(queue.put_nowait, None)
                ctx_user_id.reset(t_usr)
                ctx_request_id.reset(t_req)

        worker_thread = threading.Thread(target=_worker, name=f"layer-analyze-{artwork_id}", daemon=True)
        worker_thread.start()

        try:
            while True:
                try:
                    ev = await asyncio.wait_for(queue.get(), timeout=12.0)
                except asyncio.TimeoutError:
                    hb = {
                        "event": "heartbeat",
                        "label": "Still analysing painting structure with Gemini Vision…",
                        "elapsed_s": round(time.monotonic() - t0, 1),
                        "request_id": req_id,
                    }
                    yield f": ping\n{format_sse(hb)}"
                    continue

                if ev is None:
                    return
                yield format_sse(ev)
                if ev.get("event") in ("complete", "error", "cancelled"):
                    return
        except (asyncio.CancelledError, GeneratorExit):
            cancel_ev.set()
            _log.info(
                "layer_analyze_stream_client_disconnected",
                extra={"artwork_id": artwork_id, "elapsed_s": round(time.monotonic() - t0, 1)},
            )
            raise

    return StreamingResponse(
        _stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.put("/api/layer-plans/{plan_id}", response_model=PaintingLayerPlanOut)
def update_layer_plan(
    plan_id: int,
    payload: LayerPlanUpdateRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user.id, db)
    old_ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")

    if payload.title is not None:
        plan.title = payload.title.strip()
    if payload.quality_tier is not None:
        plan.quality_tier = payload.quality_tier
    if payload.artist_summary is not None:
        plan.artist_summary = payload.artist_summary.strip()
    if payload.ground_json is not None:
        plan.ground_json = payload.ground_json.model_dump()
    if payload.strategy_brief_json is not None:
        plan.strategy_brief_json = normalize_strategy_brief(payload.strategy_brief_json)

    old_stages = list(plan.stages_json or [])
    stages = [dict(s) for s in old_stages]
    if payload.stages_json is not None:
        if len(payload.stages_json) < 3:
            raise HTTPException(status_code=400, detail="A painting plan needs at least 3 stages.")
        stages = []
        for idx, s in enumerate(payload.stages_json):
            d = s.model_dump()
            d["stage_index"] = idx
            if (
                idx == 1
                and not d.get("line_drawing_path")
                and len(old_stages) > 1
                and isinstance(old_stages[1], dict)
                and old_stages[1].get("line_drawing_path")
            ):
                d["line_drawing_path"] = old_stages[1]["line_drawing_path"]
            stages.append(d)
        if stages:
            stages[-1]["image_path"] = plan.artwork.image_path

    # Re-render Stage 0 procedural ground (and Stage 1 underdrawing/lines) if ground hex changed
    new_ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")
    if stages and new_ground_hex.upper() != str(old_ground_hex).upper():
        old_s0 = stages[0].get("image_path")
        artwork_rgb = _load_rgb(plan.artwork.image_path, user.id, settings)
        ground_rgb = render_toned_linen_ground(artwork_rgb.shape[1], artwork_rgb.shape[0], new_ground_hex)
        stages[0]["image_path"] = _save_stage_jpeg(ground_rgb, user.id, settings)
        _delete_layer_file(old_s0, user.id, settings)
        if len(stages) > 2 and stages[2].get("image_path"):
            blockin_rgb = _load_rgb(stages[2]["image_path"], user.id, settings)
            _, _, old_s1_img, old_s1_ld = _refresh_stage1_from_blockin(
                stages, blockin_rgb, ground_rgb, user.id, settings
            )
            _delete_layer_file(old_s1_img, user.id, settings)
            _delete_layer_file(old_s1_ld, user.id, settings)

    plan.stages_json = stages
    plan.updated_at = utcnow()
    db.commit()
    return _serialize_plan(_get_owned_plan(plan.id, user.id, db))


def _start_reverse_peel_job(
    plan: PaintingLayerPlan,
    user: User,
    db: Session,
    settings: Settings,
    *,
    resume: bool = False,
) -> LayerRenderJob:
    stages_snapshot = [dict(s) for s in (plan.stages_json or [])]
    if len(stages_snapshot) < 3:
        raise HTTPException(status_code=400, detail="Plan needs at least 3 stages to render.")

    plan_id = plan.id
    user_id = user.id
    req_id = ctx_request_id.get()
    session_factory = _make_session_factory(db)
    ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")
    strategy_brief = dict(plan.strategy_brief_json) if isinstance(plan.strategy_brief_json, dict) else None
    image_model = _pick_image_model(plan.quality_tier, settings)
    artwork_image_path = plan.artwork.image_path

    # Pre-ensure Stage 0 ground & Stage N path synchronously before spawning worker
    stages_snapshot[-1]["image_path"] = artwork_image_path
    if not _media_file_exists(stages_snapshot[0].get("image_path"), user_id, settings):
        art_rgb = _load_rgb(artwork_image_path, user_id, settings)
        g_rgb = render_toned_linen_ground(art_rgb.shape[1], art_rgb.shape[0], ground_hex)
        stages_snapshot[0]["image_path"] = _save_stage_jpeg(g_rgb, user_id, settings)

    plan.status = "rendering"
    plan.error_message = None
    plan.stages_json = stages_snapshot
    plan.updated_at = utcnow()
    db.commit()

    def _worker(job: LayerRenderJob) -> None:
        stages = [dict(s) for s in stages_snapshot]
        n_last = len(stages) - 1
        total_steps = max(1, n_last - 1)
        done = 0
        t_job = time.perf_counter()

        _log.info(
            "layer_render_start",
            extra={
                "plan_id": plan_id,
                "stages": len(stages),
                "quality_tier": plan.quality_tier,
                "image_model": image_model,
                "resume": resume,
                "rss_mb": get_rss_mb(),
            },
        )

        def _commit_plan(
            *,
            new_status: str | None = None,
            err_msg: str | None = None,
            clear_err: bool = False,
        ) -> dict[str, Any]:
            wdb = session_factory()
            try:
                p = _get_owned_plan(plan_id, user_id, wdb)
                p.stages_json = [dict(s) for s in stages]
                if new_status is not None:
                    p.status = new_status
                if clear_err:
                    p.error_message = None
                elif err_msg is not None:
                    p.error_message = err_msg[:500]
                p.updated_at = utcnow()
                wdb.commit()
                return _serialize_plan(_get_owned_plan(plan_id, user_id, wdb)).model_dump(mode="json")
            finally:
                wdb.close()

        try:
            ground_rgb = _load_rgb(stages[0]["image_path"], user_id, settings)
            current_rgb = _load_rgb(stages[n_last]["image_path"], user_id, settings)
            finished_rgb = current_rgb.copy()

            if len(stages) == 7:
                # 2-Peel Global Oil Washes (S6->S5, S5->S2) + SLIC-snapped OKLab Regional Compositing (S3, S4)
                if resume and _media_file_exists(stages[5].get("image_path"), user_id, settings):
                    s5_rgb = _load_rgb(stages[5]["image_path"], user_id, settings)
                    done += 1
                    job.publish(
                        {
                            "event": "stage_ready",
                            "stage_index": 5,
                            "image_path": stages[5]["image_path"],
                            "meta": {"skipped_resume": True},
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
                else:
                    t_stage = time.perf_counter()
                    peel5_prompt = (stages[6].get("reverse_peel_prompt") or "").strip() or (
                        "Subtract ONLY final crisp defining details, cross-area thin overlays, and pinpoint "
                        "impasto accents while keeping mid-sized forms and modeling intact."
                    )
                    job.publish(
                        {
                            "event": "peeling",
                            "stage_index": 5,
                            "from_stage": 6,
                            "label": f"Peeling Stage 6 → 5: {stages[6].get('title', '')}",
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
                    s5_rgb, meta5 = peel_painting_stage_vlm(
                        finished_rgb,
                        peel5_prompt,
                        ground_hex=ground_hex,
                        api_key=settings.gemini_api_key,
                        image_model=image_model,
                        target_stage_index=5,
                        total_stages=7,
                        finished_rgb=finished_rgb,
                        strategy_brief=strategy_brief,
                        cancel_event=job.cancel_event,
                        on_progress=job.publish,
                    )
                    old_p5 = stages[5].get("image_path")
                    stages[5]["image_path"] = _save_stage_jpeg(s5_rgb, user_id, settings)
                    _commit_plan()
                    _delete_layer_file(old_p5, user_id, settings)
                    LAYER_STAGE_DURATION.labels(stage_kind="gemini_peel", outcome="ok").observe(
                        time.perf_counter() - t_stage
                    )
                    done += 1
                    job.publish(
                        {
                            "event": "stage_ready",
                            "stage_index": 5,
                            "image_path": stages[5]["image_path"],
                            "meta": meta5,
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )

                if job.cancel_event.is_set():
                    raise LayerSimError("Render cancelled by user.", code="cancelled")

                if resume and _media_file_exists(stages[2].get("image_path"), user_id, settings):
                    s2_rgb = _load_rgb(stages[2]["image_path"], user_id, settings)
                    meta2: dict[str, Any] = {"skipped_resume": True}
                else:
                    t_stage = time.perf_counter()
                    s2_prompt = build_stage2_foundational_peel_prompt(stages, strategy_brief)
                    job.publish(
                        {
                            "event": "peeling",
                            "stage_index": 2,
                            "from_stage": 5,
                            "label": "Creating foundational oil washes & regional stages…",
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
                    s2_rgb, meta2 = peel_painting_stage_vlm(
                        s5_rgb,
                        s2_prompt,
                        ground_hex=ground_hex,
                        api_key=settings.gemini_api_key,
                        image_model=image_model,
                        target_stage_index=2,
                        total_stages=7,
                        finished_rgb=finished_rgb,
                        strategy_brief=strategy_brief,
                        cancel_event=job.cancel_event,
                        on_progress=job.publish,
                    )
                    old_p2 = stages[2].get("image_path")
                    stages[2]["image_path"] = _save_stage_jpeg(s2_rgb, user_id, settings)
                    _commit_plan()
                    _delete_layer_file(old_p2, user_id, settings)
                    LAYER_STAGE_DURATION.labels(stage_kind="gemini_peel", outcome="ok").observe(
                        time.perf_counter() - t_stage
                    )

                if job.cancel_event.is_set():
                    raise LayerSimError("Render cancelled by user.", code="cancelled")

                if (
                    resume
                    and _media_file_exists(stages[4].get("image_path"), user_id, settings)
                    and _media_file_exists(stages[3].get("image_path"), user_id, settings)
                ):
                    for r_idx in (4, 3):
                        done += 1
                        job.publish(
                            {
                                "event": "stage_ready",
                                "stage_index": r_idx,
                                "image_path": stages[r_idx]["image_path"],
                                "meta": {"skipped_resume": True},
                                "progress_pct": int(round((done / total_steps) * 100)),
                            }
                        )
                else:
                    t_comp = time.perf_counter()
                    s3_rgb, s4_rgb, comp_meta = compose_regional_stages_oklab(s2_rgb, s5_rgb, strategy_brief)
                    old_p4 = stages[4].get("image_path")
                    old_p3 = stages[3].get("image_path")
                    stages[4]["image_path"] = _save_stage_jpeg(s4_rgb, user_id, settings)
                    stages[3]["image_path"] = _save_stage_jpeg(s3_rgb, user_id, settings)
                    _commit_plan()
                    _delete_layer_file(old_p4, user_id, settings)
                    _delete_layer_file(old_p3, user_id, settings)
                    comp_ms = int(round((time.perf_counter() - t_comp) * 1000))
                    LAYER_STAGE_DURATION.labels(stage_kind="regional_composite", outcome="ok").observe(
                        max(0.0, time.perf_counter() - t_comp)
                    )
                    for r_idx in (4, 3):
                        done += 1
                        job.publish(
                            {
                                "event": "stage_ready",
                                "stage_index": r_idx,
                                "image_path": stages[r_idx]["image_path"],
                                "meta": {
                                    "source": "oklab_regional_composite",
                                    "composite": comp_meta,
                                    "timings_ms": {"total": comp_ms},
                                },
                                "progress_pct": int(round((done / total_steps) * 100)),
                            }
                        )

                done += 1
                job.publish(
                    {
                        "event": "stage_ready",
                        "stage_index": 2,
                        "image_path": stages[2]["image_path"],
                        "meta": meta2,
                        "progress_pct": int(round((done / total_steps) * 100)),
                    }
                )

                if (
                    resume
                    and _media_file_exists(stages[1].get("image_path"), user_id, settings)
                    and _media_file_exists(stages[1].get("line_drawing_path"), user_id, settings)
                ):
                    done += 1
                    job.publish(
                        {
                            "event": "stage_ready",
                            "stage_index": 1,
                            "image_path": stages[1]["image_path"],
                            "line_drawing_path": stages[1]["line_drawing_path"],
                            "meta": {"skipped_resume": True},
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
                else:
                    t_stage = time.perf_counter()
                    job.publish(
                        {
                            "event": "peeling",
                            "stage_index": 1,
                            "from_stage": 2,
                            "label": "Creating Stage 1 line drawing & wash from Stage 2…",
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
                    new_path, new_ld_path, old_path, old_ld_path = _refresh_stage1_from_blockin(
                        stages, s2_rgb, ground_rgb, user_id, settings
                    )
                    _commit_plan()
                    _delete_layer_file(old_path, user_id, settings)
                    _delete_layer_file(old_ld_path, user_id, settings)
                    stage_s = time.perf_counter() - t_stage
                    LAYER_STAGE_DURATION.labels(stage_kind="stage1_underdrawing", outcome="ok").observe(stage_s)
                    done += 1
                    job.publish(
                        {
                            "event": "stage_ready",
                            "stage_index": 1,
                            "image_path": new_path,
                            "line_drawing_path": new_ld_path,
                            "meta": {
                                "source": "blockin_underdrawing_wash",
                                "timings_ms": {"total": int(round(stage_s * 1000))},
                            },
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
            else:
                for k in range(n_last, 1, -1):
                    if job.cancel_event.is_set():
                        raise LayerSimError("Render cancelled by user.", code="cancelled")

                    target_idx = k - 1
                    t_stage = time.perf_counter()

                    # Resume support: reuse already-rendered stages on disk instead of re-spending Gemini calls
                    if resume:
                        has_stage_img = _media_file_exists(stages[target_idx].get("image_path"), user_id, settings)
                        has_stage1_ld = (
                            target_idx != 1
                            or _media_file_exists(stages[1].get("line_drawing_path"), user_id, settings)
                        )
                        if has_stage_img and has_stage1_ld:
                            current_rgb = _load_rgb(stages[target_idx]["image_path"], user_id, settings)
                            done += 1
                            _log.info("layer_stage_skipped_resume", extra={"plan_id": plan_id, "stage": target_idx})
                            ev_payload: dict[str, Any] = {
                                "event": "stage_ready",
                                "stage_index": target_idx,
                                "image_path": stages[target_idx]["image_path"],
                                "meta": {"skipped_resume": True},
                                "progress_pct": int(round((done / total_steps) * 100)),
                            }
                            if target_idx == 1 and stages[1].get("line_drawing_path"):
                                ev_payload["line_drawing_path"] = stages[1]["line_drawing_path"]
                            job.publish(ev_payload)
                            continue

                    if target_idx == 1:
                        job.publish(
                            {
                                "event": "peeling",
                                "stage_index": 1,
                                "from_stage": 2,
                                "label": "Creating Stage 1 line drawing & wash from Stage 2…",
                                "progress_pct": int(round((done / total_steps) * 100)),
                            }
                        )
                        new_path, new_ld_path, old_path, old_ld_path = _refresh_stage1_from_blockin(
                            stages, current_rgb, ground_rgb, user_id, settings
                        )
                        _commit_plan()
                        _delete_layer_file(old_path, user_id, settings)
                        _delete_layer_file(old_ld_path, user_id, settings)

                        stage_s = time.perf_counter() - t_stage
                        LAYER_STAGE_DURATION.labels(stage_kind="stage1_underdrawing", outcome="ok").observe(stage_s)
                        done += 1
                        job.publish(
                            {
                                "event": "stage_ready",
                                "stage_index": 1,
                                "image_path": new_path,
                                "line_drawing_path": new_ld_path,
                                "meta": {
                                    "source": "blockin_underdrawing_wash",
                                    "timings_ms": {"total": int(round(stage_s * 1000))},
                                },
                                "progress_pct": int(round((done / total_steps) * 100)),
                            }
                        )
                        continue

                    peel_prompt = (stages[k].get("reverse_peel_prompt") or "").strip()
                    if not peel_prompt:
                        peel_prompt = (
                            f"Subtract ONLY the paint strokes and elements added in stage '{stages[k].get('title', k)}', "
                            "and simplify ONLY the space left behind by any removed object into the continuous underlying "
                            "background wash—NEVER make up, add, or change any remaining structure."
                        )
                    job.publish(
                        {
                            "event": "peeling",
                            "stage_index": target_idx,
                            "from_stage": k,
                            "label": f"Peeling Stage {k} → {target_idx}: {stages[k].get('title', '')}",
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )
                    peeled_rgb, meta = peel_painting_stage_vlm(
                        current_rgb,
                        peel_prompt,
                        ground_hex=ground_hex,
                        api_key=settings.gemini_api_key,
                        image_model=image_model,
                        target_stage_index=target_idx,
                        total_stages=len(stages),
                        finished_rgb=finished_rgb,
                        strategy_brief=strategy_brief,
                        cancel_event=job.cancel_event,
                        on_progress=job.publish,
                    )
                    old_path = stages[target_idx].get("image_path")
                    new_path = _save_stage_jpeg(peeled_rgb, user_id, settings)
                    stages[target_idx]["image_path"] = new_path
                    current_rgb = peeled_rgb

                    _commit_plan()
                    _delete_layer_file(old_path, user_id, settings)

                    stage_s = time.perf_counter() - t_stage
                    LAYER_STAGE_DURATION.labels(stage_kind="gemini_peel", outcome="ok").observe(stage_s)
                    done += 1
                    job.publish(
                        {
                            "event": "stage_ready",
                            "stage_index": target_idx,
                            "image_path": new_path,
                            "meta": meta,
                            "progress_pct": int(round((done / total_steps) * 100)),
                        }
                    )

            final_plan_dict = _commit_plan(new_status="ready", clear_err=True)
            total_ms = int(round((time.perf_counter() - t_job) * 1000))
            _log.info(
                "layer_render_complete",
                extra={
                    "plan_id": plan_id,
                    "total_ms": total_ms,
                    "steps": done,
                    "resume": resume,
                    "rss_mb": get_rss_mb(),
                },
            )
            job.publish(
                {
                    "event": "complete",
                    "progress_pct": 100,
                    "total_ms": total_ms,
                    "plan": final_plan_dict,
                }
            )
        except LayerSimError as exc:
            total_ms = int(round((time.perf_counter() - t_job) * 1000))
            if exc.code == "cancelled":
                LAYER_STAGE_DURATION.labels(stage_kind="gemini_peel", outcome="cancelled").observe(
                    max(0.0, time.perf_counter() - t_job)
                )
                msg = "Render cancelled — already-rendered stages were saved."
                plan_dict = _commit_plan(new_status="cancelled", err_msg=msg)
                _log.info("layer_render_cancelled", extra={"plan_id": plan_id, "done_steps": done, "total_ms": total_ms})
                job.publish({"event": "cancelled", "code": "cancelled", "detail": msg, "plan": plan_dict})
            else:
                LAYER_STAGE_DURATION.labels(stage_kind="gemini_peel", outcome="error").observe(
                    max(0.0, time.perf_counter() - t_job)
                )
                plan_dict = _commit_plan(new_status="failed", err_msg=str(exc))
                _log.warning(
                    "layer_render_failed",
                    extra={
                        "plan_id": plan_id,
                        "code": exc.code,
                        "stage": exc.stage_index,
                        "model": exc.model,
                        "http_status": exc.http_status,
                        "retryable": exc.retryable,
                        "done_steps": done,
                        "total_ms": total_ms,
                        "err": str(exc),
                    },
                )
                job.publish(
                    {
                        "event": "error",
                        "code": exc.code,
                        "retryable": exc.retryable,
                        "stage_index": exc.stage_index,
                        "model": exc.model,
                        "detail": str(exc),
                        "plan": plan_dict,
                    }
                )
        except Exception as exc:
            total_ms = int(round((time.perf_counter() - t_job) * 1000))
            LAYER_STAGE_DURATION.labels(stage_kind="gemini_peel", outcome="crash").observe(
                max(0.0, time.perf_counter() - t_job)
            )
            err_text = f"Render failed unexpectedly (ref {req_id}): {exc}"
            plan_dict = _commit_plan(new_status="failed", err_msg=err_text)
            _log.exception(
                "layer_render_unhandled_error",
                extra={"plan_id": plan_id, "done_steps": done, "total_ms": total_ms},
            )
            job.publish(
                {
                    "event": "error",
                    "code": "internal_error",
                    "retryable": True,
                    "detail": err_text,
                    "plan": plan_dict,
                }
            )

    job, _created = job_manager.start_or_attach(
        plan_id=plan_id,
        user_id=user_id,
        request_id=req_id,
        resume=resume,
        worker_fn=_worker,
    )
    return job


@router.post("/api/layer-plans/{plan_id}/render-stream")
async def render_layer_plan_stream(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    resume: bool = Query(default=False),
) -> StreamingResponse:
    plan = _get_owned_plan(plan_id, user.id, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet. Try the bundled London demo ($0).",
        )
    _check_daily_limit(user, db, settings, allow_existing=True)
    job = _start_reverse_peel_job(plan, user, db, settings, resume=resume)
    return StreamingResponse(
        stream_job_sse(job, heartbeat_interval_s=12.0),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/layer-plans/{plan_id}/render", response_model=PaintingLayerPlanOut)
def render_layer_plan(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    resume: bool = Query(default=False),
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user.id, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet. Try the bundled London demo ($0).",
        )
    _check_daily_limit(user, db, settings, allow_existing=True)
    job = _start_reverse_peel_job(plan, user, db, settings, resume=resume)
    job.done_event.wait(timeout=420.0)
    snap = job.snapshot()
    if snap["status"] == "failed":
        raise HTTPException(status_code=502, detail=snap["error_detail"] or "Rendering failed.")
    if snap["status"] == "cancelled":
        raise HTTPException(status_code=409, detail=snap["error_detail"] or "Rendering cancelled.")
    return _serialize_plan(_get_owned_plan(plan.id, user.id, db))


@router.post("/api/layer-plans/{plan_id}/stages/{stage_index}/repeel", response_model=PaintingLayerPlanOut)
def repeel_layer_stage(
    plan_id: int,
    stage_index: int,
    payload: StageRepeelRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user.id, db)
    stages = [dict(s) for s in (plan.stages_json or [])]
    if stage_index < 1 or stage_index >= len(stages) - 1:
        raise HTTPException(status_code=400, detail="Only intermediate stages (1..N-1) can be re-peeled.")

    ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")

    if stage_index == 1:
        if len(stages) <= 2 or not stages[2].get("image_path"):
            raise HTTPException(status_code=400, detail="Stage 2 must be rendered before building Stage 1 lines & wash.")
        blockin_rgb = _load_rgb(stages[2]["image_path"], user.id, settings)
        if stages[0].get("image_path"):
            ground_rgb = _load_rgb(stages[0]["image_path"], user.id, settings)
        else:
            ground_rgb = render_toned_linen_ground(blockin_rgb.shape[1], blockin_rgb.shape[0], ground_hex)
            stages[0]["image_path"] = _save_stage_jpeg(ground_rgb, user.id, settings)
        _, _, old_s1_img, old_s1_ld = _refresh_stage1_from_blockin(
            stages, blockin_rgb, ground_rgb, user.id, settings
        )
        plan.stages_json = stages
        plan.status = "ready"
        plan.error_message = None
        plan.updated_at = utcnow()
        db.commit()
        _delete_layer_file(old_s1_img, user.id, settings)
        _delete_layer_file(old_s1_ld, user.id, settings)
        return _serialize_plan(_get_owned_plan(plan.id, user.id, db))

    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet.",
        )

    strategy_brief = plan.strategy_brief_json if isinstance(plan.strategy_brief_json, dict) else None
    source_idx = (
        5
        if (len(stages) == 7 and stage_index == 2 and _media_file_exists(stages[5].get("image_path"), user.id, settings))
        else stage_index + 1
    )
    if not stages[source_idx].get("image_path"):
        raise HTTPException(status_code=400, detail="The upper stage must be rendered first.")

    if payload.reverse_peel_prompt is not None:
        stages[source_idx]["reverse_peel_prompt"] = payload.reverse_peel_prompt.strip()
    if payload.quality_tier is not None:
        plan.quality_tier = payload.quality_tier

    image_model = _pick_image_model(plan.quality_tier, settings)
    t0 = time.perf_counter()

    def _ensure_ground_rgb(ref_w: int, ref_h: int) -> np.ndarray:
        if stages[0].get("image_path"):
            return _load_rgb(stages[0]["image_path"], user.id, settings)
        g_rgb = render_toned_linen_ground(ref_w, ref_h, ground_hex)
        stages[0]["image_path"] = _save_stage_jpeg(g_rgb, user.id, settings)
        return g_rgb

    def _recompose_and_save_3_4(s2_arr: np.ndarray, s5_arr: np.ndarray) -> None:
        s3_arr, s4_arr, _ = compose_regional_stages_oklab(s2_arr, s5_arr, strategy_brief)
        old_3 = stages[3].get("image_path")
        old_4 = stages[4].get("image_path")
        stages[3]["image_path"] = _save_stage_jpeg(s3_arr, user.id, settings)
        stages[4]["image_path"] = _save_stage_jpeg(s4_arr, user.id, settings)
        _delete_layer_file(old_3, user.id, settings)
        _delete_layer_file(old_4, user.id, settings)

    try:
        finished_rgb = (
            _load_rgb(stages[-1]["image_path"], user.id, settings)
            if stages[-1].get("image_path")
            else None
        )
        end_idx = 2 if payload.cascade else stage_index

        if len(stages) == 7:
            if stage_index == 5:
                s6_rgb = _load_rgb(stages[6]["image_path"], user.id, settings)
                prompt5 = (
                    payload.reverse_peel_prompt.strip()
                    if payload.reverse_peel_prompt and payload.reverse_peel_prompt.strip()
                    else (stages[6].get("reverse_peel_prompt") or "").strip()
                    or "Subtract ONLY final crisp defining details, thin overlays, and pinpoint impasto accents."
                )
                s5_rgb, _ = peel_painting_stage_vlm(
                    s6_rgb,
                    prompt5,
                    ground_hex=ground_hex,
                    api_key=settings.gemini_api_key,
                    image_model=image_model,
                    target_stage_index=5,
                    total_stages=7,
                    finished_rgb=finished_rgb,
                    strategy_brief=strategy_brief,
                )
                old_5 = stages[5].get("image_path")
                stages[5]["image_path"] = _save_stage_jpeg(s5_rgb, user.id, settings)
                _delete_layer_file(old_5, user.id, settings)
                if payload.cascade:
                    s2_prompt = build_stage2_foundational_peel_prompt(stages, strategy_brief)
                    s2_rgb, _ = peel_painting_stage_vlm(
                        s5_rgb,
                        s2_prompt,
                        ground_hex=ground_hex,
                        api_key=settings.gemini_api_key,
                        image_model=image_model,
                        target_stage_index=2,
                        total_stages=7,
                        finished_rgb=finished_rgb,
                        strategy_brief=strategy_brief,
                    )
                    old_2 = stages[2].get("image_path")
                    stages[2]["image_path"] = _save_stage_jpeg(s2_rgb, user.id, settings)
                    _delete_layer_file(old_2, user.id, settings)
                    _recompose_and_save_3_4(s2_rgb, s5_rgb)
                    g_rgb = _ensure_ground_rgb(s2_rgb.shape[1], s2_rgb.shape[0])
                    _, _, old_s1_img, old_s1_ld = _refresh_stage1_from_blockin(
                        stages, s2_rgb, g_rgb, user.id, settings
                    )
                    _delete_layer_file(old_s1_img, user.id, settings)
                    _delete_layer_file(old_s1_ld, user.id, settings)
                elif _media_file_exists(stages[2].get("image_path"), user.id, settings):
                    s2_rgb = _load_rgb(stages[2]["image_path"], user.id, settings)
                    _recompose_and_save_3_4(s2_rgb, s5_rgb)
            elif stage_index == 2:
                src_rgb = _load_rgb(stages[source_idx]["image_path"], user.id, settings)
                s2_prompt = (
                    payload.reverse_peel_prompt.strip()
                    if payload.reverse_peel_prompt and payload.reverse_peel_prompt.strip()
                    else build_stage2_foundational_peel_prompt(stages, strategy_brief)
                )
                s2_rgb, _ = peel_painting_stage_vlm(
                    src_rgb,
                    s2_prompt,
                    ground_hex=ground_hex,
                    api_key=settings.gemini_api_key,
                    image_model=image_model,
                    target_stage_index=2,
                    total_stages=7,
                    finished_rgb=finished_rgb,
                    strategy_brief=strategy_brief,
                )
                old_2 = stages[2].get("image_path")
                stages[2]["image_path"] = _save_stage_jpeg(s2_rgb, user.id, settings)
                _delete_layer_file(old_2, user.id, settings)
                if _media_file_exists(stages[5].get("image_path"), user.id, settings):
                    s5_rgb = _load_rgb(stages[5]["image_path"], user.id, settings)
                    _recompose_and_save_3_4(s2_rgb, s5_rgb)
                g_rgb = _ensure_ground_rgb(s2_rgb.shape[1], s2_rgb.shape[0])
                _, _, old_s1_img, old_s1_ld = _refresh_stage1_from_blockin(
                    stages, s2_rgb, g_rgb, user.id, settings
                )
                _delete_layer_file(old_s1_img, user.id, settings)
                _delete_layer_file(old_s1_ld, user.id, settings)
            elif payload.cascade and _media_file_exists(stages[5].get("image_path"), user.id, settings):
                s5_rgb = _load_rgb(stages[5]["image_path"], user.id, settings)
                s2_prompt = build_stage2_foundational_peel_prompt(stages, strategy_brief)
                s2_rgb, _ = peel_painting_stage_vlm(
                    s5_rgb,
                    s2_prompt,
                    ground_hex=ground_hex,
                    api_key=settings.gemini_api_key,
                    image_model=image_model,
                    target_stage_index=2,
                    total_stages=7,
                    finished_rgb=finished_rgb,
                    strategy_brief=strategy_brief,
                )
                old_2 = stages[2].get("image_path")
                stages[2]["image_path"] = _save_stage_jpeg(s2_rgb, user.id, settings)
                _delete_layer_file(old_2, user.id, settings)
                _recompose_and_save_3_4(s2_rgb, s5_rgb)
                g_rgb = _ensure_ground_rgb(s2_rgb.shape[1], s2_rgb.shape[0])
                _, _, old_s1_img, old_s1_ld = _refresh_stage1_from_blockin(
                    stages, s2_rgb, g_rgb, user.id, settings
                )
                _delete_layer_file(old_s1_img, user.id, settings)
                _delete_layer_file(old_s1_ld, user.id, settings)
            else:
                upper_rgb = _load_rgb(stages[stage_index + 1]["image_path"], user.id, settings)
                prompt = (stages[stage_index + 1].get("reverse_peel_prompt") or "").strip() or (
                    f"Subtract ONLY the paint strokes and elements added in stage '{stages[stage_index + 1].get('title', stage_index + 1)}'."
                )
                peeled_rgb, _ = peel_painting_stage_vlm(
                    upper_rgb,
                    prompt,
                    ground_hex=ground_hex,
                    api_key=settings.gemini_api_key,
                    image_model=image_model,
                    target_stage_index=stage_index,
                    total_stages=7,
                    finished_rgb=finished_rgb,
                    strategy_brief=strategy_brief,
                )
                _w1, w2, w3, _ = compute_spatial_zone_weights(upper_rgb, strategy_brief)
                active_w = (w2 if stage_index == 3 else w3)[..., None]
                blended = oklab_to_srgb(
                    (1.0 - active_w) * srgb_to_oklab(upper_rgb) + active_w * srgb_to_oklab(peeled_rgb)
                )
                blended = np.where(active_w <= 0.0, upper_rgb, np.where(active_w >= 1.0, peeled_rgb, blended)).astype(
                    np.uint8
                )
                old_path = stages[stage_index].get("image_path")
                stages[stage_index]["image_path"] = _save_stage_jpeg(blended, user.id, settings)
                _delete_layer_file(old_path, user.id, settings)
        else:
            current_rgb = _load_rgb(stages[source_idx]["image_path"], user.id, settings)
            for target_idx in range(stage_index, end_idx - 1, -1):
                upper_idx = target_idx + 1
                prompt = (stages[upper_idx].get("reverse_peel_prompt") or "").strip()
                if not prompt:
                    prompt = (
                        f"Subtract ONLY the paint strokes and elements added in stage '{stages[upper_idx].get('title', upper_idx)}', "
                        "and simplify ONLY the space left behind by any removed object into the continuous underlying "
                        "background wash—NEVER make up, add, or change any remaining structure."
                    )
                peeled_rgb, _ = peel_painting_stage_vlm(
                    current_rgb,
                    prompt,
                    ground_hex=ground_hex,
                    api_key=settings.gemini_api_key,
                    image_model=image_model,
                    target_stage_index=target_idx,
                    total_stages=len(stages),
                    finished_rgb=finished_rgb,
                    strategy_brief=strategy_brief,
                )
                old_path = stages[target_idx].get("image_path")
                stages[target_idx]["image_path"] = _save_stage_jpeg(peeled_rgb, user.id, settings)
                _delete_layer_file(old_path, user.id, settings)
                current_rgb = peeled_rgb

            if end_idx <= 2 <= stage_index:
                ground_rgb = _ensure_ground_rgb(current_rgb.shape[1], current_rgb.shape[0])
                _, _, old_s1_img, old_s1_ld = _refresh_stage1_from_blockin(
                    stages, current_rgb, ground_rgb, user.id, settings
                )
                _delete_layer_file(old_s1_img, user.id, settings)
                _delete_layer_file(old_s1_ld, user.id, settings)

        plan.stages_json = stages
        plan.status = "ready"
        plan.error_message = None
        plan.updated_at = utcnow()
        db.commit()
        _log.info(
            "layer_repeel_complete",
            extra={
                "plan_id": plan.id,
                "stage": stage_index,
                "cascade": payload.cascade,
                "elapsed_ms": int(round((time.perf_counter() - t0) * 1000)),
            },
        )
    except LayerSimError as exc:
        _log.warning(
            "layer_repeel_failed",
            extra={"plan_id": plan.id, "stage": stage_index, "code": exc.code, "err": str(exc)},
        )
        raise HTTPException(status_code=_map_layer_sim_http_status(exc), detail=str(exc)) from exc

    return _serialize_plan(_get_owned_plan(plan.id, user.id, db))


@router.delete("/api/layer-plans/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_layer_plan(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    plan = _get_owned_plan(plan_id, user.id, db)
    job_manager.cancel(plan.id, user.id)
    files: list[str] = []
    for stage in plan.stages_json or []:
        if isinstance(stage, dict):
            if isinstance(stage.get("image_path"), str):
                files.append(stage["image_path"])
            if isinstance(stage.get("line_drawing_path"), str):
                files.append(stage["line_drawing_path"])
    db.delete(plan)
    db.commit()
    for path in files:
        _delete_layer_file(path, user.id, settings)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
