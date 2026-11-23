"""
Tests for per-document review, the case approval gate, and history/audit.

All tests use an SQLite in-memory database (via conftest fixtures).
No Docker, no running server, no migration tooling required.
"""
from __future__ import annotations

import io

import pytest


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def _register(client, email, role="customer", db_session=None):
    if role != "customer":
        assert db_session is not None
        from app.models.models import User, UserRole
        from app.services.auth_service import hash_password
        if not db_session.query(User).filter(User.email == email).first():
            db_session.add(User(
                email=email, full_name="Test User",
                hashed_password=hash_password("TestPass1!"),
                role=UserRole(role), is_active=True,
            ))
            db_session.commit()
        r = client.post(
            "/api/auth/login",
            data={"username": email, "password": "TestPass1!"},
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        assert r.status_code == 200, r.text
        return r.json()["access_token"]
    r = client.post("/api/auth/register", json={
        "email": email, "full_name": "Test User", "password": "TestPass1!",
    })
    assert r.status_code == 201, r.text
    return r.json()["access_token"]


def _h(token):
    return {"Authorization": f"Bearer {token}"}


def _make_case(client, token):
    r = client.post("/api/cases", json={"scenario": "private_party_purchase"},
                    headers=_h(token))
    assert r.status_code == 201
    return r.json()["id"]


def _upload_doc(client, token, case_id, checklist_item_id=None):
    """Upload a minimal valid JPEG and return the document record."""
    # Minimal valid JPEG magic bytes
    jpeg_bytes = b"\xff\xd8\xff" + b"\x00" * 10
    files = {"file": ("test.jpg", io.BytesIO(jpeg_bytes), "image/jpeg")}
    data = {}
    if checklist_item_id:
        data["checklist_item_id"] = checklist_item_id
    r = client.post(
        f"/api/cases/{case_id}/documents",
        files=files,
        data=data,
        headers=_h(token),
    )
    assert r.status_code == 201, r.text
    return r.json()


def _review_doc(client, staff_token, case_id, doc_id, status, note=None):
    body = {"status": status}
    if note:
        body["note"] = note
    return client.patch(
        f"/api/cases/{case_id}/documents/{doc_id}/review",
        json=body,
        headers=_h(staff_token),
    )


def _advance_to_in_review(client, customer_token, staff_token, case_id):
    client.post(f"/api/cases/{case_id}/submit", headers=_h(customer_token))
    r = client.patch(f"/api/cases/{case_id}/status",
                     json={"status": "in_review"}, headers=_h(staff_token))
    assert r.status_code == 200


def _get_checklist_item_id(client, token, case_id, requirement_key):
    r = client.get(f"/api/cases/{case_id}/checklist", headers=_h(token))
    assert r.status_code == 200
    for item in r.json():
        if item["requirement_key"] == requirement_key:
            return item["id"]
    return None


# ---------------------------------------------------------------------------
# Document review — basic transitions
# ---------------------------------------------------------------------------

class TestDocumentReviewTransitions:
    def test_approve_pending_document(self, client, db_session):
        staff = _register(client, "rev_approve_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_approve_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        r = _review_doc(client, staff, case_id, doc["id"], "reviewed")
        assert r.status_code == 200
        data = r.json()
        assert data["new_status"] == "reviewed"
        assert data["previous_status"] == "uploaded_pending"
        assert data["reviewed_by"] is not None
        assert data["reviewed_at"] is not None

    def test_request_correction_on_pending(self, client, db_session):
        staff = _register(client, "rev_corr_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_corr_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        r = _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                        note="Please upload a clearer image.")
        assert r.status_code == 200
        assert r.json()["new_status"] == "needs_replacement"
        assert r.json()["note"] == "Please upload a clearer image."

    def test_downgrade_approved_to_correction(self, client, db_session):
        staff = _register(client, "rev_down_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_down_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "reviewed")
        r = _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                        note="Wrong document provided.")
        assert r.status_code == 200
        assert r.json()["previous_status"] == "reviewed"
        assert r.json()["new_status"] == "needs_replacement"

    def test_re_approve_after_correction(self, client, db_session):
        staff = _register(client, "rev_reappr_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_reappr_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                    note="Needs replacement.")
        r = _review_doc(client, staff, case_id, doc["id"], "reviewed")
        assert r.status_code == 200
        assert r.json()["new_status"] == "reviewed"

    def test_invalid_status_rejected(self, client, db_session):
        staff = _register(client, "rev_invalid_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_invalid_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        r = _review_doc(client, staff, case_id, doc["id"], "uploaded_pending")
        assert r.status_code == 400

    def test_correction_requires_note(self, client, db_session):
        staff = _register(client, "rev_nonote_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_nonote_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        r = _review_doc(client, staff, case_id, doc["id"], "needs_replacement")
        assert r.status_code == 422

    def test_invalid_transition_rejected(self, client, db_session):
        """approved → reviewed directly is not allowed; must go via needs_replacement."""
        staff = _register(client, "rev_invtrans_staff@example.com", "staff", db_session)
        cust = _register(client, "rev_invtrans_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "reviewed")
        # Try to approve an already-approved doc → invalid transition
        r = _review_doc(client, staff, case_id, doc["id"], "reviewed")
        assert r.status_code == 400


# ---------------------------------------------------------------------------
# Document review — permissions
# ---------------------------------------------------------------------------

class TestDocumentReviewPermissions:
    def test_customer_cannot_review(self, client, db_session):
        staff = _register(client, "perm_staff@example.com", "staff", db_session)
        cust = _register(client, "perm_cust@example.com")
        other = _register(client, "perm_other@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        # Owner cannot review their own doc
        r = _review_doc(client, cust, case_id, doc["id"], "reviewed")
        assert r.status_code == 403

        # Other customer cannot review
        r = _review_doc(client, other, case_id, doc["id"], "reviewed")
        assert r.status_code == 403

    def test_unauthenticated_cannot_review(self, client, db_session):
        cust = _register(client, "perm_unauth_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/documents/{doc['id']}/review",
            json={"status": "reviewed"},
        )
        assert r.status_code == 401

    def test_staff_can_review(self, client, db_session):
        staff = _register(client, "perm_staff2@example.com", "staff", db_session)
        cust = _register(client, "perm_cust2@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        r = _review_doc(client, staff, case_id, doc["id"], "reviewed")
        assert r.status_code == 200

    def test_deactivated_staff_rejected(self, client, db_session):
        from app.models.models import User
        staff = _register(client, "perm_deact_staff@example.com", "staff", db_session)
        cust = _register(client, "perm_deact_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        # Deactivate the staff account
        u = db_session.query(User).filter(User.email == "perm_deact_staff@example.com").first()
        u.is_active = False
        db_session.commit()

        r = _review_doc(client, staff, case_id, doc["id"], "reviewed")
        assert r.status_code == 401


# ---------------------------------------------------------------------------
# Document review — history
# ---------------------------------------------------------------------------

class TestDocumentReviewHistory:
    def test_two_decisions_both_recorded(self, client, db_session):
        from app.models.models import DocumentReviewEvent
        staff = _register(client, "hist_staff@example.com", "staff", db_session)
        cust = _register(client, "hist_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "reviewed")
        _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                    note="Actually wrong.")

        events = (
            db_session.query(DocumentReviewEvent)
            .filter(DocumentReviewEvent.document_id == doc["id"])
            .all()
        )
        db_session.expire_all()
        events = (
            db_session.query(DocumentReviewEvent)
            .filter(DocumentReviewEvent.document_id == doc["id"])
            .all()
        )
        assert len(events) == 2
        statuses = {e.new_status.value for e in events}
        assert "reviewed" in statuses
        assert "needs_replacement" in statuses

    def test_current_status_reflects_latest(self, client, db_session):
        from app.models.models import Document as DocModel
        staff = _register(client, "hist2_staff@example.com", "staff", db_session)
        cust = _register(client, "hist2_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "reviewed")
        _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                    note="Needs to be re-done.")

        db_session.expire_all()
        doc_row = db_session.get(DocModel, doc["id"])
        assert doc_row.status.value == "needs_replacement"
        assert doc_row.staff_notes == "Needs to be re-done."


# ---------------------------------------------------------------------------
# Replacement resets document status
# ---------------------------------------------------------------------------

class TestReplacementResetsStatus:
    def test_new_upload_starts_pending(self, client, db_session):
        """
        After a document is approved, uploading a new document for the same
        checklist item starts it at uploaded_pending — does not inherit approval.
        """
        staff = _register(client, "replace_staff@example.com", "staff", db_session)
        cust = _register(client, "replace_cust@example.com")
        case_id = _make_case(client, cust)

        # Get a checklist item to link the docs to
        item_id = _get_checklist_item_id(client, cust, case_id, "current_title")

        doc1 = _upload_doc(client, cust, case_id, checklist_item_id=item_id)
        _review_doc(client, staff, case_id, doc1["id"], "reviewed")

        # Upload a second document for the same item
        doc2 = _upload_doc(client, cust, case_id, checklist_item_id=item_id)

        # New doc must be uploaded_pending regardless of old doc's status
        r = client.get(f"/api/cases/{case_id}/documents", headers=_h(cust))
        docs = {d["id"]: d for d in r.json()}
        assert docs[doc2["id"]]["status"] == "uploaded_pending"
        # Old doc's approval is preserved
        assert docs[doc1["id"]]["status"] == "reviewed"


# ---------------------------------------------------------------------------
# Customer visibility
# ---------------------------------------------------------------------------

class TestCustomerVisibility:
    def test_customer_sees_status_and_note(self, client, db_session):
        staff = _register(client, "vis_staff@example.com", "staff", db_session)
        cust = _register(client, "vis_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                    note="Please re-upload a legible copy.")

        r = client.get(f"/api/cases/{case_id}/documents", headers=_h(cust))
        assert r.status_code == 200
        doc_data = next(d for d in r.json() if d["id"] == doc["id"])
        assert doc_data["status"] == "needs_replacement"
        assert doc_data["staff_notes"] == "Please re-upload a legible copy."

    def test_other_customer_cannot_see_docs(self, client, db_session):
        cust = _register(client, "vis_cust2@example.com")
        other = _register(client, "vis_other@example.com")
        case_id = _make_case(client, cust)
        _upload_doc(client, cust, case_id)

        r = client.get(f"/api/cases/{case_id}/documents", headers=_h(other))
        assert r.status_code == 403

    def test_reviewed_at_exposed_to_customer(self, client, db_session):
        staff = _register(client, "vis_ts_staff@example.com", "staff", db_session)
        cust = _register(client, "vis_ts_cust@example.com")
        case_id = _make_case(client, cust)
        doc = _upload_doc(client, cust, case_id)

        _review_doc(client, staff, case_id, doc["id"], "reviewed")

        r = client.get(f"/api/cases/{case_id}/documents", headers=_h(cust))
        doc_data = next(d for d in r.json() if d["id"] == doc["id"])
        assert doc_data["reviewed_at"] is not None
        # reviewer_id must NOT be in the customer-facing response
        assert "reviewer_id" not in doc_data
        assert "reviewed_by" not in doc_data


# ---------------------------------------------------------------------------
# Case approval gate
# ---------------------------------------------------------------------------

class TestCaseApprovalGate:
    def _setup(self, client, db_session, suffix):
        staff = _register(client, f"gate_staff_{suffix}@example.com", "staff", db_session)
        cust = _register(client, f"gate_cust_{suffix}@example.com")
        case_id = _make_case(client, cust)
        _advance_to_in_review(client, cust, staff, case_id)
        return staff, cust, case_id

    def test_no_docs_gate_passes(self, client, db_session):
        """Case with zero uploads can be approved (nothing to review)."""
        staff, cust, case_id = self._setup(client, db_session, "nodocs")
        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 200

    def test_pending_doc_blocks_approval(self, client, db_session):
        staff, cust, case_id = self._setup(client, db_session, "pending")
        _upload_doc(client, cust, case_id)

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 422
        detail = r.json()["detail"]
        assert "blocking_documents" in detail
        assert len(detail["blocking_documents"]) == 1

    def test_needs_replacement_doc_blocks_approval(self, client, db_session):
        staff, cust, case_id = self._setup(client, db_session, "needsrep")
        doc = _upload_doc(client, cust, case_id)
        _review_doc(client, staff, case_id, doc["id"], "needs_replacement",
                    note="Wrong doc.")

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 422

    def test_all_approved_gate_passes(self, client, db_session):
        staff, cust, case_id = self._setup(client, db_session, "allappr")
        doc1 = _upload_doc(client, cust, case_id)
        doc2 = _upload_doc(client, cust, case_id)
        _review_doc(client, staff, case_id, doc1["id"], "reviewed")
        _review_doc(client, staff, case_id, doc2["id"], "reviewed")

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 200
        assert r.json()["status"] == "approved"

    def test_optional_doc_uploaded_but_not_reviewed_blocks(self, client, db_session):
        """An optional doc that the customer uploaded must still be reviewed."""
        staff, cust, case_id = self._setup(client, db_session, "optdoc")
        item_id = _get_checklist_item_id(client, cust, case_id, "odometer_disclosure")
        # Upload a doc for the optional/conditional item
        _upload_doc(client, cust, case_id, checklist_item_id=item_id)

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 422

    def test_waived_item_does_not_block(self, client, db_session):
        """Waiving a checklist item exempts its uploaded docs from the gate."""
        from app.models.models import ChecklistItem, ChecklistItemStatus
        staff, cust, case_id = self._setup(client, db_session, "waived")
        item_id = _get_checklist_item_id(client, cust, case_id, "odometer_disclosure")
        _upload_doc(client, cust, case_id, checklist_item_id=item_id)

        # Staff waives the checklist item directly in DB (no route for this yet)
        item = db_session.get(ChecklistItem, item_id)
        item.status = ChecklistItemStatus.waived
        db_session.commit()

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 200

    def test_gate_422_includes_blocking_labels(self, client, db_session):
        staff, cust, case_id = self._setup(client, db_session, "labels")
        item_id = _get_checklist_item_id(client, cust, case_id, "current_title")
        _upload_doc(client, cust, case_id, checklist_item_id=item_id)

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 422
        blocking = r.json()["detail"]["blocking_documents"]
        assert any("Title" in b["label"] or "title" in b["label"].lower() for b in blocking)

    def test_approved_docs_do_not_auto_approve_case(self, client, db_session):
        """Reviewing every document must NOT automatically change case status."""
        staff, cust, case_id = self._setup(client, db_session, "noauto")
        doc = _upload_doc(client, cust, case_id)
        _review_doc(client, staff, case_id, doc["id"], "reviewed")

        # Case must still be in_review
        r = client.get(f"/api/cases/{case_id}", headers=_h(staff))
        assert r.json()["status"] == "in_review"

    def test_customer_cannot_bypass_gate(self, client, db_session):
        """Customer PATCH to status is forbidden — gate bypass is impossible."""
        staff, cust, case_id = self._setup(client, db_session, "bypass")
        doc = _upload_doc(client, cust, case_id)
        # Do NOT review the doc

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(cust))
        assert r.status_code == 403   # forbidden before gate is even checked

    def test_gate_not_applied_to_reject(self, client, db_session):
        """Rejecting a case does not require docs to be reviewed."""
        staff, cust, case_id = self._setup(client, db_session, "reject")
        _upload_doc(client, cust, case_id)  # unreviewed

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "rejected", "staff_notes": "Needs work"},
                         headers=_h(staff))
        assert r.status_code == 200


# ---------------------------------------------------------------------------
# Existing-case compatibility
# ---------------------------------------------------------------------------

class TestExistingCaseCompatibility:
    def test_preexisting_doc_defaults_to_uploaded_pending(self, client, db_session):
        """
        Docs uploaded before the review feature was introduced start at
        uploaded_pending and block case approval (they are never silently approved).
        """
        from app.models.models import Document, DocumentStatus
        staff = _register(client, "compat_staff@example.com", "staff", db_session)
        cust = _register(client, "compat_cust@example.com")
        case_id = _make_case(client, cust)

        # Simulate a pre-existing doc by inserting directly (skipping the endpoint)
        import uuid
        from app.models.models import User as _User
        uploader = db_session.query(_User).filter_by(email="compat_cust@example.com").first()
        doc = Document(
            id=str(uuid.uuid4()),
            case_id=case_id,
            original_filename="old.pdf",
            storage_filename=f"{uuid.uuid4()}_old.pdf",
            storage_path="/tmp/old.pdf",
            mime_type="application/pdf",
            size_bytes=100,
            uploaded_by=uploader.id,
            status=DocumentStatus.uploaded_pending,
        )
        db_session.add(doc)
        db_session.commit()

        client.post(f"/api/cases/{case_id}/submit", headers=_h(cust))
        client.patch(f"/api/cases/{case_id}/status",
                     json={"status": "in_review"}, headers=_h(staff))

        r = client.patch(f"/api/cases/{case_id}/status",
                         json={"status": "approved"}, headers=_h(staff))
        assert r.status_code == 422
        assert len(r.json()["detail"]["blocking_documents"]) >= 1
