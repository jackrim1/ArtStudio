from datetime import datetime, timezone
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, String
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

    @property
    def line_drawing_count(self) -> int:
        return len(self.line_drawings)

    @property
    def latest_line_drawing_path(self) -> str | None:
        return self.line_drawings[0].image_path if self.line_drawings else None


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
