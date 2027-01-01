"""FastAPI routes for the Paint Mixer studio UI and outbound Shed Agent protocol."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, joinedload, sessionmaker

from backend.auth import get_current_user, get_optional_user
from backend.background_jobs import ComputeJob, compute_job_manager
from backend.db import get_db
from backend.observability import ctx_request_id
from backend.mixer_engine import (
    default_guest_channels,
    default_pigment_definitions,
    fit_gravimetric,
    fit_tinting_from_feedback,
    ks_from_reflectance,
    normalize_hex,
    parse_spectral_payload,
    solve_recipe,
    spectrum_to_lab_and_hex,
    STANDARD_WAVELENGTHS,
)
from backend.mixer_hardware import (
    DEFAULT_SIM_STATE,
    MixerHardwareError,
    NotArmedError,
    ShedOfflineError,
    append_wire_log,
    channel_remaining_ml,
    ensure_user_mixer_setup,
    generate_agent_token,
    get_abort_event,
    hash_agent_token,
    run_simulator_dispense,
    send_direct_moonraker_estop,
    send_direct_moonraker_gcode,
    serialize_calibration,
    serialize_channel,
    serialize_config,
    serialize_pigment,
    serialize_session,
    simulate_scale_shot,
    update_channel_sim,
    update_sim_settings,
)
from backend.models import (
    MixerCalibration,
    MixerChannel,
    MixerConfig,
    MixerPigment,
    MixerSession,
    User,
    utcnow,
)
import numpy as np

router = APIRouter(tags=["paint mixer"])


# --- Request DTOs ---


class RecipePreviewIn(BaseModel):
    target_hex: str = Field(default="#C89275")
    volume_ml: float = Field(default=1.0, ge=0.05, le=50.0)
    illuminant: str = Field(default="D65")


class MixSessionCreateIn(RecipePreviewIn):
    name: str | None = Field(default=None, max_length=200)
    starred: bool = False
    dispense_mode: str = Field(default="remote_tray")
    auto_dispense: bool = False
    background: bool = False


class ChannelUpdateIn(BaseModel):
    enabled: bool | None = None
    pigment_id: int | None = None
    syringe_capacity_ml: float | None = Field(default=None, gt=0.5, le=100.0)
    barrel_inner_diameter_mm: float | None = Field(default=None, gt=4.0, le=40.0)
    tip_gauge: str | None = None
    max_stroke_mm: float | None = Field(default=None, gt=5.0, le=200.0)
    ml_per_mm: float | None = Field(default=None, gt=0.01, le=2.0)
    prime_mm: float | None = Field(default=None, ge=0.0, le=10.0)
    extrude_mm_s: float | None = Field(default=None, gt=0.05, le=20.0)
    dwell_ms: int | None = Field(default=None, ge=0, le=10000)
    retract_mm: float | None = Field(default=None, ge=0.0, le=10.0)
    retract_mm_s: float | None = Field(default=None, gt=0.1, le=30.0)


class PigmentCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    brand: str = Field(default="Custom Oil", max_length=120)
    colour_index: str | None = Field(default=None, max_length=32)
    display_hex: str = Field(default="#B47238")
    density_g_per_ml: float = Field(default=1.45, gt=0.1, le=10.0)
    tinting_strength: float = Field(default=1.0, gt=0.01, le=20.0)


class ConfigUpdateIn(BaseModel):
    adapter_type: str | None = None
    shed_endpoint_url: str | None = None
    camera_snapshot_url: str | None = None
    uncapped_warn_hours: int | None = Field(default=None, ge=1, le=168)
    min_dispensable_ml: float | None = Field(default=None, gt=0.001, lt=0.5)
    sparsity_weight: float | None = Field(default=None, ge=0.0, le=5.0)
    saunderson_k1: float | None = Field(default=None, ge=0.0, le=0.2)
    saunderson_k2: float | None = Field(default=None, ge=0.0, le=0.9)
    dispense_mode: str | None = None
    speed_multiplier: float | None = Field(default=None, ge=0.5, le=20.0)
    latency_ms: int | None = Field(default=None, ge=0, le=2000)


class ScaleShotIn(BaseModel):
    channel_id: int
    volume_ml: float = Field(default=0.20, ge=0.02, le=5.0)


class GravimetricShotItem(BaseModel):
    requested_ml: float
    measured_g: float


class GravimetricIn(BaseModel):
    channel_id: int
    shots: list[GravimetricShotItem]
    ooze_observed: bool = False
    notes: str | None = None


class ManualTintingIn(BaseModel):
    pigment_id: int
    tinting_strength: float = Field(gt=0.01, le=20.0)
    notes: str | None = None


class PostMixFeedbackIn(BaseModel):
    session_id: int
    observed_hex: str
    notes: str | None = None


class SpectralImportIn(BaseModel):
    pigment_id: int
    raw_data: str
    format: str = "auto"
    notes: str | None = None


class AgentHeartbeatIn(BaseModel):
    armed_button_state: str | None = None
    firmware: str | None = None


class AgentProgressIn(BaseModel):
    channel_label: str
    phase: str
    position_mm: float | None = None
    blob: dict[str, Any] | None = None
    wire_message: str | None = None
    fault_message: str | None = None


class AgentCompleteIn(BaseModel):
    status: str = "waiting_on_palette"
    fault_message: str | None = None


# --- Helpers ---


def _authenticate_agent(
    db: Session,
    authorization: str | None,
) -> MixerConfig:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing shed device bearer token.")
    raw = authorization.split(" ", 1)[1].strip()
    if not raw:
        raise HTTPException(status_code=401, detail="Empty shed device token.")
    token_hash = hash_agent_token(raw)
    cfg = db.scalar(select(MixerConfig).where(MixerConfig.agent_token_hash == token_hash))
    if cfg is None:
        raise HTTPException(status_code=401, detail="Invalid shed device token.")
    return cfg


def _get_user_channel(db: Session, user: User, channel_id: int) -> MixerChannel:
    ch = db.scalar(
        select(MixerChannel)
        .where(MixerChannel.id == channel_id, MixerChannel.user_id == user.id)
        .options(joinedload(MixerChannel.pigment))
    )
    if ch is None:
        raise HTTPException(status_code=404, detail="Channel not found.")
    return ch


def _get_user_pigment(db: Session, user: User, pigment_id: int) -> MixerPigment:
    pig = db.scalar(select(MixerPigment).where(MixerPigment.id == pigment_id, MixerPigment.user_id == user.id))
    if pig is None:
        raise HTTPException(status_code=404, detail="Pigment profile not found.")
    return pig


def _get_user_session(db: Session, user: User, session_id: int) -> MixerSession:
    ms = db.scalar(select(MixerSession).where(MixerSession.id == session_id, MixerSession.user_id == user.id))
    if ms is None:
        raise HTTPException(status_code=404, detail="Mix session not found.")
    return ms


def _build_state_payload(db: Session, user: User) -> dict[str, Any]:
    cfg, pigments, channels = ensure_user_mixer_setup(db, user)
    sessions = list(
        db.scalars(
            select(MixerSession)
            .where(MixerSession.user_id == user.id)
            .order_by(desc(MixerSession.starred), desc(MixerSession.created_at))
            .limit(30)
        )
    )
    calibrations = list(
        db.scalars(
            select(MixerCalibration)
            .where(MixerCalibration.user_id == user.id)
            .options(joinedload(MixerCalibration.pigment), joinedload(MixerCalibration.channel))
            .order_by(desc(MixerCalibration.applied_at), desc(MixerCalibration.id))
            .limit(20)
        )
    )
    return {
        "authenticated": True,
        "config": serialize_config(cfg),
        "pigments": [serialize_pigment(p) for p in pigments],
        "channels": [serialize_channel(c) for c in channels],
        "sessions": [serialize_session(s) for s in sessions],
        "calibrations": [serialize_calibration(r) for r in calibrations],
    }


def _execute_dispense(
    db: Session,
    cfg: MixerConfig,
    ms: MixerSession,
    channels: list[MixerChannel],
    mode: str,
    step_only: bool = False,
) -> MixerSession:
    if mode == "remote_tray" and cfg.shed_armed_state != "armed":
        raise HTTPException(
            status_code=409,
            detail=f"Shed is not armed for remote dispensing (currently: {cfg.shed_armed_state}). "
            "Uncap active syringes, seat the 4–6 mm waiting palette tray, and click Arm Shed first.",
        )

    items = [dict(it) for it in (ms.items_json or [])]
    if step_only:
        pending_indices = [i for i, it in enumerate(items) if it.get("dispense_status") == "pending"]
        if not pending_indices:
            return ms
        target_indices = [pending_indices[0]]
    else:
        for it in items:
            it["dispense_status"] = "pending"
        ms.items_json = items
        target_indices = None

    ms.dispense_mode = mode
    by_id = {ch.id: ch for ch in channels}

    if cfg.adapter_type == "simulator":
        try:
            return run_simulator_dispense(db, cfg, ms, by_id, item_indices=target_indices, simulate_delay=False)
        except ShedOfflineError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except MixerHardwareError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    if cfg.adapter_type == "shed_agent":
        ms.status = "queued_for_agent"
        ms.fault_message = None
        cfg.shed_armed_state = "dispensing"
        append_wire_log(cfg, "TX", f"QUEUED Mix #{ms.id} ({ms.target_hex}, {ms.requested_volume_ml} mL) for outbound Shed Agent")
        db.commit()
        return ms

    # direct_moonraker (optional local LAN dev mode)
    cfg.shed_armed_state = "dispensing"
    ms.status = "dispensing"
    db.commit()
    try:
        idxs = target_indices if target_indices is not None else list(range(len(items)))
        for idx in idxs:
            it = items[idx]
            ch = by_id[int(it["channel_id"])]
            stroke_mm = round(float(it["volume_ml"]) / max(ch.ml_per_mm, 0.001), 3)
            script = (
                f"DISPENSE_CHANNEL CHANNEL={ch.driver_axis_key} START_MM={ch.current_position_mm:.3f} "
                f"PRIME_MM={ch.prime_mm:.3f} EXTRUDE_MM={stroke_mm:.3f} EXTRUDE_SPEED={ch.extrude_mm_s:.2f} "
                f"DWELL_MS={ch.dwell_ms} RETRACT_MM={ch.retract_mm:.3f} RETRACT_SPEED={ch.retract_mm_s:.2f}"
            )
            send_direct_moonraker_gcode(cfg.shed_endpoint_url, script)
            ch.current_position_mm = round(min(ch.max_stroke_mm, ch.current_position_mm + stroke_mm), 3)
            it["dispense_status"] = "completed"
        ms.items_json = items
        ms.status = "waiting_on_palette"
        ms.dispensed_at = utcnow()
        cfg.shed_armed_state = "waiting_on_palette"
        db.commit()
        return ms
    except ShedOfflineError as exc:
        ms.status = "faulted"
        ms.fault_message = str(exc)
        cfg.shed_armed_state = "fault"
        db.commit()
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# --- Public / Guest-Capable Preview + Bootstrap ---


@router.get("/api/mixer/bootstrap")
def get_mixer_bootstrap(
    user: Annotated[User | None, Depends(get_optional_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    if user is None:
        return {
            "authenticated": False,
            "config": {
                "adapter_type": "simulator",
                "shed_endpoint_url": "http://127.0.0.1:7125",
                "has_agent_token": False,
                "agent_token_prefix": None,
                "agent_online": False,
                "shed_armed_state": "armed",
                "uncapped_elapsed_hours": 0.0,
                "uncapped_overdue": False,
                "uncapped_warn_hours": 12,
                "min_dispensable_ml": 0.010,
                "sparsity_weight": 0.12,
                "saunderson_k1": 0.04,
                "saunderson_k2": 0.60,
                "dispense_mode": "remote_tray",
                "wifi_online": True,
                "latency_ms": 18,
                "speed_multiplier": 3.0,
                "palette_blobs": [],
                "last_scale_reading_g": None,
                "wire_log": [],
            },
            "pigments": [{**p, "id": i + 1, "calibration_version": 1} for i, p in enumerate(default_pigment_definitions())],
            "channels": [
                {
                    **ch,
                    "remaining_ml": ch["syringe_capacity_ml"],
                    "remaining_pct": 100.0,
                    "cap_installed": False,
                    "homed": True,
                    "phase": "idle",
                }
                for ch in default_guest_channels()
            ],
            "sessions": [],
            "calibrations": [],
        }

    return _build_state_payload(db, user)


@router.post("/api/mixer/preview")
def preview_recipe(
    payload: RecipePreviewIn,
    user: Annotated[User | None, Depends(get_optional_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    try:
        hex_norm = normalize_hex(payload.target_hex)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if user is None:
        channels = default_guest_channels()
        return solve_recipe(channels, hex_norm, volume_ml=payload.volume_ml, illuminant=payload.illuminant)

    cfg, _, ch_models = ensure_user_mixer_setup(db, user)
    channels = [serialize_channel(c) for c in ch_models]
    return solve_recipe(
        channels,
        hex_norm,
        volume_ml=payload.volume_ml,
        illuminant=payload.illuminant,
        min_dispensable_ml=cfg.min_dispensable_ml,
        sparsity_weight=cfg.sparsity_weight,
        k1=cfg.saunderson_k1,
        k2=cfg.saunderson_k2,
    )


# --- Authenticated User Mixer Routes (Strict user.id ownership) ---


def _start_background_dispense(
    db: Session,
    user: User,
    cfg: MixerConfig,
    ms: MixerSession,
    mode: str,
    step_only: bool = False,
) -> ComputeJob:
    if mode == "remote_tray" and cfg.shed_armed_state != "armed":
        raise HTTPException(
            status_code=409,
            detail=f"Shed is not armed for remote dispensing (currently: {cfg.shed_armed_state}). "
            "Uncap active syringes, seat the 4–6 mm waiting palette tray, and click Arm Shed first.",
        )

    items = [dict(it) for it in (ms.items_json or [])]
    if step_only:
        pending_indices = [i for i, it in enumerate(items) if it.get("dispense_status") == "pending"]
        target_indices: list[int] | None = [pending_indices[0]] if pending_indices else []
    else:
        for it in items:
            it["dispense_status"] = "pending"
        ms.items_json = items
        target_indices = None

    if cfg.adapter_type == "simulator":
        sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
        if not sim.get("wifi_online", True):
            append_wire_log(cfg, "ERR", "Shed Wi-Fi unreachable (offline)")
            db.commit()
            raise HTTPException(
                status_code=503,
                detail="Simulated shed Wi-Fi is offline. Restore Wi-Fi in Virtual Shed Bench.",
            )

    ms.dispense_mode = mode
    ms.status = "dispensing"
    ms.fault_message = None
    cfg.shed_armed_state = "dispensing"
    db.commit()

    session_factory = sessionmaker(bind=db.get_bind(), autoflush=False, autocommit=False, expire_on_commit=False)
    user_id = user.id
    session_id = ms.id
    adapter_type = cfg.adapter_type
    mix_name = ms.name or f"Mix {ms.target_hex}"
    req_id = ctx_request_id.get()

    def _worker(job: ComputeJob) -> None:
        wdb = session_factory()
        try:
            w_user = wdb.get(User, user_id)
            if w_user is None:
                job.publish({"event": "error", "code": "user_missing", "http_status": 404, "detail": "User not found."})
                return
            w_cfg, _, w_channels = ensure_user_mixer_setup(wdb, w_user)
            w_ms = _get_user_session(wdb, w_user, session_id)
            by_id = {ch.id: ch for ch in w_channels}

            if adapter_type == "simulator":
                def _prog(pct: int, msg: str, meta: dict[str, Any]) -> None:
                    if job.cancel_event.is_set():
                        get_abort_event(user_id).set()
                    job.publish({"event": "progress", "progress_pct": pct, "label": msg, "meta": meta})

                run_simulator_dispense(
                    wdb,
                    w_cfg,
                    w_ms,
                    by_id,
                    item_indices=target_indices,
                    simulate_delay=True,
                    on_progress=_prog,
                )
            else:
                # direct_moonraker background execution
                abort_ev = get_abort_event(user_id)
                abort_ev.clear()
                w_items = [dict(it) for it in (w_ms.items_json or [])]
                idxs = target_indices if target_indices is not None else list(range(len(w_items)))
                total = max(1, len(idxs))
                try:
                    for step_i, idx in enumerate(idxs):
                        if job.cancel_event.is_set() or abort_ev.is_set():
                            w_ms.status = "aborted"
                            w_ms.fault_message = "Stopped via Emergency Stop."
                            w_cfg.shed_armed_state = "disarmed"
                            wdb.commit()
                            break
                        it = w_items[idx]
                        ch = by_id[int(it["channel_id"])]
                        job.publish(
                            {
                                "event": "progress",
                                "progress_pct": max(5, int(round((step_i / total) * 100))),
                                "label": f"Sending {ch.label} command to Moonraker…",
                            }
                        )
                        stroke_mm = round(float(it["volume_ml"]) / max(ch.ml_per_mm, 0.001), 3)
                        script = (
                            f"DISPENSE_CHANNEL CHANNEL={ch.driver_axis_key} START_MM={ch.current_position_mm:.3f} "
                            f"PRIME_MM={ch.prime_mm:.3f} EXTRUDE_MM={stroke_mm:.3f} EXTRUDE_SPEED={ch.extrude_mm_s:.2f} "
                            f"DWELL_MS={ch.dwell_ms} RETRACT_MM={ch.retract_mm:.3f} RETRACT_SPEED={ch.retract_mm_s:.2f}"
                        )
                        send_direct_moonraker_gcode(w_cfg.shed_endpoint_url, script)
                        ch.current_position_mm = round(min(ch.max_stroke_mm, ch.current_position_mm + stroke_mm), 3)
                        it["dispense_status"] = "completed"
                        w_ms.items_json = w_items
                        wdb.commit()
                    else:
                        w_ms.status = "waiting_on_palette"
                        w_ms.dispensed_at = utcnow()
                        w_cfg.shed_armed_state = "waiting_on_palette"
                        wdb.commit()
                except ShedOfflineError as exc:
                    w_ms.status = "faulted"
                    w_ms.fault_message = str(exc)
                    w_cfg.shed_armed_state = "fault"
                    wdb.commit()

            wdb.refresh(w_ms)
            payload_out = {"session": serialize_session(w_ms), "state": _build_state_payload(wdb, w_user)}
            job.result_json = payload_out
            if w_ms.status == "aborted":
                job.publish(
                    {
                        "event": "cancelled",
                        "code": "cancelled",
                        "detail": w_ms.fault_message or "Dispense aborted.",
                    }
                )
            elif w_ms.status == "faulted":
                job.publish(
                    {
                        "event": "error",
                        "code": "mixer_fault",
                        "http_status": 503 if "Wi-Fi" in (w_ms.fault_message or "") or "Moonraker" in (w_ms.fault_message or "") else 409,
                        "detail": w_ms.fault_message or "Dispense faulted.",
                    }
                )
            else:
                job.publish(
                    {
                        "event": "complete",
                        "progress_pct": 100,
                        "label": "Dispense complete — waiting on palette tray",
                    }
                )
        finally:
            wdb.close()

    job, _created = compute_job_manager.start_or_attach(
        kind="mixer_dispense",
        owner_key=f"user:{user_id}",
        title=mix_name,
        dedupe_key=f"mixer:{session_id}",
        request_id=req_id,
        initial_label="Starting shed dispense…",
        worker_fn=_worker,
    )
    return job


@router.post("/api/mixer/sessions", status_code=201)
def create_mix_session(
    payload: MixSessionCreateIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    try:
        hex_norm = normalize_hex(payload.target_hex)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cfg, _, ch_models = ensure_user_mixer_setup(db, user)
    solved = solve_recipe(
        [serialize_channel(c) for c in ch_models],
        hex_norm,
        volume_ml=payload.volume_ml,
        illuminant=payload.illuminant,
        min_dispensable_ml=cfg.min_dispensable_ml,
        sparsity_weight=cfg.sparsity_weight,
        k1=cfg.saunderson_k1,
        k2=cfg.saunderson_k2,
    )

    mode = payload.dispense_mode if payload.dispense_mode in ("remote_tray", "batch", "stepped") else cfg.dispense_mode
    ms = MixerSession(
        user_id=user.id,
        name=payload.name,
        starred=payload.starred,
        target_hex=solved["target_hex"],
        illuminant=solved["illuminant"],
        requested_volume_ml=solved["requested_volume_ml"],
        predicted_hex=solved["predicted_hex"],
        predicted_lab_json=solved["predicted_lab"],
        predicted_delta_e00=solved["predicted_delta_e00"],
        out_of_gamut=solved["out_of_gamut"],
        gamut_note=solved["gamut_note"],
        quantum_warning=solved["quantum_warning"],
        recommended_min_batch_ml=solved["recommended_min_batch_ml"],
        dispense_mode=mode,
        status="draft",
        items_json=solved["items"],
    )
    db.add(ms)
    db.commit()
    db.refresh(ms)

    job_snap = None
    if payload.auto_dispense:
        if payload.background and cfg.adapter_type in ("simulator", "direct_moonraker"):
            job = _start_background_dispense(db, user, cfg, ms, mode=mode, step_only=(mode == "stepped"))
            job_snap = job.snapshot()
        else:
            _execute_dispense(db, cfg, ms, ch_models, mode=mode, step_only=(mode == "stepped"))

    if job_snap is not None:
        db.expire_all()
        ms = _get_user_session(db, user, ms.id)
    out = {"session": serialize_session(ms), "state": _build_state_payload(db, user)}
    if job_snap is not None:
        out["job"] = job_snap
    return out


@router.post("/api/mixer/sessions/{session_id}/dispense")
def dispense_mix_session(
    session_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    dispense_mode: str = "remote_tray",
    step_only: bool = False,
    background: bool = False,
) -> dict[str, Any]:
    cfg, _, ch_models = ensure_user_mixer_setup(db, user)
    ms = _get_user_session(db, user, session_id)
    mode = dispense_mode if dispense_mode in ("remote_tray", "batch", "stepped") else ms.dispense_mode
    job_snap = None
    if background and cfg.adapter_type in ("simulator", "direct_moonraker"):
        job = _start_background_dispense(db, user, cfg, ms, mode=mode, step_only=step_only)
        job_snap = job.snapshot()
    else:
        _execute_dispense(db, cfg, ms, ch_models, mode=mode, step_only=step_only)
    if job_snap is not None:
        db.expire_all()
        ms = _get_user_session(db, user, ms.id)
    out = {"session": serialize_session(ms), "state": _build_state_payload(db, user)}
    if job_snap is not None:
        out["job"] = job_snap
    return out


@router.post("/api/mixer/sessions/{session_id}/star")
def toggle_star_session(
    session_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    ms = _get_user_session(db, user, session_id)
    ms.starred = not ms.starred
    db.commit()
    return {"session": serialize_session(ms), "state": _build_state_payload(db, user)}


@router.post("/api/mixer/sessions/{session_id}/collect")
def collect_palette_session(
    session_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ms = _get_user_session(db, user, session_id)
    ms.status = "collected"
    cfg.shed_armed_state = "disarmed"
    cfg.shed_armed_at = None
    update_sim_settings(cfg, {"palette_blobs": []})
    db.commit()
    return {"session": serialize_session(ms), "state": _build_state_payload(db, user)}


@router.patch("/api/mixer/channels/{channel_id}")
def update_channel(
    channel_id: int,
    payload: ChannelUpdateIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    ch = _get_user_channel(db, user, channel_id)
    data = payload.model_dump(exclude_unset=True)
    if "pigment_id" in data and data["pigment_id"] is not None:
        _get_user_pigment(db, user, data["pigment_id"])
    for key, val in data.items():
        setattr(ch, key, val)
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/channels/{channel_id}/home")
def home_channel(
    channel_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ch = _get_user_channel(db, user, channel_id)
    ch.current_position_mm = 0.0
    update_channel_sim(ch, {"homed": True, "phase": "idle"})
    append_wire_log(cfg, "TX", f"HOME {ch.label}")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/channels/{channel_id}/jog")
def jog_channel(
    channel_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    delta_mm: float = 2.0,
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ch = _get_user_channel(db, user, channel_id)
    delta = max(-20.0, min(20.0, delta_mm))
    ch.current_position_mm = round(max(0.0, min(ch.max_stroke_mm, ch.current_position_mm + delta)), 3)
    update_channel_sim(ch, {"homed": ch.current_position_mm == 0.0})
    append_wire_log(cfg, "TX", f"JOG {ch.label} {delta:+.2f}mm -> {ch.current_position_mm:.2f}mm")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/channels/{channel_id}/refill")
def refill_channel(
    channel_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ch = _get_user_channel(db, user, channel_id)
    ch.primed_origin_mm = round(max(0.0, min(15.0, ch.current_position_mm)), 3)
    update_channel_sim(ch, {"cap_installed": False, "phase": "idle"})
    append_wire_log(cfg, "SYS", f"{ch.label} refilled & primed ({channel_remaining_ml(ch):.2f} mL ready)")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/pigments", status_code=201)
def create_pigment(
    payload: PigmentCreateIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    try:
        hex_norm = normalize_hex(payload.display_hex)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    r_est = [min(0.9, 0.05 + (0.35 * abs(np.sin(i * 0.16)))) for i in range(31)]
    k_spec, s_spec = ks_from_reflectance(r_est)
    pig = MixerPigment(
        user_id=user.id,
        name=payload.name.strip(),
        brand=payload.brand.strip(),
        colour_index=payload.colour_index.strip() if payload.colour_index else None,
        display_hex=hex_norm,
        density_g_per_ml=payload.density_g_per_ml,
        tinting_strength=payload.tinting_strength,
        wavelengths_json=STANDARD_WAVELENGTHS,
        k_spectrum_json=k_spec,
        s_spectrum_json=s_spec,
    )
    db.add(pig)
    db.commit()
    return _build_state_payload(db, user)


# --- Hardware Config, Arming, Abort, Device Token & Simulator Controls ---


@router.patch("/api/mixer/config")
def update_mixer_config(
    payload: ConfigUpdateIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    data = payload.model_dump(exclude_unset=True)
    sim_updates: dict[str, Any] = {}
    for k in ("speed_multiplier", "latency_ms"):
        if k in data and data[k] is not None:
            sim_updates[k] = data.pop(k)
    if "adapter_type" in data and data["adapter_type"] not in ("simulator", "shed_agent", "direct_moonraker"):
        raise HTTPException(status_code=400, detail="Unsupported adapter_type.")
    for key, val in data.items():
        setattr(cfg, key, val)
    if sim_updates:
        update_sim_settings(cfg, sim_updates)
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/hardware/arm")
def arm_shed(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    cfg.shed_armed_state = "armed"
    cfg.shed_armed_at = utcnow()
    append_wire_log(cfg, "SYS", "Shed ARMED (caps off, 4–6 mm tray seated)")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/hardware/disarm")
def disarm_shed(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    cfg.shed_armed_state = "disarmed"
    cfg.shed_armed_at = None
    append_wire_log(cfg, "SYS", "Shed DISARMED (caps installed)")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/hardware/abort")
def emergency_stop(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, channels = ensure_user_mixer_setup(db, user)
    get_abort_event(user.id).set()
    if cfg.adapter_type == "direct_moonraker":
        send_direct_moonraker_estop(cfg.shed_endpoint_url)
    for ch in channels:
        update_channel_sim(ch, {"phase": "idle"})
    queued = list(
        db.scalars(
            select(MixerSession).where(
                MixerSession.user_id == user.id,
                MixerSession.status.in_(["queued_for_agent", "dispensing"]),
            )
        )
    )
    for ms in queued:
        ms.status = "aborted"
        ms.fault_message = "Stopped via Emergency Stop."
    cfg.shed_armed_state = "disarmed"
    append_wire_log(cfg, "TX", "PRIORITY ABORT / M112 (Emergency Stop)")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/hardware/agent-token")
def rotate_agent_token(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    raw_token, token_hash, prefix = generate_agent_token()
    cfg.agent_token_hash = token_hash
    cfg.agent_token_prefix = prefix
    db.commit()
    return {"token": raw_token, "prefix": prefix, "state": _build_state_payload(db, user)}


@router.post("/api/mixer/simulator/toggle-cap/{channel_id}")
def simulator_toggle_cap(
    channel_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ch = _get_user_channel(db, user, channel_id)
    new_val = not bool((ch.simulator_json or {}).get("cap_installed"))
    update_channel_sim(ch, {"cap_installed": new_val})
    append_wire_log(cfg, "SIM", f"{ch.label} cap {'PUT ON (StallGuard fault armed)' if new_val else 'REMOVED'}")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/simulator/toggle-wifi")
def simulator_toggle_wifi(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    curr = bool((cfg.simulator_json or {}).get("wifi_online", True))
    update_sim_settings(cfg, {"wifi_online": not curr})
    append_wire_log(cfg, "SIM", f"Shed Wi-Fi switched {'OFFLINE' if curr else 'ONLINE'}")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/simulator/clear-palette")
def simulator_clear_palette(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    update_sim_settings(cfg, {"palette_blobs": []})
    if cfg.shed_armed_state == "waiting_on_palette":
        cfg.shed_armed_state = "armed"
        cfg.shed_armed_at = utcnow()
    append_wire_log(cfg, "SIM", "Virtual waiting palette tray cleared")
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/simulator/clear-log")
def simulator_clear_log(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    update_sim_settings(cfg, {"wire_log": []})
    db.commit()
    return _build_state_payload(db, user)


# --- Calibration & 1-Click Rollback ---


@router.post("/api/mixer/calibrations/simulate-scale")
def calibration_simulate_scale(
    payload: ScaleShotIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ch = _get_user_channel(db, user, payload.channel_id)
    try:
        shot = simulate_scale_shot(db, cfg, ch, payload.volume_ml)
    except ShedOfflineError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"shot": shot, "state": _build_state_payload(db, user)}


@router.post("/api/mixer/calibrations/gravimetric")
def calibration_gravimetric(
    payload: GravimetricIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    ch = _get_user_channel(db, user, payload.channel_id)
    pig = ch.pigment
    shots = [
        {
            "requested_ml": s.requested_ml,
            "stroke_mm": round(s.requested_ml / max(ch.ml_per_mm, 0.001), 3),
            "measured_g": s.measured_g,
        }
        for s in payload.shots
    ]
    prev = {
        "ml_per_mm": ch.ml_per_mm,
        "retract_mm": ch.retract_mm,
        "density_g_per_ml": pig.density_g_per_ml if pig else None,
    }
    try:
        fitted = fit_gravimetric(
            shots,
            current_density=pig.density_g_per_ml if pig else 1.45,
            current_retract_mm=ch.retract_mm,
            ooze_observed=payload.ooze_observed,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ch.ml_per_mm = fitted["ml_per_mm"]
    ch.retract_mm = fitted["retract_mm"]
    if pig:
        pig.density_g_per_ml = fitted["density_g_per_ml"]

    rec = MixerCalibration(
        user_id=user.id,
        kind="gravimetric",
        channel_id=ch.id,
        pigment_id=pig.id if pig else None,
        notes=payload.notes or f"Gravimetric fit ({len(shots)} shots{', ooze corrected' if payload.ooze_observed else ''})",
        input_json={"shots": shots, "ooze_observed": payload.ooze_observed},
        previous_json=prev,
        applied_json=fitted,
        applied_at=utcnow(),
    )
    db.add(rec)
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/calibrations/manual-tinting")
def calibration_manual_tinting(
    payload: ManualTintingIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    pig = _get_user_pigment(db, user, payload.pigment_id)
    prev = {
        "tinting_strength": pig.tinting_strength,
        "calibration_version": pig.calibration_version,
    }
    new_t = round(payload.tinting_strength, 3)
    pig.tinting_strength = new_t
    pig.calibration_version += 1
    rec = MixerCalibration(
        user_id=user.id,
        kind="manual_tinting",
        pigment_id=pig.id,
        notes=payload.notes or f"Manual tinting strength {prev['tinting_strength']} -> {new_t}",
        input_json={"tinting_strength": new_t},
        previous_json=prev,
        applied_json={"tinting_strength": new_t, "calibration_version": pig.calibration_version},
        applied_at=utcnow(),
    )
    db.add(rec)
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/calibrations/post-mix-feedback")
def calibration_post_mix_feedback(
    payload: PostMixFeedbackIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    ms = _get_user_session(db, user, payload.session_id)
    active_items = [it for it in (ms.items_json or []) if float(it.get("volume_ml", 0)) > 0]
    if not active_items:
        raise HTTPException(status_code=400, detail="Mix session has no active items.")

    pig_map = {
        p.id: p
        for p in db.scalars(select(MixerPigment).where(MixerPigment.user_id == user.id))
    }
    comps = []
    for it in active_items:
        p = pig_map.get(int(it["pigment_id"]))
        if not p:
            continue
        comps.append({
            "pigment": p,
            "k_spectrum": p.k_spectrum_json,
            "s_spectrum": p.s_spectrum_json,
            "tinting_strength": p.tinting_strength,
            "weight": float(it["volume_ml"]),
        })
    if not comps:
        raise HTTPException(status_code=400, detail="Pigments for this mix were removed.")

    # Choose dominant non-white chromatic pigment
    non_white = [i for i, c in enumerate(comps) if c["pigment"].colour_index != "PW6"]
    target_idx = max(non_white, key=lambda i: comps[i]["weight"]) if non_white else 0
    target_pig: MixerPigment = comps[target_idx]["pigment"]

    try:
        obs_hex = normalize_hex(payload.observed_hex)
        new_t, res_de = fit_tinting_from_feedback(
            comps, target_idx, obs_hex, illuminant=ms.illuminant, k1=cfg.saunderson_k1, k2=cfg.saunderson_k2
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    prev = {"tinting_strength": target_pig.tinting_strength, "calibration_version": target_pig.calibration_version}
    target_pig.tinting_strength = new_t
    target_pig.calibration_version += 1
    ms.observed_feedback_json = {"observed_hex": obs_hex, "notes": payload.notes, "residual_delta_e00": res_de}

    rec = MixerCalibration(
        user_id=user.id,
        kind="post_mix_feedback",
        pigment_id=target_pig.id,
        notes=payload.notes or f"Feedback from Mix #{ms.id} (observed {obs_hex}, residual ΔE00 {res_de})",
        input_json={"session_id": ms.id, "observed_hex": obs_hex, "residual_delta_e00": res_de},
        previous_json=prev,
        applied_json={"tinting_strength": new_t, "calibration_version": target_pig.calibration_version},
        applied_at=utcnow(),
    )
    db.add(rec)
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/calibrations/spectral-import")
def calibration_spectral_import(
    payload: SpectralImportIn,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    cfg, _, _ = ensure_user_mixer_setup(db, user)
    pig = _get_user_pigment(db, user, payload.pigment_id)
    try:
        parsed = parse_spectral_payload(payload.raw_data, fmt=payload.format)
    except (ValueError, Exception) as exc:
        raise HTTPException(status_code=400, detail=f"Spectral import error: {exc}") from exc

    prev = {
        "k_spectrum_json": pig.k_spectrum_json,
        "s_spectrum_json": pig.s_spectrum_json,
        "display_hex": pig.display_hex,
        "calibration_version": pig.calibration_version,
    }
    k_spec, s_spec = ks_from_reflectance(
        parsed["reflectance"], s_spectrum=pig.s_spectrum_json, k1=cfg.saunderson_k1, k2=cfg.saunderson_k2
    )
    _, new_hex = spectrum_to_lab_and_hex(np.array(parsed["reflectance"]))
    pig.k_spectrum_json = k_spec
    pig.s_spectrum_json = s_spec
    pig.display_hex = new_hex
    pig.calibration_version += 1

    rec = MixerCalibration(
        user_id=user.id,
        kind="spectral_fit",
        pigment_id=pig.id,
        notes=payload.notes or f"Spectral R(λ) import ({parsed['specular_mode']})",
        input_json=parsed,
        previous_json=prev,
        applied_json={"display_hex": new_hex, "calibration_version": pig.calibration_version},
        applied_at=utcnow(),
    )
    db.add(rec)
    db.commit()
    return _build_state_payload(db, user)


@router.post("/api/mixer/calibrations/{calibration_id}/rollback")
def calibration_rollback(
    calibration_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    rec = db.scalar(
        select(MixerCalibration)
        .where(MixerCalibration.id == calibration_id, MixerCalibration.user_id == user.id)
        .options(joinedload(MixerCalibration.pigment), joinedload(MixerCalibration.channel))
    )
    if rec is None:
        raise HTTPException(status_code=404, detail="Calibration record not found.")
    if rec.rolled_back_at is not None:
        raise HTTPException(status_code=400, detail="Calibration already rolled back.")

    prev = rec.previous_json or {}
    if rec.kind == "gravimetric" and rec.channel:
        if prev.get("ml_per_mm") is not None:
            rec.channel.ml_per_mm = float(prev["ml_per_mm"])
        if prev.get("retract_mm") is not None:
            rec.channel.retract_mm = float(prev["retract_mm"])
        if rec.pigment and prev.get("density_g_per_ml") is not None:
            rec.pigment.density_g_per_ml = float(prev["density_g_per_ml"])
    elif rec.pigment:
        for attr in ("tinting_strength", "display_hex", "calibration_version", "k_spectrum_json", "s_spectrum_json"):
            if attr in prev and prev[attr] is not None:
                setattr(rec.pigment, attr, prev[attr])

    rec.rolled_back_at = utcnow()
    db.commit()
    return _build_state_payload(db, user)


# --- Outbound Shed Agent Protocol (/api/mixer/agent/*) ---


@router.post("/api/mixer/agent/heartbeat")
def agent_heartbeat(
    payload: AgentHeartbeatIn,
    db: Annotated[Session, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    cfg = _authenticate_agent(db, authorization)
    cfg.agent_last_seen_at = utcnow()
    if payload.armed_button_state in ("armed", "disarmed") and cfg.shed_armed_state != "dispensing":
        cfg.shed_armed_state = payload.armed_button_state
        cfg.shed_armed_at = utcnow() if payload.armed_button_state == "armed" else None

    job = db.scalar(
        select(MixerSession)
        .where(MixerSession.user_id == cfg.user_id, MixerSession.status == "queued_for_agent")
        .order_by(MixerSession.created_at)
    )
    job_payload = None
    if job is not None:
        channels = {
            c.id: c
            for c in db.scalars(select(MixerChannel).where(MixerChannel.user_id == cfg.user_id))
        }
        job.status = "dispensing"
        cfg.shed_armed_state = "dispensing"
        steps = []
        for it in (job.items_json or []):
            ch = channels.get(int(it["channel_id"]))
            if not ch:
                continue
            steps.append({
                **it,
                "start_mm": ch.current_position_mm,
                "prime_mm": ch.prime_mm,
                "extrude_mm_s": ch.extrude_mm_s,
                "dwell_ms": ch.dwell_ms,
                "retract_mm": ch.retract_mm,
                "retract_mm_s": ch.retract_mm_s,
            })
        job_payload = {
            "job_id": job.id,
            "target_hex": job.target_hex,
            "dispense_mode": job.dispense_mode,
            "steps": steps,
        }

    abort_pending = get_abort_event(cfg.user_id).is_set()
    if abort_pending:
        get_abort_event(cfg.user_id).clear()

    db.commit()
    return {
        "ok": True,
        "shed_armed_state": cfg.shed_armed_state,
        "abort": abort_pending,
        "job": job_payload,
    }


@router.post("/api/mixer/agent/jobs/{job_id}/progress")
def agent_job_progress(
    job_id: int,
    payload: AgentProgressIn,
    db: Annotated[Session, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    cfg = _authenticate_agent(db, authorization)
    cfg.agent_last_seen_at = utcnow()
    ms = db.scalar(select(MixerSession).where(MixerSession.id == job_id, MixerSession.user_id == cfg.user_id))
    if ms is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    ch = db.scalar(
        select(MixerChannel).where(MixerChannel.user_id == cfg.user_id, MixerChannel.label == payload.channel_label)
    )
    if ch:
        if payload.position_mm is not None:
            ch.current_position_mm = round(min(ch.max_stroke_mm, max(0.0, payload.position_mm)), 3)
        update_channel_sim(ch, {"phase": "idle" if payload.phase == "completed" else payload.phase})

    items = [dict(it) for it in (ms.items_json or [])]
    for it in items:
        if it.get("channel_label") == payload.channel_label:
            it["dispense_status"] = payload.phase
    ms.items_json = items

    if payload.blob:
        sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
        blobs = list(sim.get("palette_blobs", []))
        blobs.append(payload.blob)
        sim["palette_blobs"] = blobs[-18:]
        cfg.simulator_json = sim

    if payload.wire_message:
        append_wire_log(cfg, "RX", payload.wire_message)
    if payload.fault_message:
        ms.fault_message = payload.fault_message

    db.commit()
    return {"ok": True, "abort": get_abort_event(cfg.user_id).is_set()}


@router.post("/api/mixer/agent/jobs/{job_id}/complete")
def agent_job_complete(
    job_id: int,
    payload: AgentCompleteIn,
    db: Annotated[Session, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    cfg = _authenticate_agent(db, authorization)
    cfg.agent_last_seen_at = utcnow()
    ms = db.scalar(select(MixerSession).where(MixerSession.id == job_id, MixerSession.user_id == cfg.user_id))
    if ms is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    final_status = payload.status if payload.status in ("waiting_on_palette", "aborted", "faulted") else "waiting_on_palette"
    ms.status = final_status
    ms.fault_message = payload.fault_message
    if final_status == "waiting_on_palette":
        ms.dispensed_at = utcnow()
        cfg.shed_armed_state = "waiting_on_palette"
    elif final_status == "faulted":
        cfg.shed_armed_state = "fault"
    else:
        cfg.shed_armed_state = "disarmed"

    append_wire_log(cfg, "SYS", f"Shed agent finished job #{job_id}: {final_status}")
    db.commit()
    return {"ok": True}
