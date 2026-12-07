"""
Tests for POST /auth/register, POST /auth/login, GET /auth/me.

Status codes asserted here (201 register, 409 duplicate, 200 login,
401 wrong password / no token) are taken from what services/auth.py and
security.py were shown to do:
- create_user + duplicate email -> HTTPException 409 (seen directly in
  the ruff CI logs: status.HTTP_409_CONFLICT for an existing email)
- authenticate_user with wrong password -> HTTPException 401
- routes/auth.py's register endpoint decorator:
  status_code=status.HTTP_201_CREATED
"""


def test_register_student_success(client):
    response = client.post(
        "/api/v1/auth/register",
        json={
            "email": "newstudent@muj.manipal.edu",
            "password": "SecurePass123!",
            "full_name": "New Student",
        },
    )
    assert response.status_code == 201
    body = response.json()
    assert "access_token" in body
    assert "refresh_token" in body
    assert body["role"] == "student"
    assert body["full_name"] == "New Student"


def test_register_duplicate_email_fails(client):
    payload = {"email": "twice@muj.manipal.edu", "password": "AnotherPass123!", "full_name": "First"}
    assert client.post("/api/v1/auth/register", json=payload).status_code == 201
    response = client.post("/api/v1/auth/register", json={**payload, "full_name": "Duplicate Attempt"})
    assert response.status_code == 409


def test_login_valid_credentials(client, student_user, test_password):
    response = client.post(
        "/api/v1/auth/login",
        json={"email": student_user.email, "password": test_password},
    )
    assert response.status_code == 200
    body = response.json()
    assert "access_token" in body
    assert "refresh_token" in body
    assert body["role"] == "student"
    assert body["user_id"] == str(student_user.id)


def test_login_wrong_password(client, student_user):
    response = client.post(
        "/api/v1/auth/login",
        json={"email": student_user.email, "password": "DefinitelyWrongPassword!"},
    )
    assert response.status_code == 401


def test_me_endpoint_with_valid_token(client, student_user, student_headers):
    response = client.get("/api/v1/auth/me", headers=student_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["email"] == student_user.email
    assert body["role"] == "student"


def test_me_endpoint_without_token(client):
    response = client.get("/api/v1/auth/me")
    assert response.status_code == 401


# --- Registration number uniqueness ------------------------------------------
# A taken registration number used to crash signup with a 500 and leave a
# user row behind with no profile. It must now be a clean 409 with nothing saved.


def _signup(client, email, reg_no, name="Reg Test"):
    return client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": "SecurePass123!", "full_name": name, "registration_number": reg_no},
    )


def test_register_duplicate_registration_number_is_409(client, db):
    from app.models.user import User

    assert _signup(client, "first.reg@muj.manipal.edu", "23FE10CSE00001").status_code == 201
    response = _signup(client, "second.reg@muj.manipal.edu", "23FE10CSE00001")
    assert response.status_code == 409
    assert response.json()["detail"] == "This registration number is already linked to another account."
    # No half-created account: the second email must not exist at all.
    assert db.query(User).filter(User.email == "second.reg@muj.manipal.edu").first() is None


def test_register_registration_number_ignores_case_and_spaces(client):
    assert _signup(client, "case.one@muj.manipal.edu", "23FE10CSE00002").status_code == 201
    assert _signup(client, "case.two@muj.manipal.edu", "  23fe10cse00002 ").status_code == 409


def test_register_saves_normalised_registration_number(client, db):
    from app.models.profile import Profile

    assert _signup(client, "norm@muj.manipal.edu", " 23fe10cse00003 ").status_code == 201
    numbers = [p.registration_number for p in db.query(Profile).filter(Profile.full_name == "Reg Test").all()]
    assert "23FE10CSE00003" in numbers


def test_register_blank_registration_numbers_do_not_clash(client):
    # Blank means "not given" and is stored as NULL, which never conflicts.
    assert _signup(client, "blank.one@muj.manipal.edu", "").status_code == 201
    assert _signup(client, "blank.two@muj.manipal.edu", "   ").status_code == 201
    assert _signup(client, "blank.three@muj.manipal.edu", None).status_code == 201


def test_register_reg_no_race_returns_409_and_saves_nothing(client, db, monkeypatch):
    """Two signups with the same number at the same instant: both pass the
    pre-check, and the database constraint catches the second one."""
    from app.models.user import User
    from app.services import auth as auth_service

    assert _signup(client, "race.one@muj.manipal.edu", "23FE10CSE00004").status_code == 201
    # Make the pre-check miss, as if the first signup hadn't committed yet.
    from app.models.profile import Profile

    real_query = db.query

    def query_without_precheck(*models):
        if len(models) == 1 and models[0] is Profile.id:
            return real_query(*models).filter(False)
        return real_query(*models)

    monkeypatch.setattr(db, "query", query_without_precheck)
    response = _signup(client, "race.two@muj.manipal.edu", "23FE10CSE00004")
    monkeypatch.undo()
    assert response.status_code == 409
    assert response.json()["detail"] == auth_service.REG_NO_TAKEN
    assert db.query(User).filter(User.email == "race.two@muj.manipal.edu").first() is None
