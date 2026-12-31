"""Structured logging, secret redaction, Server-Timing, and private Prometheus metrics."""

from __future__ import annotations

import contextlib
import contextvars
import json
import logging
import os
import re
import resource
import sys
import threading
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from typing import Any

from prometheus_client import Counter, Gauge, Histogram, REGISTRY, generate_latest, start_http_server

# --- Per-request / per-job correlation context ---
ctx_request_id: contextvars.ContextVar[str] = contextvars.ContextVar("artstudio_request_id", default="-")
ctx_user_id: contextvars.ContextVar[int | None] = contextvars.ContextVar("artstudio_user_id", default=None)
ctx_plan_id: contextvars.ContextVar[int | None] = contextvars.ContextVar("artstudio_plan_id", default=None)
ctx_server_timings: contextvars.ContextVar[dict[str, float] | None] = contextvars.ContextVar(
    "artstudio_server_timings", default=None
)

# --- Prometheus Metrics (scraped on private internal port 9091 on Fly.io) ---
HTTP_REQUEST_DURATION = Histogram(
    "artstudio_http_request_duration_seconds",
    "HTTP request duration in seconds",
    labelnames=("route", "method", "status_class"),
    buckets=(0.01, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 15.0, 30.0, 60.0, 120.0),
)
HTTP_REQUESTS_TOTAL = Counter(
    "artstudio_http_requests_total",
    "Total HTTP requests handled",
    labelnames=("route", "method", "status_class"),
)
GEMINI_CALL_DURATION = Histogram(
    "artstudio_gemini_call_duration_seconds",
    "Upstream Gemini REST API call latency in seconds",
    labelnames=("phase", "model", "outcome"),
    buckets=(0.5, 1.0, 2.5, 5.0, 10.0, 20.0, 35.0, 60.0, 90.0, 120.0),
)
GEMINI_CALLS_TOTAL = Counter(
    "artstudio_gemini_calls_total",
    "Total upstream Gemini API attempts",
    labelnames=("phase", "model", "status_class"),
)
LAYER_STAGE_DURATION = Histogram(
    "artstudio_layer_sim_stage_duration_seconds",
    "End-to-end duration per Layer Simulator stage",
    labelnames=("stage_kind", "outcome"),
    buckets=(0.25, 1.0, 2.5, 5.0, 10.0, 20.0, 40.0, 75.0, 120.0),
)
CV_STEP_DURATION = Histogram(
    "artstudio_cv_step_duration_seconds",
    "Local OpenCV / ONNX / OKLab compute step duration in seconds",
    labelnames=("step",),
    buckets=(0.01, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0),
)
LAYER_ACTIVE_JOBS = Gauge(
    "artstudio_layer_sim_active_jobs",
    "Number of currently active Layer Simulator render jobs",
)
PROCESS_RSS_BYTES = Gauge(
    "artstudio_process_rss_bytes",
    "Resident set size (RSS) memory of the backend process in bytes",
)
EVENTLOOP_LAG_SECONDS = Gauge(
    "artstudio_eventloop_lag_seconds",
    "Measured asyncio event-loop scheduling lag in seconds",
)

# --- Secret Redaction (Core Invariant #5) ---
_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bAQ\.[A-Za-z0-9._-]{10,}"),
    re.compile(r"\bAIza[A-Za-z0-9_-]{20,}"),
    re.compile(r"(?i)(x-goog-api-key\s*[:=]\s*)([^\s,;\"']+)"),
    re.compile(r"(?i)(authorization\s*[:=]\s*bearer\s+)([^\s,;\"']+)"),
    re.compile(r"(?i)(colour_eye_session=)([^;\s\"']+)"),
)

_SENSITIVE_FIELD_KEYS = frozenset(
    {
        "api_key",
        "gemini_api_key",
        "session_secret",
        "google_client_secret",
        "authorization",
        "cookie",
        "x-goog-api-key",
        "token",
        "agent_token",
    }
)

_REGISTERED_SECRETS: set[str] = set()
_SECRETS_LOCK = threading.Lock()
_METRICS_LOCK = threading.Lock()
_METRICS_STARTED_PORT: int | None = None
_LOGGING_CONFIGURED = False


def register_secret_values(*values: str) -> None:
    """Register runtime secret strings so they can never be printed to logs."""
    with _SECRETS_LOCK:
        for raw in values:
            clean = (raw or "").strip()
            if len(clean) >= 8 and clean != "dev-only-change-me-in-env":
                _REGISTERED_SECRETS.add(clean)


def redact_text(text: str) -> str:
    if not text:
        return text
    out = text
    with _SECRETS_LOCK:
        secrets = tuple(_REGISTERED_SECRETS)
    for secret in secrets:
        if secret in out:
            out = out.replace(secret, "[REDACTED]")
    out = _SECRET_PATTERNS[0].sub("[REDACTED_AQ_KEY]", out)
    out = _SECRET_PATTERNS[1].sub("[REDACTED_GOOGLE_KEY]", out)
    out = _SECRET_PATTERNS[2].sub(r"\1[REDACTED]", out)
    out = _SECRET_PATTERNS[3].sub(r"\1[REDACTED]", out)
    out = _SECRET_PATTERNS[4].sub(r"\1[REDACTED]", out)
    return out


def _sanitize_value(key: str, value: Any) -> Any:
    if key.lower() in _SENSITIVE_FIELD_KEYS:
        return "[REDACTED]"
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {str(k): _sanitize_value(str(k), v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_value(key, v) for v in value]
    return value


def get_rss_bytes() -> int:
    """Return current process RSS in bytes (accurate live VmRSS on Linux/Fly.io)."""
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/self/status", "r", encoding="utf-8") as fh:
                for line in fh:
                    if line.startswith("VmRSS:"):
                        parts = line.split()
                        if len(parts) >= 2:
                            return int(parts[1]) * 1024
        except OSError:
            pass
    ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports ru_maxrss in bytes; Linux reports kilobytes
    return int(ru) if sys.platform == "darwin" else int(ru) * 1024


def get_rss_mb() -> float:
    return round(get_rss_bytes() / (1024.0 * 1024.0), 1)


def update_rss_metric() -> float:
    rss_b = get_rss_bytes()
    PROCESS_RSS_BYTES.set(rss_b)
    return round(rss_b / (1024.0 * 1024.0), 1)


def add_server_timing(name: str, duration_ms: float) -> None:
    """Accumulate a W3C Server-Timing metric for the current HTTP request."""
    bucket = ctx_server_timings.get()
    if bucket is None:
        return
    clean_name = re.sub(r"[^A-Za-z0-9_-]", "_", name)[:32]
    bucket[clean_name] = bucket.get(clean_name, 0.0) + max(0.0, float(duration_ms))


def format_server_timing(timings: dict[str, float]) -> str:
    parts = [f"{k};dur={v:.1f}" for k, v in timings.items()]
    return ", ".join(parts)


_STANDARD_LOG_ATTRS = frozenset(
    {
        "args",
        "asctime",
        "created",
        "exc_info",
        "exc_text",
        "filename",
        "funcName",
        "levelname",
        "levelno",
        "lineno",
        "module",
        "msecs",
        "message",
        "msg",
        "name",
        "pathname",
        "process",
        "processName",
        "relativeCreated",
        "stack_info",
        "thread",
        "threadName",
        "taskName",
    }
)


class _StructuredFormatter(logging.Formatter):
    def __init__(self, *, json_mode: bool) -> None:
        super().__init__()
        self.json_mode = json_mode

    def _collect_fields(self, record: logging.LogRecord) -> dict[str, Any]:
        fields: dict[str, Any] = {}
        req_id = ctx_request_id.get()
        if req_id and req_id != "-":
            fields["req_id"] = req_id
        user_id = ctx_user_id.get()
        if user_id is not None:
            fields["user_id"] = user_id
        plan_id = ctx_plan_id.get()
        if plan_id is not None:
            fields["plan_id"] = plan_id

        for key, val in record.__dict__.items():
            if key in _STANDARD_LOG_ATTRS or key.startswith("_"):
                continue
            fields[key] = _sanitize_value(key, val)
        return fields

    def format(self, record: logging.LogRecord) -> str:
        msg = redact_text(record.getMessage())
        fields = self._collect_fields(record)
        ts = datetime.fromtimestamp(record.created, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

        if self.json_mode:
            payload: dict[str, Any] = {
                "ts": ts,
                "level": record.levelname,
                "logger": record.name,
                "msg": msg,
            }
            payload.update(fields)
            if record.exc_info:
                payload["exc"] = redact_text(self.formatException(record.exc_info))
            return json.dumps(payload, default=str, separators=(",", ":"))

        kv = " ".join(f"{k}={json.dumps(v, default=str) if isinstance(v, (dict, list)) else v}" for k, v in fields.items())
        short_ts = ts[11:23]
        base = f"{short_ts} {record.levelname:<5} [{record.name}] {msg}"
        if kv:
            base = f"{base} | {kv}"
        if record.exc_info:
            base = f"{base}\n{redact_text(self.formatException(record.exc_info))}"
        return base


def configure_logging(
    *,
    level: str = "INFO",
    log_format: str = "auto",
    secrets: tuple[str, ...] = (),
) -> None:
    """Configure app-wide structured logging once (JSON on Fly.io, compact text locally)."""
    global _LOGGING_CONFIGURED
    register_secret_values(*secrets)

    use_json = log_format == "json" or (log_format == "auto" and bool(os.environ.get("FLY_APP_NAME")))
    numeric_level = getattr(logging, str(level).upper(), logging.INFO)

    app_logger = logging.getLogger("artstudio")
    app_logger.setLevel(numeric_level)
    app_logger.propagate = False

    if not _LOGGING_CONFIGURED or not app_logger.handlers:
        app_logger.handlers.clear()
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(_StructuredFormatter(json_mode=use_json))
        app_logger.addHandler(handler)
        _LOGGING_CONFIGURED = True
    else:
        for h in app_logger.handlers:
            h.setFormatter(_StructuredFormatter(json_mode=use_json))


def get_logger(component: str) -> logging.Logger:
    name = component if component.startswith("artstudio") else f"artstudio.{component}"
    return logging.getLogger(name)


def start_metrics_server(port: int) -> bool:
    """Start Prometheus metrics HTTP server on a private port (idempotent)."""
    global _METRICS_STARTED_PORT
    if port <= 0:
        return False
    with _METRICS_LOCK:
        if _METRICS_STARTED_PORT is not None:
            return False
        start_http_server(port, addr="0.0.0.0")
        _METRICS_STARTED_PORT = port
        get_logger("metrics").info("prometheus_metrics_started", extra={"port": port, "path": "/metrics"})
        return True


def render_metrics_text() -> str:
    """Render Prometheus exposition format (useful in tests & diagnostics)."""
    update_rss_metric()
    return generate_latest(REGISTRY).decode("utf-8")


@contextlib.contextmanager
def timed_step(
    step_name: str,
    *,
    logger: logging.Logger | None = None,
    cv_metric: bool = False,
    server_timing_key: str | None = None,
    timings_out: dict[str, int] | None = None,
    **extra: Any,
) -> Iterator[None]:
    """Measure a code block's duration, record metrics + Server-Timing + optional log."""
    t0 = time.perf_counter()
    try:
        yield
    finally:
        elapsed_s = time.perf_counter() - t0
        elapsed_ms = int(round(elapsed_s * 1000.0))
        if cv_metric:
            CV_STEP_DURATION.labels(step=step_name).observe(elapsed_s)
        if server_timing_key:
            add_server_timing(server_timing_key, elapsed_s * 1000.0)
        if timings_out is not None:
            timings_out[step_name] = elapsed_ms
        if logger is not None:
            logger.info(
                f"step_{step_name}",
                extra={"step": step_name, "elapsed_ms": elapsed_ms, "rss_mb": get_rss_mb(), **extra},
            )
