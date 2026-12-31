import time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool

from backend.config import Settings, get_settings
from backend.observability import CV_STEP_DURATION, add_server_timing, get_logger, get_rss_mb
from backend.pbn_common import serialize_pbn_result
from backend.pbn_engine import generate_paint_by_numbers
from backend.routes.uploads import ALLOWED_MIME_TO_EXT, MAX_IMAGE_BYTES, _detect_image_ext

router = APIRouter(tags=["paint by numbers"])
_log = get_logger("pbn")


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
