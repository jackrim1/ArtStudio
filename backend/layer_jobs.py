"""In-process background job manager & SSE broadcaster for Layer Simulator renders.

Decouples multi-minute reverse-peel renders from HTTP request lifetimes so:
  - Fly.io's 60s proxy idle timeout is avoided via periodic SSE heartbeats.
  - Client tab backgrounding / Wi-Fi hiccups never leave SQLite rows orphaned in
    `status="rendering"`; already-rendered stages stay committed and resumable.
  - Concurrent render clicks on the same plan attach to the active stream instead
    of firing duplicate Gemini requests.
  - Explicit user cancellation wakes retry sleeps immediately and exits cleanly.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import inspect, select
from sqlalchemy.orm import sessionmaker

from backend.models import PaintingLayerPlan, utcnow
from backend.observability import (
    LAYER_ACTIVE_JOBS,
    ctx_plan_id,
    ctx_request_id,
    ctx_user_id,
    get_logger,
    get_rss_mb,
)

_log = get_logger("layer_jobs")

TERMINAL_EVENTS = frozenset({"complete", "error", "cancelled"})


def format_sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event)}\n\n"


@dataclass
class LayerRenderJob:
    plan_id: int
    user_id: int
    request_id: str
    op_kind: str = "render"  # analyze | analyze_and_render | render | repeel
    artwork_id: int | None = None
    title: str = ""
    resume: bool = False
    started_at: float = field(default_factory=time.monotonic)
    last_event_at: float = field(default_factory=time.monotonic)
    status: str = "rendering"  # analyzing | rendering | repeeling | planned | ready | failed | analysis_failed | cancelled
    current_stage: int | None = None
    label: str = "Starting reverse-peel chain…"
    progress_pct: int = 0
    error_detail: str | None = None
    error_code: str | None = None
    stage_timings: dict[str, Any] = field(default_factory=dict)

    cancel_event: threading.Event = field(default_factory=threading.Event)
    done_event: threading.Event = field(default_factory=threading.Event)
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _history: list[dict[str, Any]] = field(default_factory=list)
    _subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any] | None]]] = field(
        default_factory=list
    )

    def publish(self, event: dict[str, Any]) -> None:
        now = time.monotonic()
        ev = dict(event)
        ev.setdefault("elapsed_s", round(now - self.started_at, 1))
        ev.setdefault("request_id", self.request_id)
        name = ev.get("event")

        with self._lock:
            self.last_event_at = now
            if "stage_index" in ev and ev["stage_index"] is not None:
                self.current_stage = int(ev["stage_index"])
            if ev.get("label"):
                self.label = str(ev["label"])
            if "progress_pct" in ev and ev["progress_pct"] is not None:
                self.progress_pct = int(ev["progress_pct"])
            if name == "stage_ready" and isinstance(ev.get("meta"), dict):
                self.stage_timings[str(ev.get("stage_index"))] = ev["meta"]
            elif name == "analyzing":
                if self.status not in ("rendering", "repeeling"):
                    self.status = "analyzing"
            elif name == "plan_ready":
                self.status = "rendering"
                if ev.get("label"):
                    self.label = str(ev["label"])
                if "progress_pct" in ev and ev["progress_pct"] is not None:
                    self.progress_pct = int(ev["progress_pct"])
            elif name == "complete":
                if isinstance(ev.get("plan"), dict) and ev["plan"].get("status"):
                    self.status = str(ev["plan"]["status"])
                else:
                    self.status = "planned" if self.op_kind == "analyze" else "ready"
                self.progress_pct = 100
            elif name == "cancelled":
                self.status = "cancelled"
                self.error_detail = str(ev.get("detail") or "Cancelled by user.")
                self.error_code = "cancelled"
            elif name == "error":
                self.status = "analysis_failed" if self.op_kind == "analyze" else "failed"
                self.error_detail = str(ev.get("detail") or "Rendering failed.")
                self.error_code = str(ev.get("code") or "layer_sim_error")

            self._history.append(ev)
            if len(self._history) > 120:
                self._history = self._history[-120:]
            subs = list(self._subscribers)

        for loop, queue in subs:
            if not loop.is_closed():
                loop.call_soon_threadsafe(queue.put_nowait, ev)

    def finish(self) -> None:
        with self._lock:
            self.done_event.set()
            subs = list(self._subscribers)
        for loop, queue in subs:
            if not loop.is_closed():
                loop.call_soon_threadsafe(queue.put_nowait, None)

    def subscribe(self) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any] | None], bool]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        with self._lock:
            backlog = list(self._history)
            done = self.done_event.is_set()
            if not done:
                self._subscribers.append((loop, queue))
        return backlog, queue, done

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any] | None]) -> None:
        with self._lock:
            self._subscribers = [(lp, q) for (lp, q) in self._subscribers if q is not queue]

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "job_id": f"layer-{self.plan_id}",
                "kind": f"layer_{self.op_kind}",
                "op_kind": self.op_kind,
                "plan_id": self.plan_id,
                "artwork_id": self.artwork_id,
                "title": self.title,
                "request_id": self.request_id,
                "active": not self.done_event.is_set(),
                "status": self.status,
                "current_stage": self.current_stage,
                "label": self.label,
                "progress_pct": self.progress_pct,
                "elapsed_s": round(time.monotonic() - self.started_at, 1),
                "error_detail": self.error_detail,
                "error_code": self.error_code,
                "stage_timings": dict(self.stage_timings),
            }


class LayerJobManager:
    """Thread-safe registry of active and recently finished Layer Simulator jobs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[int, LayerRenderJob] = {}

    def get(self, plan_id: int, user_id: int) -> LayerRenderJob | None:
        with self._lock:
            job = self._jobs.get(plan_id)
            if job is not None and job.user_id == user_id:
                return job
            return None

    def get_active_for_artwork(self, artwork_id: int, user_id: int) -> LayerRenderJob | None:
        with self._lock:
            for job in self._jobs.values():
                if (
                    job.user_id == user_id
                    and job.artwork_id == artwork_id
                    and not job.done_event.is_set()
                ):
                    return job
            return None

    def list_recent_for_user(self, user_id: int, *, recent_done_s: float = 90.0) -> list[dict[str, Any]]:
        cutoff = time.monotonic() - recent_done_s
        with self._lock:
            jobs = [
                job
                for job in self._jobs.values()
                if job.user_id == user_id
                and (not job.done_event.is_set() or job.last_event_at >= cutoff)
            ]
        jobs.sort(key=lambda j: j.started_at, reverse=True)
        return [j.snapshot() for j in jobs]

    def wait_for_idle(self, timeout_s: float = 270.0) -> bool:
        deadline = time.monotonic() + max(0.0, timeout_s)
        while True:
            with self._lock:
                pending = [j for j in self._jobs.values() if not j.done_event.is_set()]
            if not pending:
                return True
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            pending[0].done_event.wait(timeout=min(1.0, remaining))

    def start_or_attach(
        self,
        *,
        plan_id: int,
        user_id: int,
        request_id: str,
        resume: bool,
        worker_fn: Callable[[LayerRenderJob], None],
        op_kind: str = "render",
        artwork_id: int | None = None,
        title: str = "",
        initial_status: str | None = None,
        initial_label: str | None = None,
    ) -> tuple[LayerRenderJob, bool]:
        """Start a new background job or attach to an already-running one on this plan."""
        with self._lock:
            existing = self._jobs.get(plan_id)
            if existing is not None and existing.user_id == user_id and not existing.done_event.is_set():
                _log.info(
                    "layer_job_attached",
                    extra={"plan_id": plan_id, "existing_req_id": existing.request_id},
                )
                return existing, False

            default_status = "analyzing" if op_kind in ("analyze", "analyze_and_render") else ("repeeling" if op_kind == "repeel" else "rendering")
            default_label = (
                "Starting visual painting inspection…"
                if op_kind in ("analyze", "analyze_and_render")
                else ("Re-peeling stage…" if op_kind == "repeel" else "Starting reverse-peel chain…")
            )
            job = LayerRenderJob(
                plan_id=plan_id,
                user_id=user_id,
                request_id=request_id,
                op_kind=op_kind,
                artwork_id=artwork_id,
                title=title,
                resume=resume,
                status=initial_status or default_status,
                label=initial_label or default_label,
            )
            self._jobs[plan_id] = job
            self._update_active_gauge_locked()

        def _runner() -> None:
            t_req = ctx_request_id.set(request_id)
            t_usr = ctx_user_id.set(user_id)
            t_pln = ctx_plan_id.set(plan_id)
            try:
                worker_fn(job)
            except Exception as exc:  # pragma: no cover - defensive last-resort guard
                _log.exception("layer_job_unhandled_crash", extra={"plan_id": plan_id})
                job.publish(
                    {
                        "event": "error",
                        "code": "internal_error",
                        "detail": f"Unexpected render error: {exc}",
                    }
                )
            finally:
                job.finish()
                with self._lock:
                    self._update_active_gauge_locked()
                    # Prune finished jobs older than 10 minutes so memory stays bounded
                    cutoff = time.monotonic() - 600.0
                    stale_ids = [
                        pid
                        for pid, j in self._jobs.items()
                        if j.done_event.is_set() and j.last_event_at < cutoff and pid != plan_id
                    ]
                    for pid in stale_ids:
                        self._jobs.pop(pid, None)
                ctx_plan_id.reset(t_pln)
                ctx_user_id.reset(t_usr)
                ctx_request_id.reset(t_req)

        thread = threading.Thread(
            target=_runner,
            name=f"layer-render-{plan_id}",
            daemon=True,
        )
        thread.start()
        return job, True

    def cancel(self, plan_id: int, user_id: int) -> bool:
        with self._lock:
            job = self._jobs.get(plan_id)
            if job is None or job.user_id != user_id or job.done_event.is_set():
                return False
            job.cancel_event.set()
            _log.info("layer_job_cancel_requested", extra={"plan_id": plan_id})
            return True

    def active_count(self) -> int:
        with self._lock:
            return sum(1 for j in self._jobs.values() if not j.done_event.is_set())

    def _update_active_gauge_locked(self) -> None:
        LAYER_ACTIVE_JOBS.set(sum(1 for j in self._jobs.values() if not j.done_event.is_set()))


job_manager = LayerJobManager()


async def stream_job_sse(
    job: LayerRenderJob,
    *,
    heartbeat_interval_s: float = 12.0,
) -> AsyncIterator[str]:
    """Stream SSE events from a LayerRenderJob with periodic heartbeats for Fly Proxy."""
    backlog, queue, already_done = job.subscribe()
    try:
        for ev in backlog:
            yield format_sse(ev)
            if ev.get("event") in TERMINAL_EVENTS:
                return
        if already_done:
            return

        while True:
            try:
                ev = await asyncio.wait_for(queue.get(), timeout=heartbeat_interval_s)
            except asyncio.TimeoutError:
                hb = {
                    "event": "heartbeat",
                    "stage_index": job.current_stage,
                    "label": job.label,
                    "progress_pct": job.progress_pct,
                    "elapsed_s": round(time.monotonic() - job.started_at, 1),
                    "request_id": job.request_id,
                }
                yield f": ping\n{format_sse(hb)}"
                continue

            if ev is None:
                return
            yield format_sse(ev)
            if ev.get("event") in TERMINAL_EVENTS:
                return
    except (asyncio.CancelledError, GeneratorExit):
        _log.info(
            "layer_sse_client_disconnected",
            extra={
                "plan_id": job.plan_id,
                "stage": job.current_stage,
                "elapsed_s": round(time.monotonic() - job.started_at, 1),
                "job_still_running": not job.done_event.is_set(),
            },
        )
        raise
    finally:
        job.unsubscribe(queue)


def reap_stale_rendering_plans(bind_engine) -> int:
    """On server boot, mark orphaned active layer plans and mixer dispenses from crashed/stopped VMs."""
    try:
        insp = inspect(bind_engine)
        has_plans = insp.has_table("painting_layer_plans")
        has_mixer = insp.has_table("mixer_sessions") and insp.has_table("mixer_configs")
    except Exception:
        return 0

    SessionCls = sessionmaker(bind=bind_engine, autoflush=False, autocommit=False, expire_on_commit=False)
    db = SessionCls()
    reaped_count = 0
    try:
        if has_plans:
            stale = list(
                db.scalars(
                    select(PaintingLayerPlan).where(
                        PaintingLayerPlan.status.in_(["rendering", "analyzing", "repeeling"])
                    )
                ).all()
            )
            for plan in stale:
                if plan.status == "analyzing" or not plan.stages_json:
                    plan.status = "analysis_failed"
                    plan.error_message = (
                        "Analysis was interrupted by a server restart. Click Retry to generate your stage plan."
                    )
                else:
                    plan.status = "failed"
                    plan.error_message = (
                        "Render was interrupted by a server restart or machine stop. "
                        "Already-rendered stages were saved — click Resume to finish remaining stages."
                    )
                plan.updated_at = utcnow()
            if stale:
                reaped_count += len(stale)
                _log.warning(
                    "reaped_stale_rendering_plans",
                    extra={"count": len(stale), "plan_ids": [p.id for p in stale], "rss_mb": get_rss_mb()},
                )

        if has_mixer:
            from backend.models import MixerConfig, MixerSession

            stuck_sessions = list(
                db.scalars(
                    select(MixerSession)
                    .join(MixerConfig, MixerConfig.user_id == MixerSession.user_id)
                    .where(
                        MixerSession.status == "dispensing",
                        MixerConfig.adapter_type != "shed_agent",
                    )
                ).all()
            )
            for ms in stuck_sessions:
                ms.status = "faulted"
                ms.fault_message = "Dispense was interrupted by a server restart or machine stop."
                cfg = db.scalar(select(MixerConfig).where(MixerConfig.user_id == ms.user_id))
                if cfg is not None and cfg.shed_armed_state == "dispensing":
                    cfg.shed_armed_state = "fault"
            if stuck_sessions:
                reaped_count += len(stuck_sessions)
                _log.warning(
                    "reaped_stale_mixer_dispenses",
                    extra={"count": len(stuck_sessions), "session_ids": [s.id for s in stuck_sessions]},
                )

        if reaped_count:
            db.commit()
        return reaped_count
    finally:
        db.close()
