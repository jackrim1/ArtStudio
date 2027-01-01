"""Unified polling, SSE streaming, result fetch, and cancel routes for background jobs."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse

from backend.auth import get_optional_user
from backend.background_jobs import (
    compute_job_manager,
    resolve_owner_key,
    stream_compute_job_sse,
)
from backend.layer_jobs import job_manager as layer_job_manager
from backend.models import User

router = APIRouter(prefix="/api/jobs", tags=["background jobs"])


@router.get("")
def list_jobs(
    request: Request,
    user: Annotated[User | None, Depends(get_optional_user)],
) -> dict[str, Any]:
    owner_key = resolve_owner_key(request, user, create_guest=False)
    jobs: list[dict[str, Any]] = []
    if owner_key is not None:
        jobs.extend(compute_job_manager.list_recent(owner_key))
    if user is not None:
        jobs.extend(layer_job_manager.list_recent_for_user(user.id))
    jobs.sort(key=lambda item: (not bool(item.get("active")), float(item.get("elapsed_s") or 0.0)))
    return {"jobs": jobs}


@router.get("/{job_id}")
def get_job_status(
    job_id: str,
    request: Request,
    user: Annotated[User | None, Depends(get_optional_user)],
) -> dict[str, Any]:
    owner_key = resolve_owner_key(request, user, create_guest=False)
    if owner_key is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    job = compute_job_manager.get(job_id, owner_key)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job.snapshot()


@router.get("/{job_id}/stream")
async def stream_job(
    job_id: str,
    request: Request,
    user: Annotated[User | None, Depends(get_optional_user)],
) -> StreamingResponse:
    owner_key = resolve_owner_key(request, user, create_guest=False)
    if owner_key is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    job = compute_job_manager.get(job_id, owner_key)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return StreamingResponse(
        stream_compute_job_sse(job, heartbeat_interval_s=12.0),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/{job_id}/result")
def get_job_result(
    job_id: str,
    request: Request,
    user: Annotated[User | None, Depends(get_optional_user)],
) -> Response:
    owner_key = resolve_owner_key(request, user, create_guest=False)
    if owner_key is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    job = compute_job_manager.get(job_id, owner_key)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if not job.done_event.is_set():
        raise HTTPException(status_code=409, detail="Job is still running.")
    if job.status == "cancelled":
        raise HTTPException(status_code=409, detail=job.error_detail or "Job cancelled.")
    if job.status == "failed":
        raise HTTPException(
            status_code=job.http_status or 500,
            detail=job.error_detail or "Job failed.",
        )
    if job.result_bytes is not None:
        return Response(
            content=job.result_bytes,
            media_type=job.result_media_type or "application/octet-stream",
            headers=dict(job.result_headers),
        )
    return JSONResponse(content=job.result_json or {})


@router.post("/{job_id}/cancel")
def cancel_job(
    job_id: str,
    request: Request,
    user: Annotated[User | None, Depends(get_optional_user)],
) -> dict[str, Any]:
    owner_key = resolve_owner_key(request, user, create_guest=False)
    if owner_key is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    job = compute_job_manager.get(job_id, owner_key)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    compute_job_manager.cancel(job_id, owner_key)
    return job.snapshot()
