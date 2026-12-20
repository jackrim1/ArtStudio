import base64
import re
import shutil
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.auth import get_current_user
from backend.config import Settings, get_settings
from backend.db import get_db
from backend.models import Study, User, utcnow
from backend.schemas import StudyCreate, StudyDetail, StudySummary, StudyUpdate

router = APIRouter(prefix="/api/studies", tags=["studies"])

DATA_URL_RE = re.compile(r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$")
MAX_THUMB_BYTES = 700 * 1024


def _save_thumbnail(data_url: str | None, user_id: int, settings: Settings) -> str | None:
    if not data_url:
        return None
    match = DATA_URL_RE.match(data_url.strip())
    if not match:
        raise HTTPException(status_code=400, detail="Invalid thumbnail image format.")

    ext = "jpg" if match.group(1) == "jpeg" else match.group(1)
    try:
        raw = base64.b64decode(match.group(2), validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 thumbnail data.") from exc

    if len(raw) > MAX_THUMB_BYTES:
        raise HTTPException(status_code=400, detail="Thumbnail image is too large.")

    user_dir = settings.thumbnails_dir / str(user_id)
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.{ext}"
    (user_dir / filename).write_bytes(raw)
    return f"/api/media/thumbnails/{filename}"


def _delete_thumbnail_file(thumb_path: str | None, user_id: int, settings: Settings) -> None:
    if not thumb_path or not thumb_path.startswith("/api/media/thumbnails/"):
        return
    filename = Path(thumb_path).name
    target = settings.thumbnails_dir / str(user_id) / filename
    if target.is_file():
        target.unlink(missing_ok=True)


def _get_owned_study(study_id: int, user: User, db: Session) -> Study:
    study = db.scalar(
        select(Study).where(Study.id == study_id, Study.user_id == user.id)
    )
    if study is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Study not found.")
    return study


@router.get("", response_model=list[StudySummary])
def list_studies(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[Study]:
    stmt = (
        select(Study)
        .where(Study.user_id == user.id)
        .order_by(Study.updated_at.desc(), Study.id.desc())
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=StudyDetail, status_code=status.HTTP_201_CREATED)
def create_study(
    payload: StudyCreate,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Study:
    thumb_path = _save_thumbnail(payload.thumbnail_data_url, user.id, settings)
    study = Study(
        user_id=user.id,
        title=payload.title.strip(),
        photo_path=payload.photo_path,
        thumbnail_path=thumb_path,
        mood_json=payload.mood_json,
        form_count=payload.form_count,
        use_semantics=payload.use_semantics,
        ground_hex=payload.ground_hex,
        state_json=payload.state_json,
    )
    db.add(study)
    db.commit()
    db.refresh(study)
    return study


@router.get("/{study_id}", response_model=StudyDetail)
def get_study(
    study_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> Study:
    return _get_owned_study(study_id, user, db)


@router.put("/{study_id}", response_model=StudyDetail)
def update_study(
    study_id: int,
    payload: StudyUpdate,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Study:
    study = _get_owned_study(study_id, user, db)
    updates = payload.model_dump(exclude_unset=True)

    thumb_data_url = updates.pop("thumbnail_data_url", None)
    if thumb_data_url is not None:
        new_thumb = _save_thumbnail(thumb_data_url, user.id, settings)
        old_thumb = study.thumbnail_path
        study.thumbnail_path = new_thumb
        _delete_thumbnail_file(old_thumb, user.id, settings)

    if "title" in updates and updates["title"] is not None:
        updates["title"] = updates["title"].strip()

    for field, value in updates.items():
        setattr(study, field, value)

    study.updated_at = utcnow()
    db.commit()
    db.refresh(study)
    return study


@router.post("/{study_id}/duplicate", response_model=StudyDetail, status_code=status.HTTP_201_CREATED)
def duplicate_study(
    study_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Study:
    original = _get_owned_study(study_id, user, db)

    copied_thumb: str | None = None
    if original.thumbnail_path and original.thumbnail_path.startswith("/api/media/thumbnails/"):
        src_file = settings.thumbnails_dir / str(user.id) / Path(original.thumbnail_path).name
        if src_file.is_file():
            dst_name = f"{uuid.uuid4().hex}{src_file.suffix}"
            shutil.copy2(src_file, src_file.parent / dst_name)
            copied_thumb = f"/api/media/thumbnails/{dst_name}"

    base_title = original.title[:185]
    clone = Study(
        user_id=user.id,
        title=f"{base_title} (copy)",
        photo_path=original.photo_path,
        thumbnail_path=copied_thumb,
        mood_json=dict(original.mood_json),
        form_count=original.form_count,
        use_semantics=original.use_semantics,
        ground_hex=original.ground_hex,
        state_json=dict(original.state_json),
    )
    db.add(clone)
    db.commit()
    db.refresh(clone)
    return clone


@router.delete("/{study_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_study(
    study_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    study = _get_owned_study(study_id, user, db)
    old_thumb = study.thumbnail_path
    db.delete(study)
    db.commit()
    _delete_thumbnail_file(old_thumb, user.id, settings)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
