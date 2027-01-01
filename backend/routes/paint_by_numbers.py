import hashlib
import inspect
import time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from backend.auth import get_optional_user
from backend.background_jobs import ComputeJob, compute_job_manager, resolve_owner_key
from backend.config import Settings, get_settings
from backend.models import User
from backend.observability import CV_STEP_DURATION, add_server_timing, ctx_request_id, get_logger, get_rss_mb
from backend.pbn_common import serialize_pbn_result
from backend.pbn_engine import generate_paint_by_numbers
from backend.routes.line_drawings import _resolve_input_image, _resolve_source_path_bytes
from backend.routes.uploads import ALLOWED_MIME_TO_EXT, MAX_IMAGE_BYTES, _detect_image_ext

router = APIRouter(tags=["paint by numbers"])
_log = get_logger("pbn")


@router.post("/api/paint-by-numbers/jobs", status_code=status.HTTP_202_ACCEPTED)
async def create_paint_by_numbers_job(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
    user: Annotated[User | None, Depends(get_optional_user)],
    file: UploadFile | None = File(default=None),
    source_path: str | None = Form(default=None),
    line_drawing: UploadFile | None = File(default=None),
    line_drawing_path: str | None = Form(default=None),
    artwork_id: int | None = Query(default=None),
    title: str = Query(default="", max_length=200),
    num_colors: int = Query(default=10, ge=4, le=30),
    simplicity: int = Query(default=55, ge=0, le=100),
    subject_prompt: str = Query(default="", max_length=300),
) -> dict[str, Any]:
    """Start (or attach to) a background Paint-by-Numbers job with live progress."""
    raw, _ext, _ct, filename = await _resolve_input_image(file, source_path, user, settings)
    ld_bytes: bytes | None = None
    if line_drawing is not None and line_drawing.filename:
        ld_raw = await line_drawing.read()
        if ld_raw:
            if len(ld_raw) > MAX_IMAGE_BYTES:
                raise HTTPException(status_code=413, detail="Line drawing exceeds the 12 MB size limit.")
            if _detect_image_ext(ld_raw) is None:
                raise HTTPException(status_code=400, detail="Line drawing file is not a valid image.")
            ld_bytes = ld_raw
    elif line_drawing_path and line_drawing_path.strip():
        ld_bytes, _ld_ext, _ld_mime = _resolve_source_path_bytes(line_drawing_path, user, settings)

    owner_key = resolve_owner_key(request, user, create_guest=True) or "guest:ephemeral"
    req_id = ctx_request_id.get()
    img_sha = hashlib.sha256(raw).hexdigest()[:16]
    ld_sha = hashlib.sha256(ld_bytes).hexdigest()[:12] if ld_bytes else "none"
    dedupe_key = hashlib.sha256(
        f"pbn:{img_sha}:{ld_sha}:{num_colors}:{simplicity}:{subject_prompt}".encode()
    ).hexdigest()[:20]

    def _worker(job: ComputeJob) -> None:
        t0 = time.perf_counter()
        try:
            job.publish({"event": "progress", "progress_pct": 8, "label": "Preparing colour mass extraction…"})

            def _prog(pct: int, msg: str) -> None:
                if job.cancel_event.is_set():
                    raise RuntimeError("__cancelled__")
                job.publish({"event": "progress", "progress_pct": pct, "label": msg})

            kwargs: dict[str, Any] = {
                "models_dir": settings.models_dir,
                "line_drawing_bytes": ld_bytes,
                "num_colors": num_colors,
                "simplicity": simplicity,
                "subject_prompt": subject_prompt,
            }
            if "on_progress" in inspect.signature(generate_paint_by_numbers).parameters:
                kwargs["on_progress"] = _prog
            result = generate_paint_by_numbers(raw, **kwargs)
        except Exception as exc:
            if str(exc) == "__cancelled__" or job.cancel_event.is_set():
                job.publish({"event": "cancelled", "code": "cancelled", "detail": "Paint-by-numbers cancelled."})
                return
            _log.exception("pbn_job_failed", extra={"job_id": job.job_id, "input_kb": round(len(raw) / 1024, 1)})
            job.publish(
                {
                    "event": "error",
                    "code": "pbn_error",
                    "http_status": 500,
                    "detail": f"Paint-by-numbers generation failed: {exc}",
                }
            )
            return

        if job.cancel_event.is_set():
            job.publish({"event": "cancelled", "code": "cancelled", "detail": "Paint-by-numbers cancelled."})
            return

        elapsed_s = time.perf_counter() - t0
        CV_STEP_DURATION.labels(step="pbn_generate").observe(elapsed_s)
        serialized = serialize_pbn_result(result)
        job.result_json = serialized
        _log.info(
            "pbn_job_complete",
            extra={
                "job_id": job.job_id,
                "elapsed_ms": int(round(elapsed_s * 1000)),
                "num_colors": num_colors,
                "simplicity": simplicity,
                "rss_mb": get_rss_mb(),
            },
        )
        job.publish(
            {
                "event": "complete",
                "progress_pct": 100,
                "label": "Colour masses ready",
                "meta": {
                    "elapsedMs": int(round(elapsed_s * 1000)),
                    "regionCount": serialized.get("region_count"),
                },
            }
        )

    job, _created = compute_job_manager.start_or_attach(
        kind="paint_by_numbers",
        owner_key=owner_key,
        title=title.strip() or filename.rsplit(".", 1)[0] or "Paint-by-Numbers",
        artwork_id=artwork_id,
        dedupe_key=dedupe_key,
        request_id=req_id,
        initial_label="Extracting main colour masses…",
        worker_fn=_worker,
    )
    return job.snapshot()


@router.post("/api/paint-by-numbers/generate")
async def create_paint_by_numbers(
    settings: Annotated[Settings, Depends(get_settings)],
    file: UploadFile = File(...),
    line_drawing: UploadFile | None = File(default=None),
    num_colors: int = Query(default=10, ge=4, le=30),
    simplicity: int = Query(default=55, ge=0, le=100),
    subject_prompt: str = Query(default="", max_length=300),
) -> dict[str, Any]:
    """Generate an interactive & printable Paint-by-Numbers guide from an artwork + line drawing."""
    if file.content_type not in ALLOWED_MIME_TO_EXT:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, and WebP images are supported.")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded image is empty.")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 12 MB size limit.")
    if _detect_image_ext(raw) is None:
        raise HTTPException(
            status_code=400, detail="File contents do not match a valid JPEG, PNG, or WebP image."
        )

    ld_bytes: bytes | None = None
    if line_drawing is not None:
        ld_raw = await line_drawing.read()
        if ld_raw:
            if len(ld_raw) > MAX_IMAGE_BYTES:
                raise HTTPException(status_code=413, detail="Line drawing exceeds the 12 MB size limit.")
            if _detect_image_ext(ld_raw) is None:
                raise HTTPException(status_code=400, detail="Line drawing file is not a valid image.")
            ld_bytes = ld_raw

    t0 = time.perf_counter()
    try:
        result = await run_in_threadpool(
            generate_paint_by_numbers,
            raw,
            models_dir=settings.models_dir,
            line_drawing_bytes=ld_bytes,
            num_colors=num_colors,
            simplicity=simplicity,
            subject_prompt=subject_prompt,
        )
    except Exception as exc:
        _log.exception("pbn_failed", extra={"input_kb": round(len(raw) / 1024, 1)})
        raise HTTPException(
            status_code=500, detail=f"Paint-by-numbers generation failed: {exc}"
        ) from exc

    elapsed_s = time.perf_counter() - t0
    CV_STEP_DURATION.labels(step="pbn_generate").observe(elapsed_s)
    add_server_timing("cv", elapsed_s * 1000.0)
    _log.info(
        "pbn_complete",
        extra={
            "elapsed_ms": int(round(elapsed_s * 1000)),
            "input_kb": round(len(raw) / 1024, 1),
            "num_colors": num_colors,
            "simplicity": simplicity,
            "has_line_drawing": ld_bytes is not None,
            "rss_mb": get_rss_mb(),
        },
    )
    return serialize_pbn_result(result)
