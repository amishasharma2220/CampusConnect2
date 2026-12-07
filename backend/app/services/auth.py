import hashlib
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.models.profile import Profile
from app.models.user import Session as UserSession
from app.models.user import User, UserRole
from app.schemas.user import LoginRequest, RegisterRequest


def get_user_by_email(db: Session, email: str) -> User | None:
    return db.query(User).filter(User.email == email.lower()).first()


def get_user_by_id(db: Session, user_id: str) -> User | None:
    return db.query(User).filter(User.id == user_id).first()


EMAIL_TAKEN = "An account with this email already exists."
REG_NO_TAKEN = "This registration number is already linked to another account."


def normalize_registration_number(value: str | None) -> str | None:
    """Trim spaces and uppercase, so " 23fe10cii00207 " and "23FE10CII00207"
    count as the same number. Blank input means no number."""
    value = (value or "").strip().upper()
    return value or None


def _signup_domain_allowed(email: str) -> bool:
    allowed = {d.strip().lower() for d in settings.ALLOWED_SIGNUP_DOMAINS.split(",") if d.strip()}
    return not allowed or email.rsplit("@", 1)[-1].lower() in allowed


def create_user(db: Session, data: RegisterRequest) -> User:
    if not _signup_domain_allowed(data.email):
        domains = ", ".join(f"@{d.strip()}" for d in settings.ALLOWED_SIGNUP_DOMAINS.split(",") if d.strip())
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Please sign up with your university email ({domains}).")
    if get_user_by_email(db, data.email):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=EMAIL_TAKEN)

    reg_no = normalize_registration_number(data.registration_number)
    # Compare trimmed and uppercased, so older rows saved before this
    # normalisation (e.g. in lowercase) still count as taken.
    if reg_no and db.query(Profile.id).filter(func.upper(func.trim(Profile.registration_number)) == reg_no).first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=REG_NO_TAKEN)

    user = User(
        email=data.email.lower(),
        password_hash=hash_password(data.password),
        role=UserRole.student,  # never taken from the request
        is_verified=False,
        is_active=True,
    )
    # User and profile are saved in one transaction: if either insert fails,
    # neither is kept, so a failed signup never leaves a user without a profile.
    try:
        db.add(user)
        db.flush()  # assigns user.id without committing
        db.add(
            Profile(
                user_id=user.id,
                full_name=data.full_name,
                registration_number=reg_no,
                branch=data.branch,
                year_of_study=data.year_of_study,
            )
        )
        db.commit()
    except IntegrityError as exc:
        # The checks above can lose a race with a signup that lands at the
        # same moment; the database's unique constraints are the final word.
        db.rollback()
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", "") or ""
        if "registration_number" in constraint:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=REG_NO_TAKEN) from None
        if "email" in constraint:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=EMAIL_TAKEN) from None
        raise
    db.refresh(user)
    return user


def authenticate_user(db: Session, data: LoginRequest) -> User:
    user = get_user_by_email(db, data.email)
    if not user or not verify_password(data.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled.")
    user.last_login_at = datetime.now(UTC)
    db.commit()
    return user


def create_tokens(db: Session, user: User) -> dict:
    access_token = create_access_token(subject=str(user.id))
    refresh_token = create_refresh_token(subject=str(user.id))
    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()

    db.query(UserSession).filter(UserSession.user_id == user.id).delete()
    session = UserSession(
        user_id=user.id,
        refresh_token_hash=token_hash,
        expires_at=datetime.now(UTC) + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
    )
    db.add(session)
    db.commit()

    profile = db.query(Profile).filter(Profile.user_id == user.id).first()
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "role": user.role.value,
        "user_id": str(user.id),
        "full_name": profile.full_name if profile else "",
    }


def refresh_access_token(db: Session, refresh_token: str) -> dict:
    payload = decode_token(refresh_token)
    if not payload or payload.get("type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired refresh token.")

    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
    session = db.query(UserSession).filter(UserSession.refresh_token_hash == token_hash).first()
    if not session:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session not found. Please log in again.")

    expires = session.expires_at
    if expires.tzinfo is None:  # defensive: treat naive values as UTC
        expires = expires.replace(tzinfo=UTC)
    if expires < datetime.now(UTC):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired. Please log in again.")

    user = get_user_by_id(db, payload["sub"])
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found.")

    db.delete(session)
    db.commit()
    return create_tokens(db, user)


def logout_user(db: Session, refresh_token: str):
    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
    session = db.query(UserSession).filter(UserSession.refresh_token_hash == token_hash).first()
    if session:
        db.delete(session)
        db.commit()
