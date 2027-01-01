"""In-process background job manager & SSE broadcaster for non-Layer compute jobs.

Handles Step 1 Line Drawing extraction, Step 2 Paint-by-Numbers generation, and
Paint Mixer dispenses so jobs survive browser tab switches, mobile socket drops,
and SPA navigation while streaming live progress updates.
"""

from __future__ import annotations

import asyncio
import json
import secrets
import threading
import time
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

from fastapi import Request

from backend.models import User
from backend.observability import ctx_request_id, get_logger

_log = get_logger("background_jobs")

TERMINAL_EVENTS = frozenset({"complete", "error", "cancelled"})


def format_sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event)}\n\n"


def resolve_owner_key(
    request: Request,
    user: User | None,
    *,
    create_guest: bool = True,
) -> str | None:
    """Derive a strict per-owner namespace for authenticated users and guest sessions."""
    if user is not None:
        return f"user:{user.id}"
    session = request.session
    sid = session.get("guest_job_sid")
    if isinstance(sid, str) and sid:
        return f"guest:{sid}"
    if not create_guest:
        return None
    new_sid = secrets.token_urlsafe(18)
    session["guest_job_sid"] = new_sid
    return f"guest:{new_sid}"


@dataclass
class ComputeJob:
    job_id: str
    kind: str  # line_drawing | paint_by_numbers | mixer_dispense
    owner_key: str
    request_id: str = ""
    artwork_id: int | None = None
    title: str = ""
    dedupe_key: str | None = None
    started_at: float = field(default_factory=time.monotonic)
    last_event_at: float = field(default_factory=time.monotonic)
    status: str = "running"  # running | ready | failed | cancelled
    label: str = "Starting…"
    progress_pct: int = 0
    meta: dict[str, Any] = field(default_factory=dict)
    error_detail: str | None = None
    error_code: str | None = None
    http_status: int = 500
    result_bytes: bytes | None = None
    result_media_type: str | None = None
    result_headers: dict[str, str] = field(default_factory=dict)
    result_json: dict[str, Any] | None = None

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
        ev.setdefault("job_id", self.job_id)
        ev.setdefault("kind", self.kind)
        ev.setdefault("elapsed_s", round(now - self.started_at, 1))
        if self.request_id:
            ev.setdefault("request_id", self.request_id)
        name = ev.get("event")

        with self._lock:
            self.last_event_at = now
            if ev.get("label"):
                self.label = str(ev["label"])
            if "progress_pct" in ev and ev["progress_pct"] is not None:
                self.progress_pct = max(0, min(100, int(ev["progress_pct"])))
            if isinstance(ev.get("meta"), dict):
                self.meta = {**self.meta, **ev["meta"]}

            if name == "complete":
                self.status = "ready"
                self.progress_pct = 100
            elif name == "cancelled":
                self.status = "cancelled"
                self.error_detail = str(ev.get("detail") or "Cancelled by user.")
                self.error_code = str(ev.get("code") or "cancelled")
                self.http_status = int(ev.get("http_status") or 409)
            elif name == "error":
                self.status = "failed"
                self.error_detail = str(ev.get("detail") or "Job failed.")
                self.error_code = str(ev.get("code") or "job_error")
                self.http_status = int(ev.get("http_status") or 500)

            self._history.append(ev)
            if len(self._history) > 80:
                self._history = self._history[-80:]
            subs = list(self._subscribers)

        for loop, queue in subs:
            if not loop.is_closed():
                loop.call_soon_threadsafe(queue.put_nowait, ev)

    def finish(self) -> None:
        with self._lock:
            self.last_event_at = time.monotonic()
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
                "job_id": self.job_id,
                "kind": self.kind,
                "artwork_id": self.artwork_id,
                "title": self.title,
                "request_id": self.request_id,
                "active": not self.done_event.is_set(),
                "status": self.status,
                "label": self.label,
                "progress_pct": self.progress_pct,
                "elapsed_s": round(time.monotonic() - self.started_at, 1),
                "meta": dict(self.meta),
                "error_detail": self.error_detail,
                "error_code": self.error_code,
                "http_status": self.http_status if self.status == "failed" else None,
                "has_result": self.status == "ready"
                and (self.result_bytes is not None or self.result_json is not None),
            }


class ComputeJobManager:
    """Thread-safe registry for background Line Drawing, PBN, and Paint Mixer jobs."""

    def __init__(self, *, max_finished: int = 24, finished_ttl_s: float = 900.0) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, ComputeJob] = {}
        self._max_finished = max_finished
        self._finished_ttl_s = finished_ttl_s

    def get(self, job_id: str, owner_key: str) -> ComputeJob | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None and job.owner_key == owner_key:
                return job
            return None

    def list_recent(self, owner_key: str, *, recent_done_s: float = 90.0) -> list[dict[str, Any]]:
        cutoff = time.monotonic() - recent_done_s
        with self._lock:
            matches = [
                job
                for job in self._jobs.values()
                if job.owner_key == owner_key
                and (not job.done_event.is_set() or job.last_event_at >= cutoff)
            ]
        matches.sort(key=lambda j: j.started_at, reverse=True)
        return [j.snapshot() for j in matches]

    def start_or_attach(
        self,
        *,
        kind: str,
        owner_key: str,
        title: str = "",
        artwork_id: int | None = None,
        dedupe_key: str | None = None,
        request_id: str = "",
        initial_label: str = "Starting…",
        worker_fn: Callable[[ComputeJob], None],
    ) -> tuple[ComputeJob, bool]:
        """Start a new background job, or attach if an identical active job already exists."""
        with self._lock:
            if dedupe_key:
                for existing in self._jobs.values():
                    if (
                        existing.owner_key == owner_key
                        and existing.dedupe_key == dedupe_key
                        and not existing.done_event.is_set()
                    ):
                        _log.info(
                            "compute_job_attached",
                            extra={"job_id": existing.job_id, "kind": kind},
                        )
                        return existing, False

            job_id = uuid.uuid4().hex[:20]
            job = ComputeJob(
                job_id=job_id,
                kind=kind,
                owner_key=owner_key,
                request_id=request_id,
                artwork_id=artwork_id,
                title=title,
                dedupe_key=dedupe_key,
                label=initial_label,
            )
            self._jobs[job_id] = job
            self._prune_locked(exclude_job_id=job_id)

        def _runner() -> None:
            t_req = ctx_request_id.set(request_id or job_id[:12])
            try:
                worker_fn(job)
            except Exception as exc:  # pragma: no cover - defensive last-resort guard
                _log.exception(
                    "compute_job_unhandled_crash",
                    extra={"job_id": job_id, "kind": kind},
                )
                job.publish(
                    {
                        "event": "error",
                        "code": "internal_error",
                        "http_status": 500,
                        "detail": f"Unexpected background job error: {exc}",
                    }
                )
            finally:
                job.finish()
                with self._lock:
                    self._prune_locked(exclude_job_id=job_id)
                ctx_request_id.reset(t_req)

        thread = threading.Thread(
            target=_runner,
            name=f"job-{kind}-{job_id[:8]}",
            daemon=True,
        )
        thread.start()
        return job, True

    def cancel(self, job_id: str, owner_key: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None or job.owner_key != owner_key or job.done_event.is_set():
                return False
            job.cancel_event.set()
            _log.info("compute_job_cancel_requested", extra={"job_id": job_id, "kind": job.kind})
            return True

    def active_count(self) -> int:
        with self._lock:
            return sum(1 for j in self._jobs.values() if not j.done_event.is_set())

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

    def _prune_locked(self, *, exclude_job_id: str | None = None) -> None:
        cutoff = time.monotonic() - self._finished_ttl_s
        expired = [
            jid
            for jid, j in self._jobs.items()
            if j.done_event.is_set() and j.last_event_at < cutoff and jid != exclude_job_id
        ]
        for jid in expired:
            self._jobs.pop(jid, None)

        finished = [
            j
            for j in self._jobs.values()
            if j.done_event.is_set() and j.job_id != exclude_job_id
        ]
        if len(finished) > self._max_finished:
            finished.sort(key=lambda j: j.last_event_at)
            for stale in finished[: len(finished) - self._max_finished]:
                self._jobs.pop(stale.job_id, None)


compute_job_manager = ComputeJobManager()


async def stream_compute_job_sse(
    job: ComputeJob,
    *,
    heartbeat_interval_s: float = 12.0,
) -> AsyncIterator[str]:
    """Stream SSE events for a ComputeJob without cancelling on client disconnect."""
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
                    "job_id": job.job_id,
                    "kind": job.kind,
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
            "compute_job_sse_disconnected",
            extra={
                "job_id": job.job_id,
                "kind": job.kind,
                "job_still_running": not job.done_event.is_set(),
            },
        )
        raise
    finally:
        job.unsubscribe(queue)
