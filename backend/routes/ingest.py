"""Universal quick-ingest routes for Apple Shortcuts Share Sheet & 1-tap clipboard paste."""

from __future__ import annotations

import base64
import hashlib
import io
import ipaddress
import re
import secrets
import socket
import uuid
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import unquote, urljoin, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse, PlainTextResponse
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.datastructures import UploadFile as StarletteUploadFile

from backend.auth import get_current_user, get_optional_user
from backend.config import Settings, get_settings
from backend.db import get_db
from backend.models import Artwork, User, utcnow
from backend.observability import ctx_user_id, get_logger
from backend.routes.layer_plans import _start_analyze_job
from backend.routes.uploads import MAX_IMAGE_BYTES, _detect_image_ext
from backend.schemas import LayerPlanAnalyzeRequest

router = APIRouter(prefix="/api/ingest", tags=["quick ingest"])
_log = get_logger("ingest")

MAX_INGEST_BYTES = 16 * 1024 * 1024
MAX_NORMALIZED_DIM = 2560
_GENERIC_NAMES = {"image", "file", "upload", "photo", "media", "img", "0", "1", "2", "3", "untitled"}
_UUID_TAIL_RE = re.compile(r"_?[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
_MJ_GRID_TAIL_RE = re.compile(r"_[0-3]$")
_MJ_FLAG_RE = re.compile(r"--[a-zA-Z]+\s*\S*")
_DATA_URL_RE = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,(.+)$", re.DOTALL)
_CD_FILENAME_RE = re.compile(r'filename\*?=(?:UTF-8\'\')?"?([^";]+)"?', re.IGNORECASE)


def generate_ingest_token() -> tuple[str, str, str]:
    raw = f"as_{secrets.token_urlsafe(24)}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    prefix = f"{raw[:7]}…{raw[-4:]}"
    return raw, digest, prefix


def _resolve_public_base_url(request: Request, settings: Settings) -> str:
    try:
        base = str(request.base_url).rstrip("/")
    except Exception:
        base = ""
    if base:
        if request.headers.get("x-forwarded-proto") == "https" and base.startswith("http://"):
            base = "https://" + base[len("http://") :]
        return base
    return settings.app_base_url.rstrip("/")


def _clean_ingest_title(explicit_title: str, filename: str) -> str:
    if explicit_title and explicit_title.strip():
        return explicit_title.strip()[:200]
    stem = Path(unquote(filename or "")).stem
    stem = _MJ_GRID_TAIL_RE.sub("", stem)
    stem = _UUID_TAIL_RE.sub("", stem)
    stem = _MJ_FLAG_RE.sub("", stem)
    cleaned = re.sub(r"[_-]+", " ", stem)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned or cleaned.lower() in _GENERIC_NAMES or cleaned.isdigit():
        return f"Midjourney Study · {utcnow().strftime('%d %b %H:%M')}"
    if cleaned == cleaned.lower():
        cleaned = cleaned[0].upper() + cleaned[1:]
    return cleaned[:120]


def _extract_filename_from_headers(request: Request) -> str:
    x_name = (request.headers.get("x-filename") or "").strip()
    if x_name:
        return x_name
    cd = request.headers.get("content-disposition") or ""
    m = _CD_FILENAME_RE.search(cd)
    if m:
        return unquote(m.group(1).strip())
    return ""


def _decode_base64_image(raw_str: str) -> bytes:
    s = raw_str.strip()
    m = _DATA_URL_RE.match(s)
    if m:
        s = m.group(1)
    try:
        return base64.b64decode(s, validate=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 image data.") from exc


def _validate_public_https_url(url: str) -> str:
    parsed = urlparse((url or "").strip())
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Only public HTTPS image URLs are allowed.")
    host = parsed.hostname
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail="Could not resolve remote image host.") from exc
    if not infos:
        raise HTTPException(status_code=400, detail="Could not resolve remote image host.")
    for info in infos:
        ip_str = info[4][0]
        try:
            addr = ipaddress.ip_address(ip_str)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid remote image address.") from exc
        if not addr.is_global:
            raise HTTPException(status_code=400, detail="Only public HTTPS image URLs are allowed.")
    return url.strip()


def _fetch_public_https_image(url: str) -> tuple[bytes, str]:
    current = _validate_public_https_url(url)
    with httpx.Client(timeout=15.0, follow_redirects=False) as client:
        for _ in range(4):
            try:
                resp = client.get(current, headers={"User-Agent": "ArtStudioIngest/1.0"})
            except httpx.HTTPError as exc:
                raise HTTPException(
                    status_code=422,
                    detail="Could not download remote image URL — press-and-hold the image itself and share it directly.",
                ) from exc
            if resp.status_code in (301, 302, 303, 307, 308):
                loc = resp.headers.get("location")
                if not loc:
                    raise HTTPException(status_code=400, detail="Invalid redirect from image host.")
                current = _validate_public_https_url(urljoin(current, loc))
                continue
            if resp.status_code in (401, 403):
                raise HTTPException(
                    status_code=422,
                    detail="Remote site blocked direct URL download — long-press the image itself and share the image to Art Studio.",
                )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=422,
                    detail=f"Remote image host returned HTTP {resp.status_code}.",
                )
            raw = resp.content
            if len(raw) > MAX_INGEST_BYTES:
                raise HTTPException(status_code=413, detail="Image exceeds the 16 MB quick-ingest size limit.")
            return raw, Path(urlparse(current).path).name
    raise HTTPException(status_code=400, detail="Too many redirects while fetching image URL.")


async def _extract_raw_image(request: Request) -> tuple[bytes, str]:
    ct = (request.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    header_filename = _extract_filename_from_headers(request)

    if ct == "multipart/form-data":
        form = await request.form()
        url_candidate = ""
        b64_candidate = ""
        for key, value in form.multi_items():
            if isinstance(value, StarletteUploadFile):
                data = await value.read()
                if data:
                    if len(data) > MAX_INGEST_BYTES:
                        raise HTTPException(status_code=413, detail="Image exceeds the 16 MB quick-ingest size limit.")
                    return data, value.filename or header_filename
            elif isinstance(value, str):
                k = key.lower()
                if k in ("url", "image_url") and value.strip():
                    url_candidate = value.strip()
                elif k in ("image_base64", "data_url") and value.strip():
                    b64_candidate = value.strip()
        if b64_candidate:
            return _decode_base64_image(b64_candidate), header_filename
        if url_candidate:
            return _fetch_public_https_image(url_candidate)
        raise HTTPException(status_code=400, detail="No image found in multipart upload.")

    if ct == "application/json":
        try:
            body = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid JSON payload.") from exc
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="JSON body must be an object.")
        if isinstance(body.get("image_base64"), str) and body["image_base64"].strip():
            return _decode_base64_image(body["image_base64"]), str(body.get("filename") or header_filename)
        if isinstance(body.get("data_url"), str) and body["data_url"].strip():
            return _decode_base64_image(body["data_url"]), str(body.get("filename") or header_filename)
        url_val = body.get("url") or body.get("image_url")
        if isinstance(url_val, str) and url_val.strip():
            return _fetch_public_https_image(url_val)
        raise HTTPException(status_code=400, detail="JSON payload must contain image_base64, data_url, or url.")

    if ct == "application/x-www-form-urlencoded":
        form = await request.form()
        url_val = str(form.get("url") or form.get("image_url") or "").strip()
        if url_val:
            return _fetch_public_https_image(url_val)
        b64_val = str(form.get("image_base64") or form.get("data_url") or "").strip()
        if b64_val:
            return _decode_base64_image(b64_val), header_filename
        raise HTTPException(status_code=400, detail="No image URL or data found in form body.")

    if ct == "text/plain":
        text = (await request.body()).decode("utf-8", errors="ignore").strip()
        if text.startswith("data:image/"):
            return _decode_base64_image(text), header_filename
        if text.startswith("http://") or text.startswith("https://"):
            return _fetch_public_https_image(text)
        raise HTTPException(status_code=400, detail="Expected an image file or public HTTPS image URL.")

    raw = await request.body()
    if not raw:
        raise HTTPException(
            status_code=400,
            detail="Empty upload body — set Request Body to File in the Shortcut.",
        )
    if len(raw) > MAX_INGEST_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 16 MB quick-ingest size limit.")
    # Guard against Shortcuts sending a raw URL string without text/plain header
    if len(raw) < 2048:
        preview = raw.decode("utf-8", errors="ignore").strip()
        if preview.startswith("https://") or preview.startswith("http://"):
            return _fetch_public_https_image(preview)
        if preview.startswith("data:image/"):
            return _decode_base64_image(preview), header_filename
    return raw, header_filename


def _normalize_and_store_upload(raw: bytes, user: User, settings: Settings) -> str:
    user_dir = settings.uploads_dir / str(user.id)
    user_dir.mkdir(parents=True, exist_ok=True)

    ext = _detect_image_ext(raw)
    if ext in ("jpg", "png", "webp") and len(raw) <= MAX_IMAGE_BYTES:
        try:
            with Image.open(io.BytesIO(raw)) as verify_im:
                verify_im.verify()
        except Exception as exc:
            raise HTTPException(
                status_code=400,
                detail="Could not decode a valid image. In Midjourney or Safari, press-and-hold the image itself and tap Share.",
            ) from exc
        filename = f"{uuid.uuid4().hex}.{ext}"
        (user_dir / filename).write_bytes(raw)
        return f"/api/media/uploads/{filename}"

    try:
        with Image.open(io.BytesIO(raw)) as im:
            rgb = ImageOps.exif_transpose(im).convert("RGB")
            if max(rgb.width, rgb.height) > MAX_NORMALIZED_DIM:
                rgb.thumbnail((MAX_NORMALIZED_DIM, MAX_NORMALIZED_DIM), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=93, optimize=True)
            out_bytes = buf.getvalue()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="Could not decode a valid image. In Midjourney or Safari, press-and-hold the image itself and tap Share.",
        ) from exc

    filename = f"{uuid.uuid4().hex}.jpg"
    (user_dir / filename).write_bytes(out_bytes)
    return f"/api/media/uploads/{filename}"


def _resolve_ingest_user(
    request: Request,
    db: Session,
    session_user: User | None,
    path_token: str | None = None,
) -> User:
    token = (path_token or "").strip()
    if not token:
        auth_hdr = (request.headers.get("authorization") or "").strip()
        if auth_hdr.lower().startswith("bearer "):
            token = auth_hdr[7:].strip()
    if not token:
        token = (request.headers.get("x-artstudio-token") or "").strip()
    if not token:
        token = (request.query_params.get("token") or "").strip()

    if token:
        digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
        user = db.scalar(select(User).where(User.ingest_token_hash == digest))
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or revoked Art Studio ingest key — generate a new URL in Art Studio.",
            )
        ctx_user_id.set(user.id)
        return user

    if session_user is not None:
        ctx_user_id.set(session_user.id)
        return session_user

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Sign in or use your personal Art Studio Shortcut URL.",
    )


async def _handle_ingest(
    request: Request,
    db: Session,
    settings: Settings,
    session_user: User | None,
    *,
    path_token: str | None,
    mode: str,
    tier: str,
    title: str,
    reply: str,
) -> Response:
    norm_reply = reply if reply in ("json", "text", "url") else "json"
    norm_mode = mode if mode in ("layers", "plan_only", "save_only") else "layers"
    norm_tier = "pro" if tier == "pro" else "standard"

    try:
        user = _resolve_ingest_user(request, db, session_user, path_token=path_token)
        raw, filename_hint = await _extract_raw_image(request)
        image_path = _normalize_and_store_upload(raw, user, settings)
    except HTTPException as exc:
        if norm_reply in ("text", "url"):
            return PlainTextResponse(f"Art Studio: {exc.detail}", status_code=exc.status_code)
        raise

    clean_title = _clean_ingest_title(title, filename_hint)
    artwork = Artwork(
        user_id=user.id,
        title=clean_title,
        image_path=image_path,
    )
    db.add(artwork)
    db.commit()
    db.refresh(artwork)

    base_url = _resolve_public_base_url(request, settings)
    studio_url = f"{base_url}/#/artwork/{artwork.id}/{'lines' if norm_mode == 'save_only' else 'layers'}"

    plan = None
    job = None
    warning: str | None = None
    if norm_mode in ("layers", "plan_only"):
        try:
            plan, job = _start_analyze_job(
                artwork,
                LayerPlanAnalyzeRequest(
                    quality_tier=norm_tier,
                    target_stages=7,
                    auto_render=(norm_mode == "layers"),
                ),
                user,
                db,
                settings,
            )
            status_code = status.HTTP_202_ACCEPTED
            msg = (
                f'Queued "{clean_title}" ✓ Building 7-stage layer guide in background.'
                if norm_mode == "layers"
                else f'Queued "{clean_title}" ✓ Planning 7 stages in background.'
            )
        except HTTPException as job_exc:
            status_code = status.HTTP_201_CREATED
            warning = str(job_exc.detail)
            msg = f'Saved "{clean_title}" to Artworks ({job_exc.detail})'
            _log.warning("ingest_job_skipped", extra={"artwork_id": artwork.id, "detail": warning})
    else:
        status_code = status.HTTP_201_CREATED
        msg = f'Saved "{clean_title}" to Art Studio ✓'

    if norm_reply == "url":
        return PlainTextResponse(studio_url, status_code=status_code)
    if norm_reply == "text":
        return PlainTextResponse(msg, status_code=status_code)
    return JSONResponse(
        content={
            "ok": True,
            "artwork_id": artwork.id,
            "title": artwork.title,
            "image_path": artwork.image_path,
            "plan_id": plan.id if plan else None,
            "job_id": f"layer-{plan.id}" if plan else None,
            "job_started": job is not None,
            "warning": warning,
            "studio_url": studio_url,
            "message": msg,
        },
        status_code=status_code,
    )


# --- Static routes MUST precede /{token} ---


@router.get("/token")
def get_ingest_token_status(
    request: Request,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    db_user = db.get(User, user.id) or user
    base_url = _resolve_public_base_url(request, settings)
    return {
        "configured": bool(db_user.ingest_token_hash),
        "token_prefix": db_user.ingest_token_prefix,
        "created_at": db_user.ingest_created_at.isoformat() if db_user.ingest_created_at else None,
        "base_url": base_url,
    }


@router.post("/token")
def rotate_ingest_token(
    request: Request,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    db_user = db.get(User, user.id)
    if db_user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    raw, digest, prefix = generate_ingest_token()
    db_user.ingest_token_hash = digest
    db_user.ingest_token_prefix = prefix
    db_user.ingest_created_at = utcnow()
    db.commit()
    db.refresh(db_user)

    base_url = _resolve_public_base_url(request, settings)
    return {
        "configured": True,
        "token": raw,
        "token_prefix": prefix,
        "created_at": db_user.ingest_created_at.isoformat() if db_user.ingest_created_at else None,
        "base_url": base_url,
        "shortcut_background_url": f"{base_url}/api/ingest/{raw}?mode=layers&tier=standard&reply=text",
        "shortcut_open_url": f"{base_url}/api/ingest/{raw}?mode=layers&tier=standard&reply=url",
    }


@router.delete("/token", status_code=status.HTTP_204_NO_CONTENT)
def revoke_ingest_token(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> Response:
    db_user = db.get(User, user.id)
    if db_user is not None:
        db_user.ingest_token_hash = None
        db_user.ingest_token_prefix = None
        db_user.ingest_created_at = None
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/artwork")
async def ingest_artwork_authenticated(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    session_user: Annotated[User | None, Depends(get_optional_user)],
    mode: str = Query(default="layers"),
    tier: str = Query(default="standard"),
    title: str = Query(default="", max_length=200),
    reply: str = Query(default="json"),
) -> Response:
    return await _handle_ingest(
        request,
        db,
        settings,
        session_user,
        path_token=None,
        mode=mode,
        tier=tier,
        title=title,
        reply=reply,
    )


@router.post("/{token}")
async def ingest_artwork_by_token(
    token: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    session_user: Annotated[User | None, Depends(get_optional_user)],
    mode: str = Query(default="layers"),
    tier: str = Query(default="standard"),
    title: str = Query(default="", max_length=200),
    reply: str = Query(default="json"),
) -> Response:
    return await _handle_ingest(
        request,
        db,
        settings,
        session_user,
        path_token=token,
        mode=mode,
        tier=tier,
        title=title,
        reply=reply,
    )
