import re
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.auth import get_current_user
from backend.config import Settings, get_settings
from backend.db import get_db
from backend.models import StyleReference, User
from backend.schemas import StyleRefOut, UploadOut

router = APIRouter(tags=["uploads & styles"])

MAX_IMAGE_BYTES = 12 * 1024 * 1024
ALLOWED_MIME_TO_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}
SAFE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp)$")


def _detect_image_ext(raw: bytes) -> str | None:
    """Verify actual image magic bytes rather than trusting the client MIME type alone."""
    if raw.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "webp"
    return None


async def _store_user_image(file: UploadFile, user: User, settings: Settings) -> tuple[str, str]:
    if file.content_type not in ALLOWED_MIME_TO_EXT:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, and WebP images are supported.")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded image is empty.")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 12 MB size limit.")

    ext = _detect_image_ext(raw)
    if ext is None:
        raise HTTPException(status_code=400, detail="File contents do not match a valid JPEG, PNG, or WebP image.")

    user_dir = settings.uploads_dir / str(user.id)
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.{ext}"
    (user_dir / filename).write_bytes(raw)
    return f"/api/media/uploads/{filename}", filename


@router.post("/api/uploads/photo", response_model=UploadOut, status_code=status.HTTP_201_CREATED)
async def upload_photo(
    user: Annotated[User, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
    file: UploadFile = File(...),
) -> UploadOut:
    path, filename = await _store_user_image(file, user, settings)
    return UploadOut(path=path, filename=filename)


@router.get("/api/styles", response_model=list[StyleRefOut])
def list_style_references(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[StyleReference]:
    stmt = (
        select(StyleReference)
        .where(StyleReference.user_id == user.id)
        .order_by(StyleReference.created_at.asc(), StyleReference.id.asc())
    )
    return list(db.scalars(stmt).all())


@router.post("/api/styles", response_model=StyleRefOut, status_code=status.HTTP_201_CREATED)
async def create_style_reference(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    file: UploadFile = File(...),
    name: str = Form(default=""),
) -> StyleReference:
    image_path, _ = await _store_user_image(file, user, settings)
    clean_name = name.strip() or Path(file.filename or "Reference").stem
    ref = StyleReference(
        user_id=user.id,
        name=clean_name[:200],
        image_path=image_path,
    )
    db.add(ref)
    db.commit()
    db.refresh(ref)
    return ref


@router.delete("/api/styles/{style_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_style_reference(
    style_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    ref = db.scalar(
        select(StyleReference).where(StyleReference.id == style_id, StyleReference.user_id == user.id)
    )
    if ref is None:
        raise HTTPException(status_code=404, detail="Style reference not found.")

    img_path = ref.image_path
    db.delete(ref)
    db.commit()

    if img_path.startswith("/api/media/uploads/"):
        target = settings.uploads_dir / str(user.id) / Path(img_path).name
        if target.is_file():
            target.unlink(missing_ok=True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _get_or_build_grid_thumb(
    file_path: Path,
    *,
    bucket: str,
    user_id: int,
    max_width: int,
    settings: Settings,
) -> Path:
    """Build & cache a lightweight JPEG thumbnail (~15-25 KB) for index grids."""
    thumb_dir = settings.thumbnails_dir / str(user_id)
    thumb_dir.mkdir(parents=True, exist_ok=True)
    cache_path = thumb_dir / f"grid_{bucket}_{file_path.stem}_{max_width}.jpg"
    if cache_path.is_file():
        return cache_path
    with Image.open(file_path) as im:
        img = ImageOps.exif_transpose(im).convert("RGB")
        if img.width > max_width or img.height > max_width:
            img.thumbnail((max_width, max_width), Image.Resampling.LANCZOS)
        tmp_path = thumb_dir / f".tmp_{uuid.uuid4().hex}.jpg"
        img.save(tmp_path, format="JPEG", quality=82, optimize=True)
        tmp_path.replace(cache_path)
    return cache_path


@router.get("/api/media/{bucket}/{filename}")
def serve_user_media(
    bucket: str,
    filename: str,
    user: Annotated[User, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
    w: int | None = Query(default=None, ge=64, le=1200),
):
    """Serve user-uploaded photos, thumbnails, and saved line drawings only to their owning user."""
    bucket_dirs = {
        "uploads": settings.uploads_dir,
        "thumbnails": settings.thumbnails_dir,
        "line_drawings": settings.line_drawings_dir,
        "layer_plans": settings.layer_plans_dir,
    }
    base = bucket_dirs.get(bucket)
    if base is None:
        raise HTTPException(status_code=404, detail="Not found.")
    if not SAFE_FILENAME_RE.match(filename):
        raise HTTPException(status_code=400, detail="Invalid filename.")

    file_path = base / str(user.id) / filename
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="File not found.")
    serve_path = file_path
    if w is not None and bucket in ("uploads", "layer_plans"):
        try:
            serve_path = _get_or_build_grid_thumb(
                file_path, bucket=bucket, user_id=user.id, max_width=w, settings=settings
            )
        except Exception:
            serve_path = file_path
    # Media filenames are immutable random UUIDs; cache privately in the user's browser
    # to prevent redundant refetches on stage switches while keeping shared caches off.
    return FileResponse(
        serve_path,
        headers={"Cache-Control": "private, max-age=86400, immutable"},
    )
