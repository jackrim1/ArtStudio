from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    name: str
    avatar_url: str | None = None


class AuthStatusOut(BaseModel):
    user: UserOut | None
    google_oauth_configured: bool


class MoodSchema(BaseModel):
    season: str = "winter"
    lightColor: str = "warm"
    overcast: str = "clear"


class StudyBase(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    photo_path: str = Field(min_length=1, max_length=500)
    mood_json: dict[str, Any] = Field(default_factory=lambda: MoodSchema().model_dump())
    form_count: int = Field(default=12, ge=6, le=40)
    use_semantics: bool = True
    ground_hex: str = Field(default="#d8b49b", pattern=r"^#[0-9a-fA-F]{6}$")
    state_json: dict[str, Any] = Field(default_factory=dict)


class StudyCreate(StudyBase):
    thumbnail_data_url: str | None = None


class StudyUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    photo_path: str | None = Field(default=None, min_length=1, max_length=500)
    mood_json: dict[str, Any] | None = None
    form_count: int | None = Field(default=None, ge=6, le=40)
    use_semantics: bool | None = None
    ground_hex: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    state_json: dict[str, Any] | None = None
    thumbnail_data_url: str | None = None


class LineDrawingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    artwork_id: int
    image_path: str
    settings_json: dict[str, Any]
    created_at: datetime


class ArtworkCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    image_path: str = Field(min_length=1, max_length=500)


class ArtworkUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class ArtworkSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    image_path: str
    line_drawing_count: int = 0
    latest_line_drawing_path: str | None = None
    created_at: datetime
    updated_at: datetime


class ArtworkDetail(ArtworkSummary):
    line_drawings: list[LineDrawingOut] = Field(default_factory=list)


class StudySummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    photo_path: str
    thumbnail_path: str | None = None
    mood_json: dict[str, Any]
    form_count: int
    ground_hex: str
    created_at: datetime
    updated_at: datetime


class StudyDetail(StudySummary):
    use_semantics: bool
    state_json: dict[str, Any]


class StyleRefOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    image_path: str
    created_at: datetime


class UploadOut(BaseModel):
    path: str
    filename: str
