import json
import uuid
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from backend.auth import get_current_user
from backend.config import Settings, get_settings
from backend.db import get_db
from backend.layer_jobs import job_manager
from backend.models import Artwork, LineDrawing, Study, StyleReference, User, utcnow
from backend.routes.uploads import ALLOWED_MIME_TO_EXT, MAX_IMAGE_BYTES, _detect_image_ext
from backend.schemas import (
    ArtworkCreate,
    ArtworkDetail,
    ArtworkSummary,
    ArtworkUpdate,
    LineDrawingOut,
)

router = APIRouter(prefix="/api/artworks", tags=["artworks"])


def _delete_line_drawing_file(image_path: str | None, user_id: int, settings: Settings) -> None:
    if not image_path or not image_path.startswith("/api/media/line_drawings/"):
        return
    filename = Path(image_path).name
    target = settings.line_drawings_dir / str(user_id) / filename
    if target.is_file():
        target.unlink(missing_ok=True)


def _delete_layer_plan_file(image_path: str | None, user_id: int, settings: Settings) -> None:
    if not image_path or not image_path.startswith("/api/media/layer_plans/"):
        return
    filename = Path(image_path).name
    target = settings.layer_plans_dir / str(user_id) / filename
    if target.is_file():
        target.unlink(missing_ok=True)


def _delete_upload_if_unreferenced(
    image_path: str | None, user_id: int, db: Session, settings: Settings
) -> None:
    if not image_path or not image_path.startswith("/api/media/uploads/"):
        return
    still_used = (
        db.scalar(select(Artwork.id).where(Artwork.user_id == user_id, Artwork.image_path == image_path).limit(1))
        is not None
        or db.scalar(select(Study.id).where(Study.user_id == user_id, Study.photo_path == image_path).limit(1))
        is not None
        or db.scalar(
            select(StyleReference.id)
            .where(StyleReference.user_id == user_id, StyleReference.image_path == image_path)
            .limit(1)
        )
        is not None
    )
    if still_used:
        return
    filename = Path(image_path).name
    target = settings.uploads_dir / str(user_id) / filename
    if target.is_file():
        target.unlink(missing_ok=True)
    thumb_dir = settings.thumbnails_dir / str(user_id)
    if thumb_dir.is_dir():
        for cached in thumb_dir.glob(f"grid_uploads_{Path(filename).stem}_*.jpg"):
            cached.unlink(missing_ok=True)


def _get_owned_artwork(artwork_id: int, user: User, db: Session) -> Artwork:
    artwork = db.scalar(
        select(Artwork)
        .options(selectinload(Artwork.line_drawings), selectinload(Artwork.layer_plans))
        .where(Artwork.id == artwork_id, Artwork.user_id == user.id)
    )
    if artwork is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artwork not found.")
    return artwork


@router.get("", response_model=list[ArtworkSummary])
def list_artworks(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[Artwork]:
    stmt = (
        select(Artwork)
        .options(selectinload(Artwork.line_drawings), selectinload(Artwork.layer_plans))
        .where(Artwork.user_id == user.id)
        .order_by(Artwork.updated_at.desc(), Artwork.id.desc())
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=ArtworkDetail, status_code=status.HTTP_201_CREATED)
def create_artwork(
    payload: ArtworkCreate,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> Artwork:
    artwork = Artwork(
        user_id=user.id,
        title=payload.title.strip(),
        image_path=payload.image_path,
    )
    db.add(artwork)
    db.commit()
    return _get_owned_artwork(artwork.id, user, db)


@router.get("/{artwork_id}", response_model=ArtworkDetail)
def get_artwork(
    artwork_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> Artwork:
    return _get_owned_artwork(artwork_id, user, db)


@router.patch("/{artwork_id}", response_model=ArtworkDetail)
def update_artwork(
    artwork_id: int,
    payload: ArtworkUpdate,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> Artwork:
    artwork = _get_owned_artwork(artwork_id, user, db)
    artwork.title = payload.title.strip()
    artwork.updated_at = utcnow()
    db.commit()
    return _get_owned_artwork(artwork.id, user, db)


@router.delete("/{artwork_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_artwork(
    artwork_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    artwork = _get_owned_artwork(artwork_id, user, db)
    old_image = artwork.image_path
    old_drawings = [d.image_path for d in artwork.line_drawings]
    old_layer_files: list[str] = []
    for lp in artwork.layer_plans:
        job_manager.cancel(lp.id, user.id)
        for stage in lp.stages_json or []:
            if isinstance(stage, dict):
                if isinstance(stage.get("image_path"), str):
                    old_layer_files.append(stage["image_path"])
                if isinstance(stage.get("line_drawing_path"), str):
                    old_layer_files.append(stage["line_drawing_path"])
    db.delete(artwork)
    db.commit()
    for img_path in old_drawings:
        _delete_line_drawing_file(img_path, user.id, settings)
    for lp_path in old_layer_files:
        _delete_layer_plan_file(lp_path, user.id, settings)
    _delete_upload_if_unreferenced(old_image, user.id, db, settings)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{artwork_id}/line-drawings", response_model=list[LineDrawingOut])
def list_artwork_line_drawings(
    artwork_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[LineDrawing]:
    artwork = _get_owned_artwork(artwork_id, user, db)
    return list(artwork.line_drawings)


@router.post(
    "/{artwork_id}/line-drawings",
    response_model=LineDrawingOut,
    status_code=status.HTTP_201_CREATED,
)
async def save_artwork_line_drawing(
    artwork_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    file: UploadFile = File(...),
    settings_json: str = Form(default="{}"),
) -> LineDrawing:
    artwork = _get_owned_artwork(artwork_id, user, db)

    if file.content_type not in ALLOWED_MIME_TO_EXT:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, and WebP images are supported.")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded line drawing is empty.")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 12 MB size limit.")

    ext = _detect_image_ext(raw)
    if ext is None:
        raise HTTPException(
            status_code=400, detail="File contents do not match a valid JPEG, PNG, or WebP image."
        )

    parsed_settings: dict[str, Any] = {}
    if settings_json.strip():
        try:
            loaded = json.loads(settings_json)
            if isinstance(loaded, dict):
                parsed_settings = loaded
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail="Invalid settings_json payload.") from exc

    user_dir = settings.line_drawings_dir / str(user.id)
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.{ext}"
    (user_dir / filename).write_bytes(raw)

    drawing = LineDrawing(
        user_id=user.id,
        artwork_id=artwork.id,
        image_path=f"/api/media/line_drawings/{filename}",
        settings_json=parsed_settings,
    )
    artwork.updated_at = utcnow()
    db.add(drawing)
    db.commit()
    db.refresh(drawing)
    return drawing


@router.delete(
    "/{artwork_id}/line-drawings/{drawing_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_artwork_line_drawing(
    artwork_id: int,
    drawing_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    artwork = _get_owned_artwork(artwork_id, user, db)
    drawing = db.scalar(
        select(LineDrawing).where(
            LineDrawing.id == drawing_id,
            LineDrawing.artwork_id == artwork.id,
            LineDrawing.user_id == user.id,
        )
    )
    if drawing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Line drawing not found.")

    img_path = drawing.image_path
    db.delete(drawing)
    db.commit()
    _delete_line_drawing_file(img_path, user.id, settings)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
