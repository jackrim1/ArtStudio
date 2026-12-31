from typing import Annotated

from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.config import Settings, get_settings
from backend.db import get_db
from backend.models import User
from backend.observability import ctx_user_id
from backend.schemas import AuthStatusOut, UserOut

router = APIRouter(tags=["auth"])

oauth = OAuth()


def configure_oauth(settings: Settings) -> None:
    """Register Google OpenID Connect provider when credentials are present."""
    if not settings.google_oauth_configured:
        return
    if "google" not in oauth._clients:  # type: ignore[attr-defined]
        oauth.register(
            name="google",
            client_id=settings.google_client_id,
            client_secret=settings.google_client_secret,
            authorize_url="https://accounts.google.com/o/oauth2/v2/auth",
            access_token_url="https://oauth2.googleapis.com/token",
            userinfo_endpoint="https://openidconnect.googleapis.com/v1/userinfo",
            jwks_uri="https://www.googleapis.com/oauth2/v3/certs",
            client_kwargs={
                "scope": "openid email profile",
                "issuer": "https://accounts.google.com",
            },
        )


def get_optional_user(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> User | None:
    """Return the signed-in User from the signed session cookie, or None."""
    user_id = request.session.get("user_id")
    if not user_id:
        return None
    user = db.get(User, int(user_id))
    if user is not None:
        ctx_user_id.set(user.id)
    return user


def get_current_user(
    user: Annotated[User | None, Depends(get_optional_user)],
) -> User:
    """Require an authenticated user (like Rails `before_action :authenticate_user!`)."""
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sign in with Google to save or manage your works.",
        )
    return user


@router.get("/api/me", response_model=AuthStatusOut)
def get_me(
    user: Annotated[User | None, Depends(get_optional_user)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AuthStatusOut:
    return AuthStatusOut(
        user=UserOut.model_validate(user) if user else None,
        google_oauth_configured=settings.google_oauth_configured,
    )


@router.get("/auth/google")
async def login_with_google(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
):
    if not settings.google_oauth_configured:
        return RedirectResponse(url="/?auth_error=not_configured", status_code=302)
    configure_oauth(settings)
    redirect_uri = f"{settings.app_base_url.rstrip('/')}/auth/google/callback"
    return await oauth.google.authorize_redirect(request, redirect_uri)


@router.get("/auth/google/callback")
async def google_callback(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
):
    if not settings.google_oauth_configured:
        return RedirectResponse(url="/?auth_error=not_configured", status_code=302)

    configure_oauth(settings)
    try:
        token = await oauth.google.authorize_access_token(request)
    except OAuthError:
        return RedirectResponse(url="/?auth_error=oauth_failed", status_code=302)

    userinfo = token.get("userinfo")
    if not userinfo:
        userinfo = await oauth.google.userinfo(token=token)

    google_sub = userinfo.get("sub")
    email = userinfo.get("email")
    if not google_sub or not email:
        return RedirectResponse(url="/?auth_error=missing_profile", status_code=302)

    user = db.scalar(select(User).where(User.google_sub == google_sub))
    if user is None:
        user = User(
            google_sub=google_sub,
            email=email,
            name=userinfo.get("name") or email.split("@")[0],
            avatar_url=userinfo.get("picture"),
        )
        db.add(user)
    else:
        user.email = email
        user.name = userinfo.get("name") or user.name
        user.avatar_url = userinfo.get("picture") or user.avatar_url

    db.commit()
    db.refresh(user)

    request.session["user_id"] = user.id
    return RedirectResponse(url="/", status_code=302)


@router.post("/auth/logout")
def logout(request: Request) -> dict[str, bool]:
    request.session.clear()
    return {"ok": True}
