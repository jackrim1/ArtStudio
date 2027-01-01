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
    has_pbn: bool = False
    layer_plan_count: int = 0
    latest_layer_plan_status: str | None = None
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


class LayerPaletteMixSchema(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    hex: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    mix_recipe: str = Field(default="", max_length=300)
    role: str = Field(default="", max_length=120)


class LineDrawingAidSchema(BaseModel):
    recommended: bool = False
    opacity_pct: int = Field(default=35, ge=0, le=80)
    note: str = Field(default="", max_length=300)


class GroundSchema(BaseModel):
    name: str = Field(default="Warm Raw-Sienna Linen", max_length=120)
    hex: str = Field(default="#C99A6E", pattern=r"^#[0-9a-fA-F]{6}$")
    visible_evidence: str = Field(default="", max_length=500)


class PaintingStageSchema(BaseModel):
    stage_index: int = Field(ge=0, le=12)
    key: str = Field(default="", max_length=64)
    title: str = Field(min_length=1, max_length=160)
    session: str = Field(default="Session 1: Underpainting", max_length=120)
    drying_before: str = Field(default="wet_on_wet", max_length=32)
    technique: str = Field(default="opaque_block_in", max_length=48)
    brush_suggestion: str = Field(default="#8 flat hog bristle", max_length=160)
    line_drawing_aid: LineDrawingAidSchema = Field(default_factory=LineDrawingAidSchema)
    palette_mixes: list[LayerPaletteMixSchema] = Field(default_factory=list)
    artist_notes: str = Field(default="", max_length=1200)
    reverse_peel_prompt: str = Field(default="", max_length=1500)
    image_path: str | None = Field(default=None, max_length=500)
    line_drawing_path: str | None = Field(default=None, max_length=500)


class LayerPlanAnalyzeRequest(BaseModel):
    quality_tier: str = Field(default="standard", pattern=r"^(standard|pro)$")
    target_stages: int = Field(default=7, ge=4, le=9)
    auto_render: bool = False


class LayerPlanUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    quality_tier: str | None = Field(default=None, pattern=r"^(standard|pro)$")
    artist_summary: str | None = Field(default=None, max_length=2000)
    ground_json: GroundSchema | None = None
    strategy_brief_json: dict[str, Any] | None = None
    stages_json: list[PaintingStageSchema] | None = None


class StageRepeelRequest(BaseModel):
    reverse_peel_prompt: str | None = Field(default=None, max_length=1500)
    quality_tier: str | None = Field(default=None, pattern=r"^(standard|pro)$")
    cascade: bool = False


class PaintingLayerPlanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    artwork_id: int | None = None
    title: str
    quality_tier: str
    status: str
    artist_summary: str
    ground_json: dict[str, Any]
    strategy_brief_json: dict[str, Any] | None = None
    stages_json: list[dict[str, Any]]
    error_message: str | None = None
    is_demo: bool = False
    line_drawing_path: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
