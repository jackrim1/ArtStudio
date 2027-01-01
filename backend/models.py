from datetime import datetime, timezone
from typing import Any

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, JSON, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    google_sub: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    avatar_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    ingest_token_hash: Mapped[str | None] = mapped_column(String(128), unique=True, index=True, nullable=True)
    ingest_token_prefix: Mapped[str | None] = mapped_column(String(24), nullable=True)
    ingest_created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    studies: Mapped[list["Study"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    style_references: Mapped[list["StyleReference"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    artworks: Mapped[list["Artwork"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    line_drawings: Mapped[list["LineDrawing"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    layer_plans: Mapped[list["PaintingLayerPlan"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    mixer_config: Mapped["MixerConfig | None"] = relationship(
        back_populates="user", cascade="all, delete-orphan", uselist=False
    )
    mixer_pigments: Mapped[list["MixerPigment"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    mixer_channels: Mapped[list["MixerChannel"]] = relationship(
        back_populates="user", cascade="all, delete-orphan", order_by="MixerChannel.position"
    )
    mixer_sessions: Mapped[list["MixerSession"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    mixer_calibrations: Mapped[list["MixerCalibration"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )


class Study(Base):
    __tablename__ = "studies"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    photo_path: Mapped[str] = mapped_column(String(500), nullable=False)
    thumbnail_path: Mapped[str | None] = mapped_column(String(500), nullable=True)

    # Mood & segmentation settings
    mood_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    form_count: Mapped[int] = mapped_column(Integer, default=12, nullable=False)
    use_semantics: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    ground_hex: Mapped[str] = mapped_column(String(16), default="#d8b49b", nullable=False)

    # Canvas work: formFills, customMixes, customMerges, customSplits
    state_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="studies")


class Artwork(Base):
    __tablename__ = "artworks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    image_path: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="artworks")
    line_drawings: Mapped[list["LineDrawing"]] = relationship(
        back_populates="artwork",
        cascade="all, delete-orphan",
        order_by="desc(LineDrawing.created_at), desc(LineDrawing.id)",
    )
    layer_plans: Mapped[list["PaintingLayerPlan"]] = relationship(
        back_populates="artwork",
        cascade="all, delete-orphan",
        order_by="desc(PaintingLayerPlan.updated_at), desc(PaintingLayerPlan.id)",
    )

    @property
    def line_drawing_count(self) -> int:
        return len(self.line_drawings)

    @property
    def latest_line_drawing_path(self) -> str | None:
        return self.line_drawings[0].image_path if self.line_drawings else None

    @property
    def has_pbn(self) -> bool:
        return any(
            isinstance(d.settings_json, dict) and d.settings_json.get("kind") == "paint_by_numbers"
            for d in self.line_drawings
        )

    @property
    def layer_plan_count(self) -> int:
        return len(self.layer_plans)

    @property
    def latest_layer_plan_status(self) -> str | None:
        return self.layer_plans[0].status if self.layer_plans else None


class LineDrawing(Base):
    __tablename__ = "line_drawings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    artwork_id: Mapped[int] = mapped_column(
        ForeignKey("artworks.id", ondelete="CASCADE"), index=True, nullable=False
    )
    image_path: Mapped[str] = mapped_column(String(500), nullable=False)
    settings_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship(back_populates="line_drawings")
    artwork: Mapped[Artwork] = relationship(back_populates="line_drawings")


class PaintingLayerPlan(Base):
    __tablename__ = "painting_layer_plans"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    artwork_id: Mapped[int] = mapped_column(
        ForeignKey("artworks.id", ondelete="CASCADE"), index=True, nullable=False
    )
    title: Mapped[str] = mapped_column(String(200), default="Layered Painting Plan", nullable=False)
    quality_tier: Mapped[str] = mapped_column(String(32), default="standard", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="planned", index=True, nullable=False)
    artist_summary: Mapped[str] = mapped_column(String(2000), default="", nullable=False)
    ground_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    strategy_brief_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True, default=None)
    stages_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list, nullable=False)
    error_message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="layer_plans")
    artwork: Mapped[Artwork] = relationship(back_populates="layer_plans")


class StyleReference(Base):
    __tablename__ = "style_references"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    image_path: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship(back_populates="style_references")


class MixerConfig(Base):
    __tablename__ = "mixer_configs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), unique=True, index=True, nullable=False
    )
    adapter_type: Mapped[str] = mapped_column(String(32), default="simulator", nullable=False)
    shed_endpoint_url: Mapped[str] = mapped_column(
        String(300), default="http://127.0.0.1:7125", nullable=False
    )
    agent_token_hash: Mapped[str | None] = mapped_column(String(128), index=True, nullable=True)
    agent_token_prefix: Mapped[str | None] = mapped_column(String(24), nullable=True)
    shed_armed_state: Mapped[str] = mapped_column(String(32), default="armed", nullable=False)
    shed_armed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    agent_last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    camera_snapshot_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    uncapped_warn_hours: Mapped[int] = mapped_column(Integer, default=12, nullable=False)
    min_dispensable_ml: Mapped[float] = mapped_column(Float, default=0.010, nullable=False)
    sparsity_weight: Mapped[float] = mapped_column(Float, default=0.12, nullable=False)
    saunderson_k1: Mapped[float] = mapped_column(Float, default=0.04, nullable=False)
    saunderson_k2: Mapped[float] = mapped_column(Float, default=0.60, nullable=False)
    dispense_mode: Mapped[str] = mapped_column(String(32), default="remote_tray", nullable=False)
    simulator_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="mixer_config")


class MixerPigment(Base):
    __tablename__ = "mixer_pigments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    brand: Mapped[str] = mapped_column(String(120), default="Artist Oil", nullable=False)
    colour_index: Mapped[str | None] = mapped_column(String(32), nullable=True)
    display_hex: Mapped[str] = mapped_column(String(16), nullable=False)
    density_g_per_ml: Mapped[float] = mapped_column(Float, default=1.45, nullable=False)
    tinting_strength: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)
    wavelengths_json: Mapped[list[int]] = mapped_column(JSON, default=list, nullable=False)
    k_spectrum_json: Mapped[list[float]] = mapped_column(JSON, default=list, nullable=False)
    s_spectrum_json: Mapped[list[float]] = mapped_column(JSON, default=list, nullable=False)
    calibration_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="mixer_pigments")


class MixerChannel(Base):
    __tablename__ = "mixer_channels"
    __table_args__ = (UniqueConstraint("user_id", "position", name="uq_mixer_channel_user_pos"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    label: Mapped[str] = mapped_column(String(16), nullable=False)
    driver_axis_key: Mapped[str] = mapped_column(String(16), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    pigment_id: Mapped[int | None] = mapped_column(
        ForeignKey("mixer_pigments.id", ondelete="SET NULL"), nullable=True
    )
    syringe_capacity_ml: Mapped[float] = mapped_column(Float, default=10.0, nullable=False)
    barrel_inner_diameter_mm: Mapped[float] = mapped_column(Float, default=15.75, nullable=False)
    tip_gauge: Mapped[str] = mapped_column(String(32), default="14G (1.6 mm)", nullable=False)
    max_stroke_mm: Mapped[float] = mapped_column(Float, default=51.5, nullable=False)
    ml_per_mm: Mapped[float] = mapped_column(Float, default=0.1948, nullable=False)
    current_position_mm: Mapped[float] = mapped_column(Float, default=2.0, nullable=False)
    primed_origin_mm: Mapped[float] = mapped_column(Float, default=2.0, nullable=False)
    prime_mm: Mapped[float] = mapped_column(Float, default=0.45, nullable=False)
    extrude_mm_s: Mapped[float] = mapped_column(Float, default=1.2, nullable=False)
    dwell_ms: Mapped[int] = mapped_column(Integer, default=450, nullable=False)
    retract_mm: Mapped[float] = mapped_column(Float, default=0.45, nullable=False)
    retract_mm_s: Mapped[float] = mapped_column(Float, default=4.0, nullable=False)
    simulator_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="mixer_channels")
    pigment: Mapped[MixerPigment | None] = relationship()


class MixerSession(Base):
    __tablename__ = "mixer_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    starred: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    target_hex: Mapped[str] = mapped_column(String(16), nullable=False)
    illuminant: Mapped[str] = mapped_column(String(8), default="D65", nullable=False)
    requested_volume_ml: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)
    predicted_hex: Mapped[str] = mapped_column(String(16), nullable=False)
    predicted_lab_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    predicted_delta_e00: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    out_of_gamut: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    gamut_note: Mapped[str | None] = mapped_column(String(400), nullable=True)
    quantum_warning: Mapped[str | None] = mapped_column(String(400), nullable=True)
    recommended_min_batch_ml: Mapped[float | None] = mapped_column(Float, nullable=True)
    dispense_mode: Mapped[str] = mapped_column(String(32), default="remote_tray", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="draft", index=True, nullable=False)
    fault_message: Mapped[str | None] = mapped_column(String(400), nullable=True)
    items_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list, nullable=False)
    observed_feedback_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    dispensed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    user: Mapped[User] = relationship(back_populates="mixer_sessions")


class MixerCalibration(Base):
    __tablename__ = "mixer_calibrations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    kind: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    pigment_id: Mapped[int | None] = mapped_column(
        ForeignKey("mixer_pigments.id", ondelete="SET NULL"), nullable=True
    )
    channel_id: Mapped[int | None] = mapped_column(
        ForeignKey("mixer_channels.id", ondelete="SET NULL"), nullable=True
    )
    notes: Mapped[str | None] = mapped_column(String(400), nullable=True)
    input_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    previous_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    applied_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    rolled_back_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    applied_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship(back_populates="mixer_calibrations")
    pigment: Mapped[MixerPigment | None] = relationship()
    channel: Mapped[MixerChannel | None] = relationship()
