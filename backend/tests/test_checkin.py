"""Tests for QR check-in (app/api/v1/routes/checkin.py, app/services/checkin.py)."""

from datetime import UTC, datetime, timedelta

import pytest

from app.core.security import create_access_token, hash_password
from app.models.club import Club, ClubCategory
from app.models.event import ApprovalStatus, Attendance, Event, EventCategory, EventRegistration, EventStatus
from app.models.user import User, UserRole
from app.services import checkin

SLUG = "pytest-checkin-event"
CHECK_IN = f"/api/v1/club-admin/events/{SLUG}/check-in"
CHECK_INS = f"/api/v1/club-admin/events/{SLUG}/check-ins"
TICKET = f"/api/v1/events/{SLUG}/ticket"


@pytest.fixture()
def event(db, club_admin_user):
    e = Event(created_by=club_admin_user.id, slug=SLUG, title="Pytest Check-in Night", category=EventCategory.Tech,
              approval_status=ApprovalStatus.approved, status=EventStatus.upcoming, max_capacity=100,
              event_date=datetime.now(UTC) + timedelta(days=1), venue="AB1 Lab 3")
    db.add(e)
    db.commit()
    db.refresh(e)
    return e


def _user(db, email, role=UserRole.student):
    user = User(email=email, password_hash=hash_password("TestPass123!"), role=role, is_verified=True, is_active=True)
    db.add(user)
    db.commit()
    db.refresh(user)
    return user, {"Authorization": f"Bearer {create_access_token(subject=user.id)}"}


def _register(db, event, user, name="Riya Verma"):
    reg = EventRegistration(event_id=event.id, user_id=user.id, full_name=name, email=user.email)
    db.add(reg)
    db.commit()
    db.refresh(reg)
    return reg


# ── Codes ──────────────────────────────────────────────────────────────────

def test_code_format_is_stable_and_unambiguous():
    code = checkin.code_for("6f1c1a2e-0000-4000-8000-000000000001")
    assert code == checkin.code_for("6f1c1a2e-0000-4000-8000-000000000001")  # deterministic
    assert len(code) == 9 and code[4] == "-"
    assert not set(code.replace("-", "")) & set("01OIL")
    assert code != checkin.code_for("6f1c1a2e-0000-4000-8000-000000000002")


@pytest.mark.parametrize(("typed", "expected"), [
    ("k7q2m9xd", "K7Q2-M9XD"),
    (" K7Q2 - M9XD ", "K7Q2-M9XD"),
    ("K7Q2-M9X", ""),        # too short
    ("K7Q2-M9X0", ""),       # 0 is never used
    ("https://evil.example", ""),
])
def test_normalize(typed, expected):
    assert checkin.normalize(typed) == expected


# ── Student ticket ─────────────────────────────────────────────────────────

def test_student_gets_their_ticket(client, db, event, student_user, student_headers):
    reg = _register(db, event, student_user)
    response = client.get(TICKET, headers=student_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["code"] == checkin.code_for(reg.id)
    assert body["event_title"] == "Pytest Check-in Night"
    assert body["checked_in_at"] is None


def test_ticket_requires_registration_and_login(client, event, student_headers):
    assert client.get(TICKET).status_code == 401
    response = client.get(TICKET, headers=student_headers)
    assert response.status_code == 404
    assert response.json()["detail"] == "No ticket for this event."


def test_no_ticket_for_unapproved_event(client, db, event, student_user, student_headers):
    _register(db, event, student_user)
    event.approval_status = ApprovalStatus.rejected
    db.commit()
    response = client.get(TICKET, headers=student_headers)
    assert response.status_code == 404
    assert response.json()["detail"] == "No ticket for this event."  # same as a missing event


# ── Checking in ────────────────────────────────────────────────────────────

def test_organiser_checks_student_in_once(client, db, event, student_user, student_headers, club_admin_headers):
    reg = _register(db, event, student_user)
    code = checkin.code_for(reg.id)

    first = client.post(CHECK_IN, headers=club_admin_headers, json={"code": code.lower().replace("-", " ")})
    assert first.status_code == 200
    assert first.json()["status"] == "checked_in"
    assert first.json()["full_name"] == "Riya Verma"
    assert (first.json()["total_checked_in"], first.json()["total_registered"]) == (1, 1)

    row = db.query(Attendance).filter(Attendance.event_id == event.id).one()
    assert row.user_id == student_user.id
    assert row.marked_by is not None  # who scanned is recorded

    again = client.post(CHECK_IN, headers=club_admin_headers, json={"code": code})
    assert again.json()["status"] == "already_checked_in"
    assert db.query(Attendance).filter(Attendance.event_id == event.id).count() == 1

    # The student's ticket now shows the check-in time.
    assert client.get(TICKET, headers=student_headers).json()["checked_in_at"] is not None


def test_unknown_and_malformed_codes(client, db, event, student_user, club_admin_headers):
    _register(db, event, student_user)
    assert client.post(CHECK_IN, headers=club_admin_headers, json={"code": "AAAA-BBBB"}).status_code == 404
    assert client.post(CHECK_IN, headers=club_admin_headers, json={"code": "hello"}).status_code == 422


def test_code_from_another_event_is_rejected(client, db, event, club_admin_user, student_user, club_admin_headers):
    other = Event(created_by=club_admin_user.id, slug="pytest-other-checkin", title="Other", category=EventCategory.Tech,
                  approval_status=ApprovalStatus.approved, status=EventStatus.upcoming, max_capacity=10)
    db.add(other)
    db.commit()
    reg_other = _register(db, other, student_user)
    response = client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg_other.id)})
    assert response.status_code == 404


def test_only_organisers_can_check_in(client, db, event, student_user, student_headers):
    reg = _register(db, event, student_user)
    code = checkin.code_for(reg.id)
    _other_admin, other_headers = _user(db, "otheradmin@test.campusconnect-test.dev", UserRole.club_admin)

    assert client.post(CHECK_IN, json={"code": code}).status_code == 401
    assert client.post(CHECK_IN, headers=student_headers, json={"code": code}).status_code == 403
    assert client.post(CHECK_IN, headers=other_headers, json={"code": code}).status_code == 403
    assert client.get(CHECK_INS, headers=other_headers).status_code == 403


def test_club_admin_of_the_club_and_university_admin_can_check_in(client, db, event, student_user, admin_headers):
    reg = _register(db, event, student_user)
    club_lead, lead_headers = _user(db, "lead@test.campusconnect-test.dev", UserRole.club_admin)
    club = Club(slug="pytest-checkin-club", name="Checkin Club", faculty="FoSTA", department="CSE",
                category=ClubCategory.Technical, admin_user_id=club_lead.id)
    db.add(club)
    db.commit()
    event.club_id = club.id
    db.commit()

    assert client.post(CHECK_IN, headers=lead_headers, json={"code": checkin.code_for(reg.id)}).status_code == 200
    assert client.get(CHECK_INS, headers=admin_headers).status_code == 200


def test_check_in_closed_for_unapproved_event(client, db, event, student_user, club_admin_headers):
    reg = _register(db, event, student_user)
    event.approval_status = ApprovalStatus.pending
    db.commit()
    response = client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg.id)})
    assert response.status_code == 400


def test_check_in_list_shows_attendees_newest_first(client, db, event, student_user, club_admin_headers):
    second, _ = _user(db, "second@test.campusconnect-test.dev")
    reg1 = _register(db, event, student_user, "Riya Verma")
    reg2 = _register(db, event, second, "Arjun Mehta")
    client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg1.id)})
    client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg2.id)})

    body = client.get(CHECK_INS, headers=club_admin_headers).json()
    assert (body["total_registered"], body["total_checked_in"]) == (2, 2)
    assert [a["full_name"] for a in body["attendees"]] == ["Arjun Mehta", "Riya Verma"]


def test_attendance_page_counts_check_ins(client, db, event, student_user, club_admin_headers):
    reg = _register(db, event, student_user)
    client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg.id)})
    rows = client.get("/api/v1/club-admin/attendance", headers=club_admin_headers).json()
    row = next(r for r in rows if r["event_slug"] == SLUG)
    assert (row["total_registered"], row["total_attended"], row["attendance_rate"]) == (1, 1, 100.0)


def test_organiser_of_one_event_cannot_use_another_events_check_in(client, db, event, student_user):
    reg = _register(db, event, student_user)
    other_admin, other_headers = _user(db, "organiser-b@test.campusconnect-test.dev", UserRole.club_admin)
    other = Event(created_by=other_admin.id, slug="pytest-event-b", title="B", category=EventCategory.Tech,
                  approval_status=ApprovalStatus.approved, status=EventStatus.upcoming, max_capacity=10)
    db.add(other)
    db.commit()
    # Organiser B can't check anyone into event A...
    assert client.post(CHECK_IN, headers=other_headers, json={"code": checkin.code_for(reg.id)}).status_code == 403
    # ...and event A's code means nothing at event B.
    response = client.post("/api/v1/club-admin/events/pytest-event-b/check-in", headers=other_headers,
                           json={"code": checkin.code_for(reg.id)})
    assert response.status_code == 404


def test_check_in_closed_for_cancelled_event(client, db, event, student_user, club_admin_headers):
    reg = _register(db, event, student_user)
    event.status = EventStatus.cancelled
    db.commit()
    assert client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg.id)}).status_code == 400


def test_demoted_creator_cannot_check_in(client, db, event, club_admin_user, club_admin_headers, student_user):
    reg = _register(db, event, student_user)
    club_admin_user.role = UserRole.student
    db.commit()
    assert client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg.id)}).status_code == 403


def test_simultaneous_scans_create_one_attendance_row(client, db, event, student_user, club_admin_headers, monkeypatch):
    """If another request inserts the row between our check and our insert, the
    unique constraint stops a duplicate and we answer 'already checked in'."""
    reg = _register(db, event, student_user)
    real_query = db.query
    calls = {"n": 0}

    def query(*models):
        q = real_query(*models)
        if len(models) == 1 and models[0] is Attendance:
            calls["n"] += 1
            if calls["n"] == 1:
                # The other scan wins the race right before our insert.
                db.add(Attendance(event_id=event.id, user_id=student_user.id))
                db.commit()

                class Nothing:
                    def filter(self, *a, **k):
                        return self

                    def first(self):
                        return None
                return Nothing()
        return q

    monkeypatch.setattr(db, "query", query)
    response = client.post(CHECK_IN, headers=club_admin_headers, json={"code": checkin.code_for(reg.id)})
    monkeypatch.setattr(db, "query", real_query)
    assert response.status_code == 200
    assert response.json()["status"] == "already_checked_in"
    assert db.query(Attendance).filter(Attendance.event_id == event.id).count() == 1


def test_club_admin_of_club_can_list_check_ins(client, db, event):
    lead, lead_headers = _user(db, "lead2@test.campusconnect-test.dev", UserRole.club_admin)
    club = Club(slug="pytest-checkin-club-2", name="Checkin Club 2", faculty="FoSTA", department="CSE",
                category=ClubCategory.Technical, admin_user_id=lead.id)
    db.add(club)
    db.commit()
    event.club_id = club.id
    db.commit()
    body = client.get(CHECK_INS, headers=lead_headers).json()
    assert (body["total_registered"], body["total_checked_in"], body["attendees"]) == (0, 0, [])


def test_attendance_list_reports_approval_status(client, event, club_admin_headers):
    rows = client.get("/api/v1/club-admin/attendance", headers=club_admin_headers).json()
    assert next(r for r in rows if r["event_slug"] == SLUG)["approval_status"] == "approved"
