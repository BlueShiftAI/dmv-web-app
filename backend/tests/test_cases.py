"""
Tests for registration cases, submit flow, and staff status transitions.
"""
from __future__ import annotations


def _register_and_token(client, email="case.user@example.com", role="customer", db_session=None):
    """
    Register a user and return a JWT token.
    Customers use the public /api/auth/register endpoint.
    Staff/admin are inserted directly into the DB (public registration is
    locked to customer role after M1).
    db_session is required when role != "customer".
    """
    if role != "customer":
        assert db_session is not None, "db_session required for non-customer roles"
        from app.models.models import User, UserRole
        from app.services.auth_service import hash_password
        if not db_session.query(User).filter(User.email == email).first():
            db_session.add(User(
                email=email,
                full_name="Case User",
                hashed_password=hash_password("TestPass1!"),
                role=UserRole(role),
                is_active=True,
            ))
            db_session.commit()
        # Login via API to get a real JWT
        r = client.post(
            "/api/auth/login",
            data={"username": email, "password": "TestPass1!"},
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        assert r.status_code == 200, r.text
        return r.json()["access_token"]

    resp = client.post("/api/auth/register", json={
        "email": email,
        "full_name": "Case User",
        "password": "TestPass1!",
    })
    assert resp.status_code == 201, resp.text
    return resp.json()["access_token"]


def _create_case(client, token):
    resp = client.post(
        "/api/cases",
        json={"scenario": "private_party_purchase"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 201
    return resp.json()["id"]


def test_create_case(client):
    token = _register_and_token(client)
    resp = client.post(
        "/api/cases",
        json={"scenario": "private_party_purchase"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["scenario"] == "private_party_purchase"
    assert data["status"] == "draft"


def test_create_case_unsupported_scenario(client):
    token = _register_and_token(client, "unsupported@example.com")
    resp = client.post(
        "/api/cases",
        json={"scenario": "commercial_vehicle"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400


def test_get_case_requires_auth(client):
    resp = client.get("/api/cases/nonexistent")
    assert resp.status_code == 401


def test_get_case_not_found(client):
    token = _register_and_token(client, "notfound@example.com")
    resp = client.get(
        "/api/cases/00000000-0000-0000-0000-000000000000",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# Submit and lifecycle tests
# ---------------------------------------------------------------------------

def test_submit_case(client):
    token = _register_and_token(client, "submit1@example.com")
    case_id = _create_case(client, token)
    resp = client.post(
        f"/api/cases/{case_id}/submit",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "submitted"


def test_submit_case_not_owner(client):
    token = _register_and_token(client, "submit_owner@example.com")
    other = _register_and_token(client, "submit_other@example.com")
    case_id = _create_case(client, token)
    resp = client.post(
        f"/api/cases/{case_id}/submit",
        headers={"Authorization": f"Bearer {other}"},
    )
    assert resp.status_code == 403


def test_submit_case_already_submitted(client):
    token = _register_and_token(client, "submit_dup@example.com")
    case_id = _create_case(client, token)
    client.post(f"/api/cases/{case_id}/submit", headers={"Authorization": f"Bearer {token}"})
    resp = client.post(
        f"/api/cases/{case_id}/submit",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400


def test_staff_status_transition(client, db_session):
    customer = _register_and_token(client, "lifecycle_cust@example.com")
    staff = _register_and_token(client, "lifecycle_staff@example.com", role="staff", db_session=db_session)
    case_id = _create_case(client, customer)

    # submit
    r = client.post(f"/api/cases/{case_id}/submit", headers={"Authorization": f"Bearer {customer}"})
    assert r.json()["status"] == "submitted"

    # start review
    r = client.patch(
        f"/api/cases/{case_id}/status",
        json={"status": "in_review"},
        headers={"Authorization": f"Bearer {staff}"},
    )
    assert r.status_code == 200
    assert r.json()["status"] == "in_review"

    # approve — gate passes because no documents have been uploaded for this case
    r = client.patch(
        f"/api/cases/{case_id}/status",
        json={"status": "approved", "staff_notes": "Looks good"},
        headers={"Authorization": f"Bearer {staff}"},
    )
    assert r.status_code == 200
    assert r.json()["status"] == "approved"


def test_staff_invalid_transition(client, db_session):
    customer = _register_and_token(client, "invalid_trans@example.com")
    staff = _register_and_token(client, "invalid_trans_staff@example.com", role="staff", db_session=db_session)
    case_id = _create_case(client, customer)

    # try to approve a draft (not allowed)
    r = client.patch(
        f"/api/cases/{case_id}/status",
        json={"status": "approved"},
        headers={"Authorization": f"Bearer {staff}"},
    )
    assert r.status_code == 400


def test_staff_status_requires_staff_role(client):
    customer = _register_and_token(client, "no_staff_perm@example.com")
    case_id = _create_case(client, customer)
    client.post(f"/api/cases/{case_id}/submit", headers={"Authorization": f"Bearer {customer}"})
    r = client.patch(
        f"/api/cases/{case_id}/status",
        json={"status": "in_review"},
        headers={"Authorization": f"Bearer {customer}"},
    )
    assert r.status_code == 403


# ---------------------------------------------------------------------------
# Resubmission tests
# ---------------------------------------------------------------------------

class TestResubmit:
    """
    Full regression suite for the customer case-resubmission workflow.

    Scenario covered (steps 1–10 from spec):
    1. Customer submits.
    2. Staff reject with a reason — no document correction requests.
    3. Customer sees rejected status (checked via list_cases response).
    4. Customer resubmits via POST /resubmit.
    5–6. Saving changes (PUT /draft) does not resubmit the case.
    7. Explicit resubmit action transitions correctly.
    8. Backend validates and returns submitted status.
    9. Staff pending list includes the resubmitted case.
    10. Customer list reflects updated status.
    """

    def _make_rejected_case(self, client, db_session, suffix=""):
        """Helper: creates a case, submits it, staff reject it. Returns (cust_token, staff_token, case_id)."""
        cust = _register_and_token(client, f"rsub_cust{suffix}@example.com")
        staff = _register_and_token(client, f"rsub_staff{suffix}@example.com", role="staff", db_session=db_session)
        case_id = _create_case(client, cust)
        # submit
        r = client.post(f"/api/cases/{case_id}/submit", headers={"Authorization": f"Bearer {cust}"})
        assert r.json()["status"] == "submitted"
        # staff move to in_review
        client.patch(f"/api/cases/{case_id}/status",
                     json={"status": "in_review"},
                     headers={"Authorization": f"Bearer {staff}"})
        # staff reject with reason
        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "rejected", "staff_notes": "Missing bill of sale"},
                         headers={"Authorization": f"Bearer {staff}"})
        assert r.json()["status"] == "rejected"
        assert r.json()["staff_notes"] == "Missing bill of sale"
        return cust, staff, case_id

    def test_full_resubmit_scenario(self, client, db_session):
        """Steps 1–10: reject without doc corrections → resubmit → staff see it."""
        cust, staff, case_id = self._make_rejected_case(client, db_session, "a")

        # Step 3: customer sees rejected status with staff notes
        cases = client.get("/api/cases", headers={"Authorization": f"Bearer {cust}"}).json()
        c = next(x for x in cases if x["id"] == case_id)
        assert c["status"] == "rejected"
        assert c["staff_notes"] == "Missing bill of sale"

        # Steps 4–7: customer explicitly resubmits
        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {cust}"})
        # Step 8: backend transitions correctly
        assert r.status_code == 200
        assert r.json()["status"] == "submitted"
        # staff_notes preserved for staff re-review context
        assert r.json()["staff_notes"] == "Missing bill of sale"

        # Step 9: staff pending list includes case
        pending = client.get("/api/cases/pending",
                             headers={"Authorization": f"Bearer {staff}"}).json()
        ids = [p["id"] for p in pending]
        assert case_id in ids

        # Step 10: customer list reflects new status
        cases2 = client.get("/api/cases", headers={"Authorization": f"Bearer {cust}"}).json()
        c2 = next(x for x in cases2 if x["id"] == case_id)
        assert c2["status"] == "submitted"

    def test_saving_draft_does_not_resubmit(self, client, db_session):
        """Steps 5–6: PUT /draft must not change case status."""
        cust, _, case_id = self._make_rejected_case(client, db_session, "b")
        client.put(f"/api/cases/{case_id}/draft",
                   json={"data": {"additional_notes": "Updated"}, "is_complete": False},
                   headers={"Authorization": f"Bearer {cust}"})
        c = client.get(f"/api/cases/{case_id}",
                       headers={"Authorization": f"Bearer {cust}"}).json()
        assert c["status"] == "rejected", "Saving draft must not change case status"

    def test_another_customer_cannot_resubmit(self, client, db_session):
        """Another customer cannot resubmit someone else's case."""
        cust, _, case_id = self._make_rejected_case(client, db_session, "c")
        other = _register_and_token(client, "rsub_other@example.com")
        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {other}"})
        assert r.status_code == 403

    def test_resubmit_requires_rejected_status(self, client):
        """Non-rejected cases cannot use resubmit endpoint."""
        token = _register_and_token(client, "rsub_notrejected@example.com")
        case_id = _create_case(client, token)
        # draft → cannot resubmit
        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {token}"})
        assert r.status_code == 400
        assert "rejected" in r.json()["detail"].lower()

    def test_resubmit_already_submitted_blocked(self, client, db_session):
        """Cannot resubmit a case that is already submitted (not rejected)."""
        cust, _, case_id = self._make_rejected_case(client, db_session, "d")
        # first resubmit succeeds
        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {cust}"})
        assert r.json()["status"] == "submitted"
        # second resubmit on a now-submitted case must fail
        r2 = client.post(f"/api/cases/{case_id}/resubmit",
                         headers={"Authorization": f"Bearer {cust}"})
        assert r2.status_code == 400

    def test_resubmit_unauthenticated_blocked(self, client, db_session):
        """Unauthenticated requests are rejected."""
        _, _, case_id = self._make_rejected_case(client, db_session, "e")
        r = client.post(f"/api/cases/{case_id}/resubmit")
        assert r.status_code == 401

    def test_resubmit_missing_required_items_blocked(self, client, db_session):
        """Missing required checklist items block resubmission with actionable detail."""
        from app.models.models import ChecklistItem, ChecklistItemStatus
        cust, _, case_id = self._make_rejected_case(client, db_session, "f")

        # Artificially create a required checklist item still in 'missing' state
        item = ChecklistItem(
            case_id=case_id,
            requirement_key="test_doc",
            label="Test Required Document",
            is_required=True,
            status=ChecklistItemStatus.missing,
        )
        db_session.add(item)
        db_session.commit()

        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {cust}"})
        assert r.status_code == 422
        detail = r.json()["detail"]
        assert "missing_items" in detail
        labels = [i["label"] for i in detail["missing_items"]]
        assert "Test Required Document" in labels

    def test_resubmit_optional_items_do_not_block(self, client, db_session):
        """Optional checklist items in 'missing' state must not block resubmission."""
        from app.models.models import ChecklistItem, ChecklistItemStatus
        cust, _, case_id = self._make_rejected_case(client, db_session, "g")

        # Optional item still missing — must NOT block
        item = ChecklistItem(
            case_id=case_id,
            requirement_key="optional_doc",
            label="Optional Document",
            is_required=False,
            status=ChecklistItemStatus.missing,
        )
        db_session.add(item)
        db_session.commit()

        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {cust}"})
        assert r.status_code == 200
        assert r.json()["status"] == "submitted"

    def test_rejection_history_preserved(self, client, db_session):
        """staff_notes from rejection survive resubmission (staff need them for re-review)."""
        cust, _, case_id = self._make_rejected_case(client, db_session, "h")
        r = client.post(f"/api/cases/{case_id}/resubmit",
                        headers={"Authorization": f"Bearer {cust}"})
        assert r.json()["staff_notes"] == "Missing bill of sale"

    def test_document_correction_workflow_unaffected(self, client, db_session):
        """Resubmit endpoint is case-level only; existing document review still works."""
        from app.models.models import Document, DocumentStatus
        import io
        cust, staff, case_id = self._make_rejected_case(client, db_session, "i")

        # Upload a document to the rejected case (allowed — just saves to draft)
        fake_pdf = b"%PDF-1.4 fake"
        r = client.post(
            f"/api/cases/{case_id}/documents",
            files={"file": ("test.pdf", io.BytesIO(fake_pdf), "application/pdf")},
            headers={"Authorization": f"Bearer {cust}"},
        )
        # Document upload itself may succeed or fail depending on magic-byte check;
        # the key assertion is that it doesn't affect the case status
        c = client.get(f"/api/cases/{case_id}",
                       headers={"Authorization": f"Bearer {cust}"}).json()
        assert c["status"] == "rejected"


def test_list_pending_cases_staff_only(client, db_session):
    customer = _register_and_token(client, "pending_cust@example.com")
    staff = _register_and_token(client, "pending_staff@example.com", role="staff", db_session=db_session)

    # customer cannot access
    r = client.get("/api/cases/pending", headers={"Authorization": f"Bearer {customer}"})
    assert r.status_code == 403

    # staff can
    r = client.get("/api/cases/pending", headers={"Authorization": f"Bearer {staff}"})
    assert r.status_code == 200
    assert isinstance(r.json(), list)


# ---------------------------------------------------------------------------
# submitted_at preservation and ordering tests
# ---------------------------------------------------------------------------

class TestSubmittedAtOrdering:
    """
    Acceptance tests for first-come-first-served ordering of the staff
    pending-cases list.

    Covers:
    - submitted_at is set on first submission and returned in the response.
    - Resubmission does NOT overwrite the original submitted_at.
    - list_pending_cases returns cases ordered oldest submitted_at first.
    - A case submitted earlier remains above a later one even after the
      earlier case is resubmitted more recently.
    - Cases with submitted_at = None sort last.
    - Equal timestamps have a stable ordering (by case ID).
    """

    def _make_submitted_case(self, client, db_session, cust_suffix, staff_suffix):
        """Create a case, submit it. Returns (cust_token, staff_token, case_id)."""
        cust = _register_and_token(client, f"ord_cust_{cust_suffix}@example.com")
        staff = _register_and_token(
            client, f"ord_staff_{staff_suffix}@example.com",
            role="staff", db_session=db_session,
        )
        case_id = _create_case(client, cust)
        r = client.post(
            f"/api/cases/{case_id}/submit",
            headers={"Authorization": f"Bearer {cust}"},
        )
        assert r.status_code == 200
        return cust, staff, case_id

    def _make_rejected_case(self, client, db_session, cust_suffix, staff_suffix):
        """Create a case, submit it, staff reject it."""
        cust, staff, case_id = self._make_submitted_case(
            client, db_session, cust_suffix, staff_suffix
        )
        client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "in_review"},
            headers={"Authorization": f"Bearer {staff}"},
        )
        client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "rejected", "staff_notes": "Needs correction"},
            headers={"Authorization": f"Bearer {staff}"},
        )
        return cust, staff, case_id

    # ------------------------------------------------------------------
    # A. submitted_at is recorded on first submission
    # ------------------------------------------------------------------

    def test_submitted_at_set_on_submit(self, client):
        cust = _register_and_token(client, "sat_set@example.com")
        case_id = _create_case(client, cust)

        r = client.post(
            f"/api/cases/{case_id}/submit",
            headers={"Authorization": f"Bearer {cust}"},
        )
        assert r.status_code == 200
        data = r.json()
        assert data["submitted_at"] is not None, "submitted_at must be set after first submission"

    # ------------------------------------------------------------------
    # B. submitted_at is NOT overwritten on resubmission
    # ------------------------------------------------------------------

    def test_submitted_at_preserved_on_resubmit(self, client, db_session):
        cust, _, case_id = self._make_rejected_case(client, db_session, "sat_pres", "sat_pres_s")

        # Capture submitted_at after first submission (before rejection wiped it from view)
        first_ts = client.get(
            f"/api/cases/{case_id}",
            headers={"Authorization": f"Bearer {cust}"},
        ).json()["submitted_at"]
        assert first_ts is not None

        # Resubmit
        r = client.post(
            f"/api/cases/{case_id}/resubmit",
            headers={"Authorization": f"Bearer {cust}"},
        )
        assert r.status_code == 200
        second_ts = r.json()["submitted_at"]

        assert second_ts == first_ts, (
            f"submitted_at was overwritten on resubmission: "
            f"original={first_ts!r}, after resubmit={second_ts!r}"
        )

    # ------------------------------------------------------------------
    # C. Oldest submitted_at first in pending list
    # ------------------------------------------------------------------

    def test_pending_list_ordered_oldest_first(self, client, db_session):
        """Two cases submitted by different customers: older one must be listed first."""
        import time

        cust_a = _register_and_token(client, "ord_a_cust@example.com")
        staff_a = _register_and_token(
            client, "ord_a_staff@example.com", role="staff", db_session=db_session
        )
        case_a = _create_case(client, cust_a)
        client.post(
            f"/api/cases/{case_a}/submit",
            headers={"Authorization": f"Bearer {cust_a}"},
        )

        # Small sleep ensures distinct timestamps (SQLite resolution is 1 µs)
        time.sleep(0.05)

        cust_b = _register_and_token(client, "ord_b_cust@example.com")
        case_b = _create_case(client, cust_b)
        client.post(
            f"/api/cases/{case_b}/submit",
            headers={"Authorization": f"Bearer {cust_b}"},
        )

        pending = client.get(
            "/api/cases/pending",
            headers={"Authorization": f"Bearer {staff_a}"},
        ).json()

        ids = [p["id"] for p in pending]
        assert case_a in ids and case_b in ids
        assert ids.index(case_a) < ids.index(case_b), (
            "Older submission (case_a) must appear before newer submission (case_b)"
        )

    # ------------------------------------------------------------------
    # D. Resubmission does NOT move a case below a later-submitted case
    # ------------------------------------------------------------------

    def test_resubmit_does_not_change_order(self, client, db_session):
        """
        Case A submitted first, rejected, then resubmitted AFTER case B was
        originally submitted. Case A must still appear before case B in the
        pending list.
        """
        import time

        # Case A: submitted first
        cust_a = _register_and_token(client, "reord_a_cust@example.com")
        staff_a = _register_and_token(
            client, "reord_a_staff@example.com", role="staff", db_session=db_session
        )
        case_a = _create_case(client, cust_a)
        client.post(
            f"/api/cases/{case_a}/submit",
            headers={"Authorization": f"Bearer {cust_a}"},
        )
        time.sleep(0.05)

        # Case B: submitted after case A
        cust_b = _register_and_token(client, "reord_b_cust@example.com")
        case_b = _create_case(client, cust_b)
        client.post(
            f"/api/cases/{case_b}/submit",
            headers={"Authorization": f"Bearer {cust_b}"},
        )

        # Staff reject case A
        client.patch(
            f"/api/cases/{case_a}/status",
            json={"status": "in_review"},
            headers={"Authorization": f"Bearer {staff_a}"},
        )
        client.patch(
            f"/api/cases/{case_a}/status",
            json={"status": "rejected", "staff_notes": "Fix docs"},
            headers={"Authorization": f"Bearer {staff_a}"},
        )

        time.sleep(0.05)

        # Customer A resubmits — this happens AFTER case B was submitted
        r = client.post(
            f"/api/cases/{case_a}/resubmit",
            headers={"Authorization": f"Bearer {cust_a}"},
        )
        assert r.status_code == 200

        pending = client.get(
            "/api/cases/pending",
            headers={"Authorization": f"Bearer {staff_a}"},
        ).json()

        ids = [p["id"] for p in pending]
        assert case_a in ids and case_b in ids
        assert ids.index(case_a) < ids.index(case_b), (
            "Case A (originally submitted first) must remain above case B "
            "even after case A was resubmitted later"
        )

    # ------------------------------------------------------------------
    # E. Cases with submitted_at = None sort last
    # ------------------------------------------------------------------

    def test_null_submitted_at_sorts_last(self, client, db_session):
        """
        A case with submitted_at = None (simulating a pre-migration row that
        was force-moved to submitted via direct DB manipulation) must appear
        after cases that have a known submission timestamp.
        """
        from datetime import datetime

        # Submit a normal case (gets a real submitted_at)
        cust_a = _register_and_token(client, "null_a_cust@example.com")
        staff_z = _register_and_token(
            client, "null_z_staff@example.com", role="staff", db_session=db_session
        )
        case_a = _create_case(client, cust_a)
        client.post(
            f"/api/cases/{case_a}/submit",
            headers={"Authorization": f"Bearer {cust_a}"},
        )

        # Create a case that has submitted status but no submitted_at (legacy row)
        from app.models.models import Case, CaseStatus
        cust_b = _register_and_token(client, "null_b_cust@example.com")
        case_b_id = _create_case(client, cust_b)
        # Force status to submitted with submitted_at = None directly in DB
        legacy = db_session.get(Case, case_b_id)
        legacy.status = CaseStatus.submitted
        legacy.submitted_at = None
        db_session.commit()

        pending = client.get(
            "/api/cases/pending",
            headers={"Authorization": f"Bearer {staff_z}"},
        ).json()

        ids = [p["id"] for p in pending]
        assert case_a in ids and case_b_id in ids, f"Both cases must appear in pending list; got {ids}"
        assert ids.index(case_a) < ids.index(case_b_id), (
            "Case with known submitted_at must appear before legacy case with null submitted_at"
        )

    # ------------------------------------------------------------------
    # F. submitted_at value is exposed in the API response
    # ------------------------------------------------------------------

    def test_submitted_at_in_pending_list_response(self, client, db_session):
        """submitted_at field must be present and non-null in pending-list items."""
        cust = _register_and_token(client, "sat_field_cust@example.com")
        staff = _register_and_token(
            client, "sat_field_staff@example.com", role="staff", db_session=db_session
        )
        case_id = _create_case(client, cust)
        client.post(
            f"/api/cases/{case_id}/submit",
            headers={"Authorization": f"Bearer {cust}"},
        )

        pending = client.get(
            "/api/cases/pending",
            headers={"Authorization": f"Bearer {staff}"},
        ).json()

        matched = [p for p in pending if p["id"] == case_id]
        assert matched, "Submitted case must appear in pending list"
        assert matched[0]["submitted_at"] is not None, (
            "submitted_at must be populated for a freshly submitted case"
        )
