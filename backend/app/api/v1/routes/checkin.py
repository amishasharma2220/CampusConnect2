"""
QR check-in at events.

- GET  /events/{slug}/ticket                 the logged-in student's check-in code
- POST /club-admin/events/{slug}/check-in    scan or type a code -> attendance marked
- GET  /club-admin/events/{slug}/check-ins   who has checked in so far

Codes come from app.services.checkin (HMAC of the registration ID). Checking in
is only for approved events and only for people who can manage the event.
"""

import hmac
import logging
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.rate_limit import limiter
from app.db.session import get_db
from app.models.event import ApprovalStatus, Attendance, Event, EventRegistration, EventStatus
from app.models.user import User
from app.services import checkin

router = APIRouter(tags=["Check-in"])
logger = logging.getLogger(__name__)


class CheckInRequest(BaseModel):
    code: str = Field(min_length=1, max_length=64)


def _event_or_404(db: Session, slug: str) -> Event:
    event = db.query(Event).filter(Event.slug == slug).first()
    if not event:
        raise HTTPException(status_code=404, detail="Event not found.")
    return event


def _managed_event(db: Session, slug: str, user: User) -> Event:
    event = _event_or_404(db, slug)
    if not checkin.can_manage_event(event, user, db):
        raise HTTPException(status_code=403, detail="Only this event's organisers can check people in.")
    if event.approval_status != ApprovalStatus.approved:
        raise HTTPException(status_code=400, detail="Check-in opens once the event is approved.")
    if event.status == EventStatus.cancelled:
        raise HTTPException(status_code=400, detail="This event was cancelled.")
    return event


def _attendance_with_registration(db: Session, event: Event):
    """Attendance rows joined to their registration (the same rows the list shows)."""
    return (
        db.query(Attendance, EventRegistration)
        .join(EventRegistration, (EventRegistration.event_id == Attendance.event_id)
              & (EventRegistration.user_id == Attendance.user_id))
        .filter(Attendance.event_id == event.id)
    )


def _counts(db: Session, event: Event) -> dict:
    registered = db.query(func.count(EventRegistration.id)).filter(EventRegistration.event_id == event.id).scalar()
    checked_in = _attendance_with_registration(db, event).count()
    return {"total_registered": registered, "total_checked_in": checked_in}


# ── Student: my ticket ─────────────────────────────────────────────────────
@router.get("/events/{slug}/ticket")
def my_ticket(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    event = db.query(Event).filter(Event.slug == slug).first()
    # Same answer for "no such event", "not approved" and "not registered", so
    # this endpoint doesn't reveal which unapproved events exist.
    if not event or event.approval_status != ApprovalStatus.approved:
        raise HTTPException(status_code=404, detail="No ticket for this event.")
    registration = (
        db.query(EventRegistration)
        .filter(EventRegistration.event_id == event.id, EventRegistration.user_id == user.id)
        .first()
    )
    if not registration:
        raise HTTPException(status_code=404, detail="No ticket for this event.")
    attended = (
        db.query(Attendance)
        .filter(Attendance.event_id == event.id, Attendance.user_id == user.id)
        .first()
    )
    return {
        "code": checkin.code_for(registration.id),
        "event_title": event.title,
        "event_slug": event.slug,
        "display_date": event.display_date,
        "time": event.time,
        "venue": event.venue,
        "full_name": registration.full_name,
        "checked_in_at": attended.marked_at if attended else None,
    }


# ── Organisers: check someone in ───────────────────────────────────────────
@router.post("/club-admin/events/{slug}/check-in")
def check_in(slug: str, data: CheckInRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    limiter.hit(f"checkin:{user.id}", limit=120, window_seconds=60)
    event = _managed_event(db, slug, user)
    code = checkin.normalize(data.code)
    if not code:
        raise HTTPException(status_code=422, detail="That doesn't look like a CampusConnect check-in code.")

    # Find the registration for this event whose code matches. Codes aren't
    # stored, so compare against each registration (events have at most a few
    # hundred), using a constant-time comparison.
    registrations = db.query(EventRegistration).filter(EventRegistration.event_id == event.id).all()
    match = next((r for r in registrations if hmac.compare_digest(checkin.code_for(r.id), code)), None)
    if match is None:
        raise HTTPException(status_code=404, detail="No registration for this event has that code.")

    existing = (
        db.query(Attendance)
        .filter(Attendance.event_id == event.id, Attendance.user_id == match.user_id)
        .first()
    )
    status = "already_checked_in"
    if existing is None:
        attendance = Attendance(event_id=event.id, user_id=match.user_id, marked_by=user.id,
                                marked_at=datetime.now(UTC))
        db.add(attendance)
        try:
            db.commit()
            status = "checked_in"
            existing = attendance
        except IntegrityError:
            # Scanned twice at the same moment: the other request won.
            db.rollback()
            existing = (
                db.query(Attendance)
                .filter(Attendance.event_id == event.id, Attendance.user_id == match.user_id)
                .first()
            )
    logger.info("Check-in", extra={"event": event.slug, "result": status})
    return {
        "status": status,
        "full_name": match.full_name,
        "checked_in_at": existing.marked_at if existing else None,
        **_counts(db, event),
    }


@router.get("/club-admin/events/{slug}/check-ins")
def list_check_ins(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    event = _managed_event(db, slug, user)
    rows = _attendance_with_registration(db, event).order_by(Attendance.marked_at.desc(), Attendance.id.desc()).all()
    return {
        "event_title": event.title,
        "event_slug": event.slug,
        "display_date": event.display_date,
        "venue": event.venue,
        **_counts(db, event),
        "attendees": [{"full_name": reg.full_name, "checked_in_at": att.marked_at} for att, reg in rows],
    }
