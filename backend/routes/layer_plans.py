"""API routes for Step 3: Layered Painting Simulator (Phase 1 VLM Strategist + Phase 2 Reverse Peel)."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Any

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import StreamingResponse
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from backend.auth import get_current_user
from backend.config import Settings, get_settings
from backend.db import get_db
from backend.layer_simulator_engine import (
    LayerSimError,
    analyze_painting_layers_vlm,
    get_demo_layer_plan,
    peel_painting_stage_vlm,
    render_toned_linen_ground,
)
from backend.models import Artwork, PaintingLayerPlan, User, utcnow
from backend.schemas import (
    LayerPlanAnalyzeRequest,
    LayerPlanUpdateRequest,
    PaintingLayerPlanOut,
    StageRepeelRequest,
)

router = APIRouter(tags=["layer simulator"])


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


def _load_rgb(image_path: str, user_id: int, settings: Settings) -> np.ndarray:
    path = _resolve_image_file(image_path, user_id, settings)
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="Source artwork image not found on disk.")
    return np.array(Image.open(path).convert("RGB"), dtype=np.uint8)


def _save_stage_jpeg(rgb: np.ndarray, user_id: int, settings: Settings) -> str:
    user_dir = settings.layer_plans_dir / str(user_id)
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.jpg"
    Image.fromarray(rgb).save(user_dir / filename, format="JPEG", quality=92)
    return f"/api/media/layer_plans/{filename}"


def _delete_layer_file(image_path: str | None, user_id: int, settings: Settings) -> None:
    if not image_path or not image_path.startswith("/api/media/layer_plans/"):
        return
    target = settings.layer_plans_dir / str(user_id) / Path(image_path).name
    if target.is_file():
        target.unlink(missing_ok=True)


def _get_owned_artwork(artwork_id: int, user: User, db: Session) -> Artwork:
    artwork = db.scalar(
        select(Artwork)
        .options(selectinload(Artwork.line_drawings))
        .where(Artwork.id == artwork_id, Artwork.user_id == user.id)
    )
    if artwork is None:
        raise HTTPException(status_code=404, detail="Artwork not found.")
    return artwork


def _get_owned_plan(plan_id: int, user: User, db: Session) -> PaintingLayerPlan:
    plan = db.scalar(
        select(PaintingLayerPlan)
        .options(selectinload(PaintingLayerPlan.artwork).selectinload(Artwork.line_drawings))
        .where(PaintingLayerPlan.id == plan_id, PaintingLayerPlan.user_id == user.id)
    )
    if plan is None:
        raise HTTPException(status_code=404, detail="Layer plan not found.")
    return plan


def _serialize_plan(plan: PaintingLayerPlan) -> PaintingLayerPlanOut:
    latest_ld = None
    if plan.artwork and plan.artwork.line_drawings:
        latest_ld = plan.artwork.line_drawings[0].image_path
    return PaintingLayerPlanOut(
        id=plan.id,
        artwork_id=plan.artwork_id,
        title=plan.title,
        quality_tier=plan.quality_tier,
        status=plan.status,
        artist_summary=plan.artist_summary,
        ground_json=plan.ground_json or {},
        stages_json=plan.stages_json or [],
        error_message=plan.error_message,
        is_demo=False,
        line_drawing_path=latest_ld,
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


def _sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event)}\n\n"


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
    return _serialize_plan(_get_owned_plan(plan_id, user, db))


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
    try:
        result = analyze_painting_layers_vlm(
            artwork_rgb,
            api_key=settings.gemini_api_key,
            planner_model=settings.gemini_planner_model,
            target_stages=payload.target_stages,
        )
    except LayerSimError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    h, w = artwork_rgb.shape[:2]
    ground_hex = result["ground"]["hex"]
    ground_rgb = render_toned_linen_ground(w, h, ground_hex)
    ground_path = _save_stage_jpeg(ground_rgb, user.id, settings)

    stages = result["stages"]
    stages[0]["image_path"] = ground_path
    stages[-1]["image_path"] = artwork.image_path

    plan = PaintingLayerPlan(
        user_id=user.id,
        artwork_id=artwork.id,
        title=f"{artwork.title} · Layer Plan",
        quality_tier=payload.quality_tier,
        status="planned",
        artist_summary=result["artist_summary"],
        ground_json=result["ground"],
        stages_json=stages,
    )
    db.add(plan)
    db.commit()
    return _serialize_plan(_get_owned_plan(plan.id, user, db))


@router.put("/api/layer-plans/{plan_id}", response_model=PaintingLayerPlanOut)
def update_layer_plan(
    plan_id: int,
    payload: LayerPlanUpdateRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user, db)
    old_ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")

    if payload.title is not None:
        plan.title = payload.title.strip()
    if payload.quality_tier is not None:
        plan.quality_tier = payload.quality_tier
    if payload.artist_summary is not None:
        plan.artist_summary = payload.artist_summary.strip()
    if payload.ground_json is not None:
        plan.ground_json = payload.ground_json.model_dump()

    stages = [dict(s) for s in (plan.stages_json or [])]
    if payload.stages_json is not None:
        if len(payload.stages_json) < 3:
            raise HTTPException(status_code=400, detail="A painting plan needs at least 3 stages.")
        stages = []
        for idx, s in enumerate(payload.stages_json):
            d = s.model_dump()
            d["stage_index"] = idx
            stages.append(d)
        if stages:
            stages[-1]["image_path"] = plan.artwork.image_path

    # Re-render Stage 0 procedural ground if ground hex changed
    new_ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")
    if stages and new_ground_hex.upper() != str(old_ground_hex).upper():
        old_s0 = stages[0].get("image_path")
        artwork_rgb = _load_rgb(plan.artwork.image_path, user.id, settings)
        ground_rgb = render_toned_linen_ground(artwork_rgb.shape[1], artwork_rgb.shape[0], new_ground_hex)
        stages[0]["image_path"] = _save_stage_jpeg(ground_rgb, user.id, settings)
        _delete_layer_file(old_s0, user.id, settings)

    plan.stages_json = stages
    plan.updated_at = utcnow()
    db.commit()
    return _serialize_plan(_get_owned_plan(plan.id, user, db))


def _run_reverse_peel_generator(
    plan: PaintingLayerPlan,
    user: User,
    db: Session,
    settings: Settings,
):
    stages = [dict(s) for s in (plan.stages_json or [])]
    if len(stages) < 3:
        raise HTTPException(status_code=400, detail="Plan needs at least 3 stages to render.")

    n_last = len(stages) - 1
    ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")
    image_model = _pick_image_model(plan.quality_tier, settings)

    # Ensure Stage 0 ground and Stage N finished artwork paths are set
    stages[-1]["image_path"] = plan.artwork.image_path
    if not stages[0].get("image_path"):
        art_rgb = _load_rgb(plan.artwork.image_path, user.id, settings)
        g_rgb = render_toned_linen_ground(art_rgb.shape[1], art_rgb.shape[0], ground_hex)
        stages[0]["image_path"] = _save_stage_jpeg(g_rgb, user.id, settings)

    plan.status = "rendering"
    plan.error_message = None
    plan.stages_json = stages
    db.commit()

    def _gen():
        total_steps = max(1, n_last - 1)
        done = 0
        try:
            current_rgb = _load_rgb(stages[n_last]["image_path"], user.id, settings)
            for k in range(n_last, 1, -1):
                target_idx = k - 1
                peel_prompt = (stages[k].get("reverse_peel_prompt") or "").strip()
                if not peel_prompt:
                    peel_prompt = (
                        f"Remove only the paint strokes added in stage '{stages[k].get('title', k)}', "
                        "preserving continuous background brushwork underneath."
                    )
                yield _sse(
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
                )
                old_path = stages[target_idx].get("image_path")
                new_path = _save_stage_jpeg(peeled_rgb, user.id, settings)
                stages[target_idx]["image_path"] = new_path
                current_rgb = peeled_rgb

                plan.stages_json = [dict(s) for s in stages]
                plan.updated_at = utcnow()
                db.commit()
                _delete_layer_file(old_path, user.id, settings)

                done += 1
                yield _sse(
                    {
                        "event": "stage_ready",
                        "stage_index": target_idx,
                        "image_path": new_path,
                        "meta": meta,
                        "progress_pct": int(round((done / total_steps) * 100)),
                    }
                )

            plan.status = "ready"
            plan.error_message = None
            plan.updated_at = utcnow()
            db.commit()
            yield _sse(
                {
                    "event": "complete",
                    "progress_pct": 100,
                    "plan": _serialize_plan(_get_owned_plan(plan.id, user, db)).model_dump(mode="json"),
                }
            )
        except Exception as exc:
            plan.status = "failed"
            plan.error_message = str(exc)[:500]
            plan.updated_at = utcnow()
            db.commit()
            yield _sse({"event": "error", "detail": str(exc)})

    return _gen


@router.post("/api/layer-plans/{plan_id}/render-stream")
def render_layer_plan_stream(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> StreamingResponse:
    plan = _get_owned_plan(plan_id, user, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet. Try the bundled London demo ($0).",
        )
    _check_daily_limit(user, db, settings, allow_existing=True)
    gen_factory = _run_reverse_peel_generator(plan, user, db, settings)
    return StreamingResponse(
        gen_factory(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/layer-plans/{plan_id}/render", response_model=PaintingLayerPlanOut)
def render_layer_plan(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet. Try the bundled London demo ($0).",
        )
    _check_daily_limit(user, db, settings, allow_existing=True)
    gen_factory = _run_reverse_peel_generator(plan, user, db, settings)
    last_error: str | None = None
    for chunk in gen_factory():
        if chunk.startswith("data: "):
            ev = json.loads(chunk[6:].strip())
            if ev.get("event") == "error":
                last_error = ev.get("detail") or "Rendering failed."
    if last_error:
        raise HTTPException(status_code=502, detail=last_error)
    return _serialize_plan(_get_owned_plan(plan.id, user, db))


@router.post("/api/layer-plans/{plan_id}/stages/{stage_index}/repeel", response_model=PaintingLayerPlanOut)
def repeel_layer_stage(
    plan_id: int,
    stage_index: int,
    payload: StageRepeelRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PaintingLayerPlanOut:
    plan = _get_owned_plan(plan_id, user, db)
    if not settings.gemini_configured:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured yet.",
        )

    stages = [dict(s) for s in (plan.stages_json or [])]
    if stage_index < 1 or stage_index >= len(stages) - 1:
        raise HTTPException(status_code=400, detail="Only intermediate stages (1..N-1) can be re-peeled.")

    source_idx = stage_index + 1
    if not stages[source_idx].get("image_path"):
        raise HTTPException(status_code=400, detail="The upper stage must be rendered first.")

    if payload.reverse_peel_prompt is not None:
        stages[source_idx]["reverse_peel_prompt"] = payload.reverse_peel_prompt.strip()
    if payload.quality_tier is not None:
        plan.quality_tier = payload.quality_tier

    ground_hex = (plan.ground_json or {}).get("hex", "#C99A6E")
    image_model = _pick_image_model(plan.quality_tier, settings)

    try:
        current_rgb = _load_rgb(stages[source_idx]["image_path"], user.id, settings)
        end_idx = 1 if payload.cascade else stage_index
        for target_idx in range(stage_index, end_idx - 1, -1):
            upper_idx = target_idx + 1
            prompt = (stages[upper_idx].get("reverse_peel_prompt") or "").strip()
            if not prompt:
                prompt = f"Remove only the paint added in '{stages[upper_idx].get('title', upper_idx)}'."
            peeled_rgb, _ = peel_painting_stage_vlm(
                current_rgb,
                prompt,
                ground_hex=ground_hex,
                api_key=settings.gemini_api_key,
                image_model=image_model,
            )
            old_path = stages[target_idx].get("image_path")
            stages[target_idx]["image_path"] = _save_stage_jpeg(peeled_rgb, user.id, settings)
            _delete_layer_file(old_path, user.id, settings)
            current_rgb = peeled_rgb

        plan.stages_json = stages
        plan.status = "ready"
        plan.error_message = None
        plan.updated_at = utcnow()
        db.commit()
    except LayerSimError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return _serialize_plan(_get_owned_plan(plan.id, user, db))


@router.delete("/api/layer-plans/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_layer_plan(
    plan_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    plan = _get_owned_plan(plan_id, user, db)
    files: list[str] = []
    for stage in plan.stages_json or []:
        if isinstance(stage, dict) and isinstance(stage.get("image_path"), str):
            files.append(stage["image_path"])
    db.delete(plan)
    db.commit()
    for path in files:
        _delete_layer_file(path, user.id, settings)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
