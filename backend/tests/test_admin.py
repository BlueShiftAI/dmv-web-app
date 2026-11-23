"""
Tests for admin user management endpoints and registration role-lock.

Covers:
  - POST /api/auth/register always creates customer regardless of role payload
  - POST /api/admin/users  — admin creates staff; staff and customer cannot
  - GET  /api/admin/users  — admin can list; staff and customer cannot
  - PATCH /api/admin/users/{id} — admin activates/deactivates; others cannot
  - Deactivated user is rejected on subsequent protected requests
  - Admin cannot deactivate their own account
  - Admin cannot create another admin account via this endpoint
  - AuditEvent rows are written for create and toggle actions
"""
from __future__ import annotations

import pytest


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def _register(client, email: str, role: str = "customer") -> dict:
    """Register via public endpoint (always produces a customer token)."""
    r = client.post("/api/auth/register", json={
        "email": email,
        "full_name": "Test User",
        "password": "TestPass1!",
    })
    assert r.status_code == 201, r.text
    return r.json()


def _login(client, email: str, password: str = "TestPass1!") -> str:
    r = client.post(
        "/api/auth/login",
        data={"username": email, "password": password},
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _make_admin(db_session, email: str = "admin.test@example.com") -> str:
    """
    Insert an admin directly into the DB (simulates the bootstrap path).
    Returns a login token.
    """
    from app.models.models import User, UserRole
    from app.services.auth_service import hash_password

    existing = db_session.query(User).filter(User.email == email).first()
    if not existing:
        admin = User(
            email=email,
            full_name="Admin User",
            hashed_password=hash_password("AdminPass1!"),
            role=UserRole.admin,
            is_active=True,
        )
        db_session.add(admin)
        db_session.commit()
    return _login.__wrapped__(email, "AdminPass1!") if hasattr(_login, "__wrapped__") else None


# We cannot use _login directly with db fixtures, so use the HTTP client:
def _make_admin_token(client, db_session, suffix: str = "") -> str:
    email = f"admin{suffix}@test.example.com"
    from app.models.models import User, UserRole
    from app.services.auth_service import hash_password
    if not db_session.query(User).filter(User.email == email).first():
        db_session.add(User(
            email=email,
            full_name="Test Admin",
            hashed_password=hash_password("AdminPass1!"),
            role=UserRole.admin,
            is_active=True,
        ))
        db_session.commit()
    return _login(client, email, "AdminPass1!")


def _make_staff_token(client, db_session, suffix: str = "") -> str:
    email = f"staff{suffix}@test.example.com"
    from app.models.models import User, UserRole
    from app.services.auth_service import hash_password
    if not db_session.query(User).filter(User.email == email).first():
        db_session.add(User(
            email=email,
            full_name="Test Staff",
            hashed_password=hash_password("StaffPass1!"),
            role=UserRole.staff,
            is_active=True,
        ))
        db_session.commit()
    return _login(client, email, "StaffPass1!")


# ---------------------------------------------------------------------------
# Registration role-lock
# ---------------------------------------------------------------------------

class TestRegistrationRoleLock:
    def test_register_without_role_creates_customer(self, client):
        """Public registration with no role field always produces a customer."""
        r = client.post("/api/auth/register", json={
            "email": "norole@example.com",
            "full_name": "No Role",
            "password": "TestPass1!",
        })
        assert r.status_code == 201
        assert r.json()["role"] == "customer"

    def test_register_with_staff_role_still_creates_customer(self, client):
        """
        Even if a caller sends role=staff, the backend must ignore it
        and create a customer account.
        """
        r = client.post("/api/auth/register", json={
            "email": "tryrole_staff@example.com",
            "full_name": "Role Bypass Attempt",
            "password": "TestPass1!",
            "role": "staff",
        })
        # Pydantic will strip the unknown field (role removed from schema),
        # so the registration still succeeds as a customer.
        assert r.status_code == 201
        assert r.json()["role"] == "customer"

    def test_register_with_admin_role_still_creates_customer(self, client):
        """Same check for admin role attempt."""
        r = client.post("/api/auth/register", json={
            "email": "tryrole_admin@example.com",
            "full_name": "Admin Bypass Attempt",
            "password": "TestPass1!",
            "role": "admin",
        })
        assert r.status_code == 201
        assert r.json()["role"] == "customer"


# ---------------------------------------------------------------------------
# Admin: create staff
# ---------------------------------------------------------------------------

class TestAdminCreateStaff:
    def test_admin_can_create_staff(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "create1")
        r = client.post("/api/admin/users", json={
            "email": "new.staff.c1@example.com",
            "full_name": "New Staff",
            "password": "StaffNew1!",
            "role": "staff",
        }, headers=_headers(admin_token))
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["role"] == "staff"
        assert data["is_active"] is True
        assert data["email"] == "new.staff.c1@example.com"

    def test_staff_cannot_create_staff(self, client, db_session):
        staff_token = _make_staff_token(client, db_session, "create2")
        r = client.post("/api/admin/users", json={
            "email": "forbidden.staff@example.com",
            "full_name": "Forbidden",
            "password": "StaffPass1!",
            "role": "staff",
        }, headers=_headers(staff_token))
        assert r.status_code == 403

    def test_customer_cannot_create_staff(self, client):
        d = _register(client, "cust.create@example.com")
        r = client.post("/api/admin/users", json={
            "email": "forbidden2.staff@example.com",
            "full_name": "Forbidden2",
            "password": "StaffPass1!",
            "role": "staff",
        }, headers=_headers(d["access_token"]))
        assert r.status_code == 403

    def test_unauthenticated_cannot_create_staff(self, client):
        r = client.post("/api/admin/users", json={
            "email": "unauth.staff@example.com",
            "full_name": "Unauth",
            "password": "StaffPass1!",
        })
        assert r.status_code == 401

    def test_admin_cannot_create_admin_via_endpoint(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "create3")
        r = client.post("/api/admin/users", json={
            "email": "new.admin@example.com",
            "full_name": "New Admin",
            "password": "AdminNew1!",
            "role": "admin",
        }, headers=_headers(admin_token))
        assert r.status_code == 400

    def test_duplicate_email_rejected(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "create4")
        payload = {
            "email": "dup.staff@example.com",
            "full_name": "Dup Staff",
            "password": "StaffDup1!",
            "role": "staff",
        }
        r1 = client.post("/api/admin/users", json=payload, headers=_headers(admin_token))
        assert r1.status_code == 201
        r2 = client.post("/api/admin/users", json=payload, headers=_headers(admin_token))
        assert r2.status_code == 400

    def test_create_writes_audit_event(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "audit1")
        r = client.post("/api/admin/users", json={
            "email": "audit.staff@example.com",
            "full_name": "Audit Staff",
            "password": "AuditPass1!",
            "role": "staff",
        }, headers=_headers(admin_token))
        assert r.status_code == 201

        from app.models.models import AuditEvent
        events = (
            db_session.query(AuditEvent)
            .filter(AuditEvent.action == "admin.create_staff")
            .all()
        )
        assert len(events) >= 1
        assert any(e.payload.get("email") == "audit.staff@example.com" for e in events)


# ---------------------------------------------------------------------------
# Admin: list staff accounts
# ---------------------------------------------------------------------------

class TestAdminListUsers:
    def test_admin_can_list(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "list1")
        r = client.get("/api/admin/users", headers=_headers(admin_token))
        assert r.status_code == 200
        assert isinstance(r.json(), list)

    def test_staff_cannot_list(self, client, db_session):
        staff_token = _make_staff_token(client, db_session, "list2")
        r = client.get("/api/admin/users", headers=_headers(staff_token))
        assert r.status_code == 403

    def test_customer_cannot_list(self, client):
        d = _register(client, "cust.list@example.com")
        r = client.get("/api/admin/users", headers=_headers(d["access_token"]))
        assert r.status_code == 403

    def test_list_excludes_customers(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "list3")
        # Register a customer
        _register(client, "cust.excluded@example.com")
        r = client.get("/api/admin/users", headers=_headers(admin_token))
        assert r.status_code == 200
        for u in r.json():
            assert u["role"] in ("staff", "admin")


# ---------------------------------------------------------------------------
# Admin: activate / deactivate
# ---------------------------------------------------------------------------

class TestAdminToggleActive:
    def _create_staff(self, client, db_session, suffix: str) -> tuple[str, str]:
        """Returns (admin_token, new_staff_user_id)."""
        admin_token = _make_admin_token(client, db_session, f"tog_a_{suffix}")
        r = client.post("/api/admin/users", json={
            "email": f"togstaff{suffix}@example.com",
            "full_name": "Toggle Staff",
            "password": "TogglePass1!",
            "role": "staff",
        }, headers=_headers(admin_token))
        assert r.status_code == 201
        return admin_token, r.json()["id"]

    def test_admin_can_deactivate_staff(self, client, db_session):
        admin_token, uid = self._create_staff(client, db_session, "deact1")
        r = client.patch(f"/api/admin/users/{uid}",
                         json={"is_active": False},
                         headers=_headers(admin_token))
        assert r.status_code == 200
        assert r.json()["is_active"] is False

    def test_admin_can_reactivate_staff(self, client, db_session):
        admin_token, uid = self._create_staff(client, db_session, "react1")
        client.patch(f"/api/admin/users/{uid}",
                     json={"is_active": False},
                     headers=_headers(admin_token))
        r = client.patch(f"/api/admin/users/{uid}",
                         json={"is_active": True},
                         headers=_headers(admin_token))
        assert r.status_code == 200
        assert r.json()["is_active"] is True

    def test_deactivated_staff_token_rejected(self, client, db_session):
        """
        After deactivation, the staff member's existing token must be rejected
        on the next protected request. get_current_user checks is_active.
        """
        admin_token, uid = self._create_staff(client, db_session, "tokenrej1")
        # Staff logs in and gets a token
        staff_token = _login(client, f"togstafftokenrej1@example.com", "TogglePass1!")
        # Confirm staff can access protected endpoint
        r = client.get("/api/cases", headers=_headers(staff_token))
        assert r.status_code == 200

        # Admin deactivates
        client.patch(f"/api/admin/users/{uid}",
                     json={"is_active": False},
                     headers=_headers(admin_token))

        # Same token is now rejected
        r2 = client.get("/api/cases", headers=_headers(staff_token))
        assert r2.status_code == 401

    def test_staff_cannot_deactivate(self, client, db_session):
        admin_token, uid = self._create_staff(client, db_session, "staffcant1")
        staff_token = _make_staff_token(client, db_session, "staffcant2")
        r = client.patch(f"/api/admin/users/{uid}",
                         json={"is_active": False},
                         headers=_headers(staff_token))
        assert r.status_code == 403

    def test_customer_cannot_deactivate(self, client, db_session):
        admin_token, uid = self._create_staff(client, db_session, "custcant1")
        d = _register(client, "cust.toggle@example.com")
        r = client.patch(f"/api/admin/users/{uid}",
                         json={"is_active": False},
                         headers=_headers(d["access_token"]))
        assert r.status_code == 403

    def test_admin_cannot_deactivate_self(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "selfdeact1")
        from app.models.models import User
        # Find the admin user's id
        from app.services.auth_service import decode_access_token
        payload = decode_access_token(admin_token)
        admin_id = payload["sub"]
        r = client.patch(f"/api/admin/users/{admin_id}",
                         json={"is_active": False},
                         headers=_headers(admin_token))
        assert r.status_code == 400

    def test_cannot_manage_customer_account(self, client, db_session):
        admin_token = _make_admin_token(client, db_session, "custmgmt1")
        d = _register(client, "protected.cust@example.com")
        # Need the customer's user id — get it from the token
        from app.services.auth_service import decode_access_token
        cust_id = decode_access_token(d["access_token"])["sub"]
        r = client.patch(f"/api/admin/users/{cust_id}",
                         json={"is_active": False},
                         headers=_headers(admin_token))
        assert r.status_code == 400

    def test_toggle_writes_audit_event(self, client, db_session):
        admin_token, uid = self._create_staff(client, db_session, "auditog1")
        client.patch(f"/api/admin/users/{uid}",
                     json={"is_active": False},
                     headers=_headers(admin_token))
        from app.models.models import AuditEvent
        db_session.expire_all()
        events = (
            db_session.query(AuditEvent)
            .filter(
                AuditEvent.action == "admin.deactivate_user",
                AuditEvent.entity_id == uid,
            )
            .all()
        )
        assert len(events) >= 1
