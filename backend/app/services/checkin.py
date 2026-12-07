"""
Event check-in codes.

Every registration has a short check-in code, for example "K7Q2-M9XD". The
student's QR code contains exactly this code. It is not stored anywhere: it is
an HMAC of the registration ID with a server-side secret, so

- it can't be guessed or made up for someone else's registration, and
- the server can recompute it at any time (no database column needed).

The alphabet leaves out look-alike characters (0/O, 1/I/L) so codes are easy
to type when a camera can't read the QR.
"""

import hashlib
import hmac
import re

from sqlalchemy.orm import Session

from app.core.config import settings

ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"  # 31 characters, no 0/O/1/I/L
CODE_LENGTH = 8


def _key() -> bytes:
    # A purpose-specific key derived from the app secret.
    return hmac.new(settings.JWT_SECRET_KEY.encode(), b"campusconnect-checkin-v1", hashlib.sha256).digest()


def code_for(registration_id) -> str:
    """The check-in code for one registration, formatted as XXXX-XXXX."""
    digest = hmac.new(_key(), str(registration_id).encode(), hashlib.sha256).digest()
    number = int.from_bytes(digest, "big")
    chars = []
    for _ in range(CODE_LENGTH):
        number, index = divmod(number, len(ALPHABET))
        chars.append(ALPHABET[index])
    raw = "".join(chars)
    return f"{raw[:4]}-{raw[4:]}"


def normalize(code: str) -> str:
    """What a person typed or a scanner read -> XXXX-XXXX, or "" if it can't be a code."""
    cleaned = re.sub(r"[^A-Za-z0-9]", "", code or "").upper()
    if len(cleaned) != CODE_LENGTH or any(c not in ALPHABET for c in cleaned):
        return ""
    return f"{cleaned[:4]}-{cleaned[4:]}"


def can_manage_event(event, user, db: Session) -> bool:
    """University admins, the event's creator (while still a club admin), and the
    admin of the event's club."""
    if user is None:
        return False
    if user.role.value == "university_admin":
        return True
    if user.role.value != "club_admin":
        return False
    if str(event.created_by) == str(user.id):
        return True
    if event.club_id is not None:
        from app.models.club import Club

        club = db.query(Club).filter(Club.id == event.club_id).first()
        return club is not None and club.admin_user_id == user.id
    return False
