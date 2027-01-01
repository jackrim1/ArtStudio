"""Hardware orchestration, Virtual Shed Simulator, Direct Moonraker HTTP, and Shed Agent queue helpers."""

from __future__ import annotations

import hashlib
import math
import random
import secrets
import threading
import time
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from backend.mixer_engine import DEFAULT_CHANNEL_LAYOUT, default_pigment_definitions
from backend.models import (
    MixerCalibration,
    MixerChannel,
    MixerConfig,
    MixerPigment,
    MixerSession,
    User,
    utcnow,
)

DEFAULT_SIM_STATE: dict[str, Any] = {
    "wifi_online": True,
    "latency_ms": 18,
    "speed_multiplier": 3.0,
    "palette_blobs": [],
    "last_scale_reading_g": None,
    "last_scale_channel_label": None,
    "wire_log": [],
}

DEFAULT_CHANNEL_SIM: dict[str, Any] = {
    "cap_installed": False,
    "homed": True,
    "phase": "idle",
}


class MixerHardwareError(Exception):
    pass


class ShedOfflineError(MixerHardwareError):
    pass


class NotArmedError(MixerHardwareError):
    pass


class StallFaultError(MixerHardwareError):
    def __init__(self, channel_label: str, message: str | None = None):
        self.channel_label = channel_label
        super().__init__(
            message or f"Blocked nozzle / forgotten tip cap detected by StallGuard on {channel_label}"
        )


class AbortedError(MixerHardwareError):
    pass


# Per-user abort flags so Emergency Stop preempts an active dispense immediately
_abort_flags: dict[int, threading.Event] = {}
_abort_lock = threading.Lock()


def get_abort_event(user_id: int) -> threading.Event:
    with _abort_lock:
        ev = _abort_flags.get(user_id)
        if ev is None:
            ev = threading.Event()
            _abort_flags[user_id] = ev
        return ev


def hash_agent_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_agent_token() -> tuple[str, str, str]:
    raw = f"asmix_{secrets.token_urlsafe(24)}"
    return raw, hash_agent_token(raw), raw[:12]


def ensure_user_mixer_setup(db: Session, user: User) -> tuple[MixerConfig, list[MixerPigment], list[MixerChannel]]:
    """Idempotently initialize a user's mixer config, 9 artist oil pigments, and 6 syringes."""
    config = db.scalar(select(MixerConfig).where(MixerConfig.user_id == user.id))
    if config is None:
        config = MixerConfig(
            user_id=user.id,
            adapter_type="simulator",
            shed_endpoint_url="http://127.0.0.1:7125",
            shed_armed_state="armed",
            shed_armed_at=utcnow(),
            simulator_json=dict(DEFAULT_SIM_STATE),
        )
        db.add(config)
        db.flush()

    pigments = list(
        db.scalars(select(MixerPigment).where(MixerPigment.user_id == user.id).order_by(MixerPigment.id))
    )
    if not pigments:
        by_ci: dict[str, MixerPigment] = {}
        for defn in default_pigment_definitions():
            p = MixerPigment(
                user_id=user.id,
                name=defn["name"],
                brand=defn["brand"],
                colour_index=defn["colour_index"],
                display_hex=defn["display_hex"],
                density_g_per_ml=defn["density_g_per_ml"],
                tinting_strength=defn["tinting_strength"],
                wavelengths_json=defn["wavelengths_nm"],
                k_spectrum_json=defn["k_spectrum"],
                s_spectrum_json=defn["s_spectrum"],
                metadata_json=defn["metadata"],
            )
            db.add(p)
            pigments.append(p)
            if defn["colour_index"]:
                by_ci[defn["colour_index"]] = p
        db.flush()
    else:
        by_ci = {p.colour_index: p for p in pigments if p.colour_index}

    channels = list(
        db.scalars(
            select(MixerChannel)
            .where(MixerChannel.user_id == user.id)
            .options(joinedload(MixerChannel.pigment))
            .order_by(MixerChannel.position)
        )
    )
    if not channels:
        for spec in DEFAULT_CHANNEL_LAYOUT:
            pos = spec["position"]
            ml_per_mm = round((math.pi * ((spec["id_mm"] / 2.0) ** 2)) / 1000.0, 4)
            ch = MixerChannel(
                user_id=user.id,
                position=pos,
                label=f"CH{pos}",
                driver_axis_key=f"ch{pos}",
                enabled=True,
                pigment_id=by_ci.get(spec["colour_index"]).id if spec["colour_index"] in by_ci else None,
                syringe_capacity_ml=spec["capacity_ml"],
                barrel_inner_diameter_mm=spec["id_mm"],
                tip_gauge=spec["tip_gauge"],
                max_stroke_mm=spec["max_stroke_mm"],
                ml_per_mm=ml_per_mm,
                prime_mm=0.45,
                retract_mm=0.45,
                simulator_json=dict(DEFAULT_CHANNEL_SIM),
            )
            db.add(ch)
            channels.append(ch)
        db.commit()
        channels = list(
            db.scalars(
                select(MixerChannel)
                .where(MixerChannel.user_id == user.id)
                .options(joinedload(MixerChannel.pigment))
                .order_by(MixerChannel.position)
            )
        )
    else:
        db.commit()

    return config, pigments, channels


def channel_remaining_ml(ch: MixerChannel) -> float:
    used = max(0.0, (ch.current_position_mm - ch.primed_origin_mm) * ch.ml_per_mm)
    return round(max(0.0, ch.syringe_capacity_ml - used), 3)


def channel_remaining_pct(ch: MixerChannel) -> float:
    if ch.syringe_capacity_ml <= 0:
        return 0.0
    return round(max(0.0, min(100.0, (channel_remaining_ml(ch) / ch.syringe_capacity_ml) * 100.0)), 1)


def serialize_pigment(p: MixerPigment) -> dict[str, Any]:
    return {
        "id": p.id,
        "name": p.name,
        "brand": p.brand,
        "colour_index": p.colour_index,
        "display_hex": p.display_hex,
        "density_g_per_ml": p.density_g_per_ml,
        "tinting_strength": p.tinting_strength,
        "wavelengths_nm": p.wavelengths_json,
        "k_spectrum": p.k_spectrum_json,
        "s_spectrum": p.s_spectrum_json,
        "calibration_version": p.calibration_version,
        "metadata": p.metadata_json,
    }


def serialize_channel(ch: MixerChannel) -> dict[str, Any]:
    sim = {**DEFAULT_CHANNEL_SIM, **(ch.simulator_json or {})}
    return {
        "id": ch.id,
        "position": ch.position,
        "label": ch.label,
        "driver_axis_key": ch.driver_axis_key,
        "enabled": ch.enabled,
        "pigment_id": ch.pigment_id,
        "pigment": serialize_pigment(ch.pigment) if ch.pigment else None,
        "syringe_capacity_ml": ch.syringe_capacity_ml,
        "barrel_inner_diameter_mm": ch.barrel_inner_diameter_mm,
        "tip_gauge": ch.tip_gauge,
        "max_stroke_mm": ch.max_stroke_mm,
        "ml_per_mm": ch.ml_per_mm,
        "current_position_mm": ch.current_position_mm,
        "primed_origin_mm": ch.primed_origin_mm,
        "remaining_ml": channel_remaining_ml(ch),
        "remaining_pct": channel_remaining_pct(ch),
        "prime_mm": ch.prime_mm,
        "extrude_mm_s": ch.extrude_mm_s,
        "dwell_ms": ch.dwell_ms,
        "retract_mm": ch.retract_mm,
        "retract_mm_s": ch.retract_mm_s,
        "cap_installed": bool(sim.get("cap_installed")),
        "homed": bool(sim.get("homed", True)),
        "phase": str(sim.get("phase", "idle")),
    }


def serialize_config(cfg: MixerConfig) -> dict[str, Any]:
    sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
    now = utcnow()
    elapsed_hours = 0.0
    if cfg.shed_armed_at and cfg.shed_armed_state in ("armed", "waiting_on_palette"):
        armed_at = cfg.shed_armed_at
        if armed_at.tzinfo is None:
            armed_at = armed_at.replace(tzinfo=timezone.utc)
        elapsed_hours = round(max(0.0, (now - armed_at).total_seconds() / 3600.0), 1)

    agent_online = False
    if cfg.agent_last_seen_at:
        seen = cfg.agent_last_seen_at
        if seen.tzinfo is None:
            seen = seen.replace(tzinfo=timezone.utc)
        agent_online = (now - seen).total_seconds() < 25.0

    wifi_online = bool(sim.get("wifi_online", True)) if cfg.adapter_type == "simulator" else agent_online
    return {
        "adapter_type": cfg.adapter_type,
        "shed_endpoint_url": cfg.shed_endpoint_url,
        "has_agent_token": bool(cfg.agent_token_hash),
        "agent_token_prefix": cfg.agent_token_prefix,
        "agent_online": agent_online,
        "agent_last_seen_at": cfg.agent_last_seen_at.isoformat() if cfg.agent_last_seen_at else None,
        "shed_armed_state": cfg.shed_armed_state,
        "shed_armed_at": cfg.shed_armed_at.isoformat() if cfg.shed_armed_at else None,
        "uncapped_elapsed_hours": elapsed_hours,
        "uncapped_overdue": cfg.shed_armed_state == "armed" and elapsed_hours >= cfg.uncapped_warn_hours,
        "uncapped_warn_hours": cfg.uncapped_warn_hours,
        "camera_snapshot_url": cfg.camera_snapshot_url,
        "min_dispensable_ml": cfg.min_dispensable_ml,
        "sparsity_weight": cfg.sparsity_weight,
        "saunderson_k1": cfg.saunderson_k1,
        "saunderson_k2": cfg.saunderson_k2,
        "dispense_mode": cfg.dispense_mode,
        "wifi_online": wifi_online,
        "latency_ms": int(sim.get("latency_ms", 18)),
        "speed_multiplier": float(sim.get("speed_multiplier", 3.0)),
        "palette_blobs": list(sim.get("palette_blobs", [])),
        "last_scale_reading_g": sim.get("last_scale_reading_g"),
        "last_scale_channel_label": sim.get("last_scale_channel_label"),
        "wire_log": list(sim.get("wire_log", [])),
    }


def serialize_session(ms: MixerSession) -> dict[str, Any]:
    return {
        "id": ms.id,
        "name": ms.name or f"Mix {ms.target_hex} ({ms.requested_volume_ml:.2f} mL)",
        "starred": ms.starred,
        "target_hex": ms.target_hex,
        "illuminant": ms.illuminant,
        "requested_volume_ml": ms.requested_volume_ml,
        "predicted_hex": ms.predicted_hex,
        "predicted_lab": ms.predicted_lab_json,
        "predicted_delta_e00": ms.predicted_delta_e00,
        "out_of_gamut": ms.out_of_gamut,
        "gamut_note": ms.gamut_note,
        "quantum_warning": ms.quantum_warning,
        "recommended_min_batch_ml": ms.recommended_min_batch_ml,
        "dispense_mode": ms.dispense_mode,
        "status": ms.status,
        "fault_message": ms.fault_message,
        "items": list(ms.items_json or []),
        "observed_feedback": ms.observed_feedback_json or {},
        "dispensed_at": ms.dispensed_at.isoformat() if ms.dispensed_at else None,
        "created_at": ms.created_at.isoformat() if ms.created_at else None,
    }


def serialize_calibration(cal: MixerCalibration) -> dict[str, Any]:
    return {
        "id": cal.id,
        "kind": cal.kind,
        "pigment_id": cal.pigment_id,
        "pigment_name": cal.pigment.name if cal.pigment else None,
        "channel_id": cal.channel_id,
        "channel_label": cal.channel.label if cal.channel else None,
        "notes": cal.notes,
        "input": cal.input_json,
        "previous": cal.previous_json,
        "applied": cal.applied_json,
        "rolled_back": cal.rolled_back_at is not None,
        "applied_at": cal.applied_at.isoformat() if cal.applied_at else None,
    }


def append_wire_log(cfg: MixerConfig, direction: str, msg: str) -> None:
    sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
    log = list(sim.get("wire_log", []))
    log.append({"ts": datetime.now(timezone.utc).strftime("%H:%M:%S"), "dir": direction, "msg": msg})
    sim["wire_log"] = log[-60:]
    cfg.simulator_json = sim


def update_sim_settings(cfg: MixerConfig, updates: dict[str, Any]) -> None:
    sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
    sim.update(updates)
    cfg.simulator_json = sim


def update_channel_sim(ch: MixerChannel, updates: dict[str, Any]) -> None:
    sim = {**DEFAULT_CHANNEL_SIM, **(ch.simulator_json or {})}
    sim.update(updates)
    ch.simulator_json = sim


def run_simulator_dispense(
    db: Session,
    cfg: MixerConfig,
    session: MixerSession,
    channels_by_id: dict[int, MixerChannel],
    item_indices: list[int] | None = None,
    simulate_delay: bool = False,
    on_progress: Any = None,
) -> MixerSession:
    """Execute bounded 4-phase dispense in Simulator mode (with cap StallGuard & Wi-Fi drop safety)."""
    sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
    if not sim.get("wifi_online", True):
        append_wire_log(cfg, "ERR", "Shed Wi-Fi unreachable (offline)")
        db.commit()
        raise ShedOfflineError("Simulated shed Wi-Fi is offline. Restore Wi-Fi in Virtual Shed Bench.")

    abort_ev = get_abort_event(cfg.user_id)
    abort_ev.clear()
    speed_mult = max(0.5, float(sim.get("speed_multiplier", 3.0)))

    items = [dict(it) for it in (session.items_json or [])]
    indices = item_indices if item_indices is not None else [i for i, it in enumerate(items) if float(it.get("volume_ml", 0)) > 0]
    if not indices:
        raise MixerHardwareError("No active channels to dispense.")

    total_phases = max(1, len(indices) * 4)
    done_phases = 0

    def _emit_phase(ch_label: str, phase: str, msg: str) -> None:
        if not on_progress:
            return
        pct = max(2, min(99, int(round((done_phases / total_phases) * 100))))
        on_progress(pct, msg, {"channel_label": ch_label, "phase": phase})

    cfg.shed_armed_state = "dispensing"
    session.status = "dispensing"
    session.fault_message = None
    db.commit()

    try:
        for idx in indices:
            item = items[idx]
            ch = channels_by_id.get(int(item["channel_id"]))
            if ch is None:
                continue

            stroke_mm = round(float(item["volume_ml"]) / max(ch.ml_per_mm, 0.001), 3)
            append_wire_log(
                cfg,
                "TX",
                f"DISPENSE_CHANNEL CHANNEL={ch.driver_axis_key} START_MM={ch.current_position_mm:.2f} "
                f"PRIME_MM={ch.prime_mm:.2f} EXTRUDE_MM={stroke_mm:.2f} DWELL_MS={ch.dwell_ms} RETRACT_MM={ch.retract_mm:.2f}",
            )

            # Phase 1: Prime
            update_channel_sim(ch, {"phase": "priming"})
            item["dispense_status"] = "priming"
            session.items_json = items
            db.commit()
            _emit_phase(ch.label, "priming", f"{ch.label} priming (+{ch.prime_mm:.2f} mm)…")
            if simulate_delay:
                abort_ev.wait(timeout=0.32 / speed_mult)
            if abort_ev.is_set():
                raise AbortedError("Stopped via Emergency Stop.")
            done_phases += 1

            # Forgotten-cap StallGuard detection
            if (ch.simulator_json or {}).get("cap_installed"):
                append_wire_log(
                    cfg,
                    "RX",
                    f"FAULT StallGuard spike on {ch.label}: forgotten tip cap / blocked nozzle! Relieving barrel pressure.",
                )
                update_channel_sim(ch, {"phase": "fault"})
                item["dispense_status"] = "faulted"
                session.items_json = items
                raise StallFaultError(ch.label)

            # Phase 2: Extrude
            update_channel_sim(ch, {"phase": "extruding"})
            item["dispense_status"] = "extruding"
            session.items_json = items
            db.commit()
            _emit_phase(ch.label, "extruding", f"{ch.label} extruding {float(item['volume_ml']):.2f} mL…")
            if simulate_delay:
                abort_ev.wait(timeout=0.45 / speed_mult)
            if abort_ev.is_set():
                raise AbortedError("Stopped via Emergency Stop.")
            done_phases += 1

            ch.current_position_mm = round(min(ch.max_stroke_mm, ch.current_position_mm + stroke_mm), 3)

            # Deposit blob onto waiting 4-6 mm palette tray
            sim_now = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
            blobs = list(sim_now.get("palette_blobs", []))
            blobs.append({
                "channel_label": ch.label,
                "position": ch.position,
                "pigment_name": item.get("pigment_name") or (ch.pigment.name if ch.pigment else "Unknown"),
                "hex": item.get("display_hex") or (ch.pigment.display_hex if ch.pigment else "#777777"),
                "volume_ml": round(float(item["volume_ml"]), 3),
                "dispensed_at": datetime.now(timezone.utc).strftime("%H:%M:%S"),
            })
            sim_now["palette_blobs"] = blobs[-18:]
            cfg.simulator_json = sim_now

            # Phase 3: Dwell
            update_channel_sim(ch, {"phase": "dwelling"})
            item["dispense_status"] = "dwelling"
            session.items_json = items
            db.commit()
            _emit_phase(ch.label, "dwelling", f"{ch.label} dwelling ({ch.dwell_ms} ms)…")
            if simulate_delay:
                abort_ev.wait(timeout=0.28 / speed_mult)
            done_phases += 1

            # Phase 4: Atomic Anti-Ooze Retract (runs even if Wi-Fi dropped!)
            db.refresh(cfg)
            wifi_dropped = not bool((cfg.simulator_json or {}).get("wifi_online", True))
            update_channel_sim(ch, {"phase": "retracting"})
            item["dispense_status"] = "retracting"
            session.items_json = items
            db.commit()
            _emit_phase(ch.label, "retracting", f"{ch.label} retracting (−{ch.retract_mm:.2f} mm)…")
            if simulate_delay:
                abort_ev.wait(timeout=0.22 / speed_mult)
            done_phases += 1

            update_channel_sim(ch, {"phase": "idle", "homed": False})
            item["dispense_status"] = "completed"
            session.items_json = items

            if wifi_dropped:
                append_wire_log(
                    cfg,
                    "SYS",
                    f"Wi-Fi dropped mid-move! On-device controller finished anti-ooze retract on {ch.label} and halted remaining queue.",
                )
                raise ShedOfflineError(
                    f"Wi-Fi dropped mid-dispense — {ch.label} completed local anti-ooze retract safely; remaining channels halted."
                )

            append_wire_log(
                cfg,
                "RX",
                f"OK {ch.label} COMPLETE pos={ch.current_position_mm:.2f}mm remaining={channel_remaining_ml(ch):.2f}mL",
            )
            db.commit()

        pending_left = any(it.get("dispense_status") == "pending" for it in items)
        if session.dispense_mode == "stepped" and pending_left:
            session.status = "dispensing"
            cfg.shed_armed_state = "armed"
        else:
            session.status = "waiting_on_palette"
            session.dispensed_at = utcnow()
            cfg.shed_armed_state = "waiting_on_palette"
        db.commit()
        return session

    except AbortedError as exc:
        session.status = "aborted"
        session.fault_message = str(exc)
        cfg.shed_armed_state = "disarmed"
        for ch in channels_by_id.values():
            update_channel_sim(ch, {"phase": "idle"})
        append_wire_log(cfg, "RX", "ABORTED — pressure relieved")
        db.commit()
        return session
    except (StallFaultError, ShedOfflineError) as exc:
        session.status = "faulted"
        session.fault_message = str(exc)
        cfg.shed_armed_state = "fault"
        db.commit()
        return session


def simulate_scale_shot(db: Session, cfg: MixerConfig, ch: MixerChannel, volume_ml: float) -> dict[str, Any]:
    sim = {**DEFAULT_SIM_STATE, **(cfg.simulator_json or {})}
    if not sim.get("wifi_online", True):
        raise ShedOfflineError("Simulated shed Wi-Fi is offline.")
    density = ch.pigment.density_g_per_ml if ch.pigment else 1.45
    stroke_mm = round(volume_ml / max(ch.ml_per_mm, 0.001), 3)
    jitter = 1.0 + ((random.random() - 0.5) * 0.03)
    ooze_g = 0.025 if ch.retract_mm < 0.25 else 0.0
    measured_g = round((volume_ml * density * jitter) + ooze_g, 2)
    ch.current_position_mm = round(min(ch.max_stroke_mm, ch.current_position_mm + stroke_mm), 3)
    update_sim_settings(cfg, {"last_scale_reading_g": measured_g, "last_scale_channel_label": ch.label})
    append_wire_log(
        cfg,
        "SIM",
        f"VIRTUAL SCALE: {ch.label} {volume_ml:.2f} mL ({stroke_mm} mm) -> {measured_g:.2f} g"
        + (" (ooze!)" if ooze_g > 0 else ""),
    )
    db.commit()
    return {
        "requested_ml": round(volume_ml, 3),
        "stroke_mm": stroke_mm,
        "measured_g": measured_g,
        "ooze_detected": ooze_g > 0,
    }


def send_direct_moonraker_gcode(endpoint_url: str, script: str, timeout: float = 20.0) -> dict[str, Any]:
    base = endpoint_url.rstrip("/")
    try:
        res = httpx.post(f"{base}/printer/gcode/script", json={"script": script}, timeout=timeout)
        res.raise_for_status()
        return res.json() if res.content else {"result": "ok"}
    except httpx.HTTPError as exc:
        raise ShedOfflineError(f"Moonraker unreachable at {base}: {exc}") from exc


def send_direct_moonraker_estop(endpoint_url: str) -> None:
    base = endpoint_url.rstrip("/")
    try:
        httpx.post(f"{base}/printer/emergency_stop", json={}, timeout=1.5)
    except httpx.HTTPError:
        pass
