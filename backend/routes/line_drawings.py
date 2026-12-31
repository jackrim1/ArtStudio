import time
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from fastapi.concurrency import run_in_threadpool

from backend.config import Settings, get_settings
from backend.line_drawing_engine import DEFAULT_SUBJECT_PROMPT, get_line_drawing_engine
from backend.observability import CV_STEP_DURATION, add_server_timing, get_logger, get_rss_mb
from backend.routes.uploads import ALLOWED_MIME_TO_EXT, MAX_IMAGE_BYTES, _detect_image_ext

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
