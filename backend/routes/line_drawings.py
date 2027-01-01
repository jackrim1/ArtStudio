import hashlib
import inspect
import mimetypes
import time
from pathlib import Path
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from backend.auth import get_optional_user
from backend.background_jobs import ComputeJob, compute_job_manager, resolve_owner_key
from backend.config import ROOT_DIR, Settings, get_settings
from backend.line_drawing_engine import DEFAULT_SUBJECT_PROMPT, get_line_drawing_engine
from backend.models import User
from backend.observability import CV_STEP_DURATION, add_server_timing, ctx_request_id, get_logger, get_rss_mb
from backend.routes.uploads import ALLOWED_MIME_TO_EXT, MAX_IMAGE_BYTES, SAFE_FILENAME_RE, _detect_image_ext

router = APIRouter(tags=["line drawings"])
_log = get_logger("line_drawing")


async def _call_line_drawing_service(
    *,
    api_base_url: str,
    image_bytes: bytes,
    filename: str,
    content_type: str,
    edge_threshold: int,
    feature_focus: int,
    subject_prompt: str,
    thin_lines: bool,
) -> httpx.Response:
    url = f"{api_base_url.rstrip('/')}/guide"
    params = {
        "edge_threshold": edge_threshold,
        "feature_focus": feature_focus,
        "subject_prompt": subject_prompt,
        "thin_lines": str(thin_lines).lower(),
    }
    async with httpx.AsyncClient(timeout=300.0) as client:
        return await client.post(
            url,
            params=params,
            files={"file": (filename, image_bytes, content_type)},
        )


def _resolve_source_path_bytes(
    source_path: str,
    user: User | None,
    settings: Settings,
) -> tuple[bytes, str, str]:
    """Safely load image bytes from either bundled assets/ or the owning user's /api/media/ folder."""
    raw_path = (source_path or "").strip()
    if not raw_path:
        raise HTTPException(status_code=400, detail="Missing source_path.")
    clean = raw_path.split("?", 1)[0].split("#", 1)[0]

    target: Path | None = None
    if clean.startswith("./assets/") or clean.startswith("/assets/"):
        rel = clean.lstrip("./")
        assets_root = (ROOT_DIR / "assets").resolve()
        candidate = (ROOT_DIR / rel).resolve()
        if assets_root in candidate.parents and candidate.is_file():
            target = candidate
    elif clean.startswith("/api/media/"):
        if user is None:
            raise HTTPException(status_code=401, detail="Sign in required to access private media.")
        parts = clean.split("/")
        if len(parts) == 5:
            bucket, filename = parts[3], parts[4]
            bucket_dirs = {
                "uploads": settings.uploads_dir,
                "thumbnails": settings.thumbnails_dir,
                "line_drawings": settings.line_drawings_dir,
                "layer_plans": settings.layer_plans_dir,
            }
            base = bucket_dirs.get(bucket)
            if base is not None and SAFE_FILENAME_RE.match(filename):
                candidate = (base / str(user.id) / filename).resolve()
                if candidate.is_file():
                    target = candidate

    if target is None:
        raise HTTPException(status_code=404, detail="Source image not found.")
    raw = target.read_bytes()
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 12 MB size limit.")
    ext = _detect_image_ext(raw)
    if ext is None:
        raise HTTPException(status_code=400, detail="File contents do not match a valid JPEG, PNG, or WebP image.")
    mime = mimetypes.guess_type(target.name)[0] or f"image/{'jpeg' if ext == 'jpg' else ext}"
    return raw, ext, mime


async def _resolve_input_image(
    file: UploadFile | None,
    source_path: str | None,
    user: User | None,
    settings: Settings,
) -> tuple[bytes, str, str, str]:
    if file is not None and file.filename:
        if file.content_type not in ALLOWED_MIME_TO_EXT:
            raise HTTPException(status_code=400, detail="Only JPEG, PNG, and WebP images are supported.")
        raw = await file.read()
        if not raw:
            raise HTTPException(status_code=400, detail="Uploaded image is empty.")
        if len(raw) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Image exceeds the 12 MB size limit.")
        ext = _detect_image_ext(raw)
        if ext is None:
            raise HTTPException(
                status_code=400, detail="File contents do not match a valid JPEG, PNG, or WebP image."
            )
        return raw, ext, file.content_type or "image/jpeg", file.filename or f"artwork.{ext}"

    if source_path and source_path.strip():
        raw, ext, mime = _resolve_source_path_bytes(source_path, user, settings)
        return raw, ext, mime, Path(source_path.split("?", 1)[0]).name or f"artwork.{ext}"

    raise HTTPException(status_code=400, detail="Provide either an uploaded file or source_path.")


@router.post("/api/line-drawing/jobs", status_code=status.HTTP_202_ACCEPTED)
async def create_line_drawing_job(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
    user: Annotated[User | None, Depends(get_optional_user)],
    file: UploadFile | None = File(default=None),
    source_path: str | None = Form(default=None),
    artwork_id: int | None = Query(default=None),
    title: str = Query(default="", max_length=200),
    edge_threshold: int = Query(default=80, ge=0, le=100),
    feature_focus: int = Query(default=40, ge=0, le=100),
    subject_prompt: str = Query(default=DEFAULT_SUBJECT_PROMPT, max_length=300),
    thin_lines: bool = Query(default=False),
) -> dict[str, Any]:
    """Start (or attach to) a background construction line-drawing job with live progress."""
    raw, ext, content_type, filename = await _resolve_input_image(file, source_path, user, settings)
    owner_key = resolve_owner_key(request, user, create_guest=True) or "guest:ephemeral"
    req_id = ctx_request_id.get()
    api_base = settings.line_drawing_api_url.strip()

    img_sha = hashlib.sha256(raw).hexdigest()[:16]
    dedupe_key = hashlib.sha256(
        f"ld:{img_sha}:{edge_threshold}:{feature_focus}:{subject_prompt}:{thin_lines}:{api_base}".encode()
    ).hexdigest()[:20]

    def _worker(job: ComputeJob) -> None:
        t0 = time.perf_counter()
        if not api_base:
            try:
                job.publish({"event": "progress", "progress_pct": 10, "label": "Starting line extractor…"})
                engine = get_line_drawing_engine(settings.models_dir)

                def _prog(pct: int, msg: str) -> None:
                    if job.cancel_event.is_set():
                        raise RuntimeError("__cancelled__")
                    job.publish({"event": "progress", "progress_pct": pct, "label": msg})

                gen_kwargs: dict[str, Any] = {
                    "edge_threshold": edge_threshold,
                    "feature_focus": feature_focus,
                    "subject_prompt": subject_prompt,
                    "thin_lines": thin_lines,
                }
                if "on_progress" in inspect.signature(engine.generate).parameters:
                    gen_kwargs["on_progress"] = _prog
                png_bytes, meta = engine.generate(raw, **gen_kwargs)
            except Exception as exc:
                if str(exc) == "__cancelled__" or job.cancel_event.is_set():
                    job.publish({"event": "cancelled", "code": "cancelled", "detail": "Line drawing cancelled."})
                    return
                _log.exception("line_drawing_job_failed", extra={"job_id": job.job_id, "input_kb": round(len(raw) / 1024, 1)})
                job.publish(
                    {
                        "event": "error",
                        "code": "line_drawing_error",
                        "http_status": 500,
                        "detail": f"Line drawing extraction failed: {exc}",
                    }
                )
                return

            elapsed_s = time.perf_counter() - t0
            elapsed_ms = int(round(elapsed_s * 1000))
            CV_STEP_DURATION.labels(step="line_drawing_generate").observe(elapsed_s)
            job.result_bytes = png_bytes
            job.result_media_type = "image/png"
            job.result_headers = {
                "Content-Disposition": "inline; filename=line-drawing.png",
                "X-Line-Drawing-Engine": "onnx-cpu",
                "X-Line-Drawing-Elapsed-Ms": str(elapsed_ms),
                "X-Line-Drawing-Cache-Hit": str(bool(meta.get("cache_hit"))).lower(),
                "X-Line-Drawing-Used-Mask": str(bool(meta.get("used_mask"))).lower(),
                "X-Line-Drawing-Boxes": str(int(meta.get("box_count", 0))),
            }
            out_meta = {
                "engine": "onnx-cpu",
                "elapsedMs": elapsed_ms,
                "cacheHit": bool(meta.get("cache_hit")),
                "usedMask": bool(meta.get("used_mask")),
                "boxes": int(meta.get("box_count", 0)),
            }
            job.publish(
                {
                    "event": "complete",
                    "progress_pct": 100,
                    "label": "Line drawing ready",
                    "meta": out_meta,
                }
            )
            return

        # Optional remote GPU proxy mode
        try:
            job.publish({"event": "progress", "progress_pct": 25, "label": "Sending image to line drawing service…"})
            url = f"{api_base.rstrip('/')}/guide"
            params = {
                "edge_threshold": edge_threshold,
                "feature_focus": feature_focus,
                "subject_prompt": subject_prompt,
                "thin_lines": str(thin_lines).lower(),
            }
            with httpx.Client(timeout=300.0) as client:
                upstream = client.post(url, params=params, files={"file": (filename, raw, content_type)})
        except httpx.TimeoutException:
            job.publish(
                {
                    "event": "error",
                    "code": "timeout",
                    "http_status": 504,
                    "detail": "Line drawing service timed out. Try again or turn off Thin lines.",
                }
            )
            return
        except httpx.RequestError:
            job.publish(
                {
                    "event": "error",
                    "code": "upstream_error",
                    "http_status": 502,
                    "detail": f"Could not reach line drawing service at {api_base}.",
                }
            )
            return

        if upstream.status_code != 200:
            body_text = upstream.text.strip()
            out_status = 503 if upstream.status_code in (429, 503) else 502
            msg = (
                "Remote GPU service is currently paused (rate limit 0/s). Clear LINE_DRAWING_API_URL in .env to use the built-in ONNX CPU engine."
                if upstream.status_code == 429 and "0/s" in body_text
                else body_text[:240] or f"Line drawing service returned HTTP {upstream.status_code}."
            )
            job.publish({"event": "error", "code": "upstream_error", "http_status": out_status, "detail": msg})
            return

        upstream_ct = upstream.headers.get("content-type", "").split(";")[0].strip().lower()
        if not upstream_ct.startswith("image/"):
            job.publish(
                {
                    "event": "error",
                    "code": "upstream_error",
                    "http_status": 502,
                    "detail": f"Line drawing service returned unexpected content-type ({upstream_ct or 'unknown'}).",
                }
            )
            return

        elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
        job.result_bytes = upstream.content
        job.result_media_type = upstream_ct
        job.result_headers = {"Content-Disposition": "inline; filename=line-drawing.png"}
        job.publish(
            {
                "event": "complete",
                "progress_pct": 100,
                "label": "Line drawing ready",
                "meta": {"engine": "remote", "elapsedMs": elapsed_ms, "cacheHit": False, "usedMask": False, "boxes": 0},
            }
        )

    job, _created = compute_job_manager.start_or_attach(
        kind="line_drawing",
        owner_key=owner_key,
        title=title.strip() or Path(filename).stem or "Line Drawing",
        artwork_id=artwork_id,
        dedupe_key=dedupe_key,
        request_id=req_id,
        initial_label="Extracting construction lines…",
        worker_fn=_worker,
    )
    return job.snapshot()


@router.post("/api/line-drawing/generate")
async def generate_line_drawing(
    settings: Annotated[Settings, Depends(get_settings)],
    file: UploadFile = File(...),
    edge_threshold: int = Query(default=80, ge=0, le=100),
    feature_focus: int = Query(default=40, ge=0, le=100),
    subject_prompt: str = Query(default=DEFAULT_SUBJECT_PROMPT, max_length=300),
    thin_lines: bool = Query(default=False),
) -> Response:
    """Extract a construction line drawing via the built-in ONNX CPU engine (or optional remote API)."""
    if file.content_type not in ALLOWED_MIME_TO_EXT:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, and WebP images are supported.")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded image is empty.")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 12 MB size limit.")

    ext = _detect_image_ext(raw)
    if ext is None:
        raise HTTPException(
            status_code=400, detail="File contents do not match a valid JPEG, PNG, or WebP image."
        )

    api_base = settings.line_drawing_api_url.strip()
    if not api_base:
        t0 = time.perf_counter()
        try:
            engine = get_line_drawing_engine(settings.models_dir)
            png_bytes, meta = await run_in_threadpool(
                engine.generate,
                raw,
                edge_threshold=edge_threshold,
                feature_focus=feature_focus,
                subject_prompt=subject_prompt,
                thin_lines=thin_lines,
            )
        except Exception as exc:
            _log.exception("line_drawing_failed", extra={"input_kb": round(len(raw) / 1024, 1)})
            raise HTTPException(
                status_code=500,
                detail=f"Line drawing extraction failed: {exc}",
            ) from exc

        elapsed_s = time.perf_counter() - t0
        elapsed_ms = int(round(elapsed_s * 1000))
        CV_STEP_DURATION.labels(step="line_drawing_generate").observe(elapsed_s)
        add_server_timing("cv", elapsed_s * 1000.0)
        _log.info(
            "line_drawing_complete",
            extra={
                "elapsed_ms": elapsed_ms,
                "input_kb": round(len(raw) / 1024, 1),
                "cache_hit": bool(meta.get("cache_hit")),
                "used_mask": bool(meta.get("used_mask")),
                "boxes": int(meta.get("box_count", 0)),
                "has_prompt": bool(subject_prompt.strip()),
                "rss_mb": get_rss_mb(),
            },
        )
        return Response(
            content=png_bytes,
            media_type="image/png",
            headers={
                "Content-Disposition": "inline; filename=line-drawing.png",
                "X-Line-Drawing-Engine": "onnx-cpu",
                "X-Line-Drawing-Elapsed-Ms": str(elapsed_ms),
                "X-Line-Drawing-Cache-Hit": str(bool(meta.get("cache_hit"))).lower(),
                "X-Line-Drawing-Used-Mask": str(bool(meta.get("used_mask"))).lower(),
                "X-Line-Drawing-Boxes": str(int(meta.get("box_count", 0))),
            },
        )

    try:
        upstream = await _call_line_drawing_service(
            api_base_url=api_base,
            image_bytes=raw,
            filename=file.filename or f"artwork.{ext}",
            content_type=file.content_type or "image/jpeg",
            edge_threshold=edge_threshold,
            feature_focus=feature_focus,
            subject_prompt=subject_prompt,
            thin_lines=thin_lines,
        )
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=504,
            detail="Line drawing service timed out. Try again or turn off Thin lines.",
        ) from exc
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not reach line drawing service at {api_base}.",
        ) from exc

    if upstream.status_code != 200:
        body_text = upstream.text.strip()
        if upstream.status_code == 429 and "0/s" in body_text:
            raise HTTPException(
                status_code=503,
                detail=(
                    "Remote GPU service is currently paused (rate limit 0/s). "
                    "Clear LINE_DRAWING_API_URL in .env to use the built-in ONNX CPU engine."
                ),
            )
        detail = ""
        try:
            parsed = upstream.json()
            if isinstance(parsed, dict) and parsed.get("detail"):
                detail = str(parsed["detail"])
        except ValueError:
            pass
        if not detail:
            detail = body_text[:240] or f"Line drawing service returned HTTP {upstream.status_code}."
        out_status = 503 if upstream.status_code in (429, 503) else 502
        raise HTTPException(status_code=out_status, detail=detail)

    upstream_ct = upstream.headers.get("content-type", "").split(";")[0].strip().lower()
    if not upstream_ct.startswith("image/"):
        snippet = upstream.text[:200]
        raise HTTPException(
            status_code=502,
            detail=f"Line drawing service returned unexpected content-type ({upstream_ct or 'unknown'}): {snippet}",
        )

    return Response(
        content=upstream.content,
        media_type=upstream_ct,
        headers={"Content-Disposition": "inline; filename=line-drawing.png"},
    )
