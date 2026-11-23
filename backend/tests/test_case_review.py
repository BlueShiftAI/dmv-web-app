"""
Tests for the Staff Case Review flow.

Covers:
  GET  /api/cases/{case_id}                             — staff read
  GET  /api/cases/{case_id}/draft                       — staff draft read
  GET  /api/cases/{case_id}/checklist                   — staff checklist read
  GET  /api/cases/{case_id}/documents                   — staff doc list
  GET  /api/cases/{case_id}/documents/{doc_id}/file     — authenticated file serve
  PATCH /api/cases/{case_id}/documents/{doc_id}/review  — staff document review
  PATCH /api/cases/{case_id}/status                     — staff case status update
"""
from __future__ import annotations

import io


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def _register(client, email, role="customer", db_session=None):
    if role != "customer":
        assert db_session is not None, "db_session required for non-customer roles"
        from app.models.models import User, UserRole
        from app.services.auth_service import hash_password
        if not db_session.query(User).filter(User.email == email).first():
            db_session.add(User(
                email=email,
                full_name="Review Test User",
                hashed_password=hash_password("TestPass1!"),
                role=UserRole(role),
                is_active=True,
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
        "email": email,
        "full_name": "Review Test User",
        "password": "TestPass1!",
    })
    assert r.status_code == 201, r.text
    return r.json()["access_token"]


def _h(token):
    return {"Authorization": f"Bearer {token}"}


def _make_case(client, token):
    r = client.post("/api/cases", json={"scenario": "private_party_purchase"}, headers=_h(token))
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _submit_case(client, token, case_id):
    """Mark all required checklist items as uploaded, then submit."""
    # Get checklist
    cl = client.get(f"/api/cases/{case_id}/checklist", headers=_h(token)).json()
    required = [i for i in cl if i["is_required"]]

    for item in required:
        # Upload a minimal JPEG for each required item
        jpeg_bytes = (
            b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
            b"\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t\x08\n"
            b"\x0c\x14\r\x0c\x0b\x0b\x0c\x19\x12\x13\x0f\x14\x1d\x1a\x1f\x1e\x1d"
            b"\x1a\x1c\x1c $.\' \",#\x1c\x1c(7),01444\x1f'9=82<.342\x1eB\n\t"
            b"\x0b\x0e\x14\x0e\x0c\x0b\x14\x11\x0f\x0f\x11\x11\x11\x11\x11\x0f\x11"
            b"\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11"
            b"\xff\xc0\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xc4\x00\x1f"
            b"\x00\x00\x01\x05\x01\x01\x01\x01\x01\x01\x00\x00\x00\x00\x00\x00\x00"
            b"\x00\x01\x02\x03\x04\x05\x06\x07\x08\t\n\x0b\xff\xda\x00\x08\x01\x01"
            b"\x00\x00?\x00\xf5\x00\xff\xd9"
        )
        client.post(
            f"/api/cases/{case_id}/documents",
            files={"file": ("test.jpg", io.BytesIO(jpeg_bytes), "image/jpeg")},
            data={"checklist_item_id": item["id"]},
            headers=_h(token),
        )

    r = client.post(f"/api/cases/{case_id}/submit", headers=_h(token))
    assert r.status_code == 200, r.text


def _upload_doc(client, token, case_id, checklist_item_id=None):
    """Upload a minimal JPEG document; return doc id."""
    jpeg_bytes = (
        b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
        b"\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t\x08\n"
        b"\x0c\x14\r\x0c\x0b\x0b\x0c\x19\x12\x13\x0f\x14\x1d\x1a\x1f\x1e\x1d"
        b"\x1a\x1c\x1c $.\' \",#\x1c\x1c(7),01444\x1f'9=82<.342\x1eB\n\t"
        b"\x0b\x0e\x14\x0e\x0c\x0b\x14\x11\x0f\x0f\x11\x11\x11\x11\x11\x0f\x11"
        b"\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11\x11"
        b"\xff\xc0\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xc4\x00\x1f"
        b"\x00\x00\x01\x05\x01\x01\x01\x01\x01\x01\x00\x00\x00\x00\x00\x00\x00"
        b"\x00\x01\x02\x03\x04\x05\x06\x07\x08\t\n\x0b\xff\xda\x00\x08\x01\x01"
        b"\x00\x00?\x00\xf5\x00\xff\xd9"
    )
    data = {}
    if checklist_item_id:
        data["checklist_item_id"] = checklist_item_id
    r = client.post(
        f"/api/cases/{case_id}/documents",
        files={"file": ("doc.jpg", io.BytesIO(jpeg_bytes), "image/jpeg")},
        data=data,
        headers=_h(token),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ---------------------------------------------------------------------------
# Staff read access
# ---------------------------------------------------------------------------

class TestStaffReadAccess:
    """Staff can read case details, draft, checklist, and document list."""

    def test_staff_can_get_case(self, client, db_session):
        staff_tok = _register(client, "sr.staff.case@example.com", "staff", db_session)
        cust_tok = _register(client, "sr.cust.case@example.com")
        case_id = _make_case(client, cust_tok)

        r = client.get(f"/api/cases/{case_id}", headers=_h(staff_tok))
        assert r.status_code == 200
        d = r.json()
        assert d["id"] == case_id
        assert "status" in d

    def test_customer_cannot_see_other_customer_case(self, client):
        tok1 = _register(client, "sr.cust.a@example.com")
        tok2 = _register(client, "sr.cust.b@example.com")
        case_id = _make_case(client, tok1)

        r = client.get(f"/api/cases/{case_id}", headers=_h(tok2))
        assert r.status_code == 403

    def test_staff_can_get_draft(self, client, db_session):
        staff_tok = _register(client, "sr.staff.draft@example.com", "staff", db_session)
        cust_tok = _register(client, "sr.cust.draft@example.com")
        case_id = _make_case(client, cust_tok)

        r = client.get(f"/api/cases/{case_id}/draft", headers=_h(staff_tok))
        assert r.status_code == 200

    def test_staff_can_get_checklist(self, client, db_session):
        staff_tok = _register(client, "sr.staff.cl@example.com", "staff", db_session)
        cust_tok = _register(client, "sr.cust.cl@example.com")
        case_id = _make_case(client, cust_tok)

        r = client.get(f"/api/cases/{case_id}/checklist", headers=_h(staff_tok))
        assert r.status_code == 200
        assert isinstance(r.json(), list)

    def test_staff_can_list_documents(self, client, db_session):
        staff_tok = _register(client, "sr.staff.docs@example.com", "staff", db_session)
        cust_tok = _register(client, "sr.cust.docs@example.com")
        case_id = _make_case(client, cust_tok)
        _upload_doc(client, cust_tok, case_id)

        r = client.get(f"/api/cases/{case_id}/documents", headers=_h(staff_tok))
        assert r.status_code == 200
        docs = r.json()
        assert len(docs) == 1
        assert docs[0]["status"] == "uploaded_pending"


# ---------------------------------------------------------------------------
# Authenticated file serve
# ---------------------------------------------------------------------------

class TestDocumentFileServe:
    """GET /api/cases/{case_id}/documents/{doc_id}/file"""

    def test_staff_can_serve_file(self, client, db_session):
        staff_tok = _register(client, "fs.staff@example.com", "staff", db_session)
        cust_tok = _register(client, "fs.cust@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.get(f"/api/cases/{case_id}/documents/{doc_id}/file", headers=_h(staff_tok))
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("image/jpeg")

    def test_owner_can_serve_file(self, client):
        cust_tok = _register(client, "fs.owner@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.get(f"/api/cases/{case_id}/documents/{doc_id}/file", headers=_h(cust_tok))
        assert r.status_code == 200

    def test_other_customer_cannot_serve_file(self, client):
        tok1 = _register(client, "fs.cust1@example.com")
        tok2 = _register(client, "fs.cust2@example.com")
        case_id = _make_case(client, tok1)
        doc_id = _upload_doc(client, tok1, case_id)

        r = client.get(f"/api/cases/{case_id}/documents/{doc_id}/file", headers=_h(tok2))
        assert r.status_code == 403

    def test_unauthenticated_cannot_serve_file(self, client):
        cust_tok = _register(client, "fs.anon@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.get(f"/api/cases/{case_id}/documents/{doc_id}/file")
        assert r.status_code == 401

    def test_download_flag_sets_attachment_disposition(self, client, db_session):
        staff_tok = _register(client, "fs.dl@example.com", "staff", db_session)
        cust_tok = _register(client, "fs.dl.cust@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.get(
            f"/api/cases/{case_id}/documents/{doc_id}/file?download=true",
            headers=_h(staff_tok),
        )
        assert r.status_code == 200
        assert "attachment" in r.headers.get("content-disposition", "")

    def test_wrong_case_returns_404(self, client, db_session):
        staff_tok = _register(client, "fs.404@example.com", "staff", db_session)
        cust_tok = _register(client, "fs.404.cust@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        other_case_id = _make_case(client, cust_tok)
        r = client.get(
            f"/api/cases/{other_case_id}/documents/{doc_id}/file",
            headers=_h(staff_tok),
        )
        assert r.status_code == 404


# ---------------------------------------------------------------------------
# Document review
# ---------------------------------------------------------------------------

class TestDocumentReview:
    """PATCH /api/cases/{case_id}/documents/{doc_id}/review"""

    def test_staff_can_approve_document(self, client, db_session):
        staff_tok = _register(client, "dr.staff.approve@example.com", "staff", db_session)
        cust_tok = _register(client, "dr.cust.approve@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/documents/{doc_id}/review",
            json={"status": "reviewed"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 200
        d = r.json()
        assert d["new_status"] == "reviewed"
        assert d["previous_status"] == "uploaded_pending"

    def test_staff_can_request_correction(self, client, db_session):
        staff_tok = _register(client, "dr.staff.corr@example.com", "staff", db_session)
        cust_tok = _register(client, "dr.cust.corr@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/documents/{doc_id}/review",
            json={"status": "needs_replacement", "note": "Image is blurry"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 200
        assert r.json()["new_status"] == "needs_replacement"

    def test_correction_requires_note(self, client, db_session):
        staff_tok = _register(client, "dr.nonote@example.com", "staff", db_session)
        cust_tok = _register(client, "dr.nonote.cust@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/documents/{doc_id}/review",
            json={"status": "needs_replacement"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 422

    def test_customer_cannot_review_document(self, client):
        tok = _register(client, "dr.cust.noreview@example.com")
        case_id = _make_case(client, tok)
        doc_id = _upload_doc(client, tok, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/documents/{doc_id}/review",
            json={"status": "reviewed"},
            headers=_h(tok),
        )
        assert r.status_code == 403

    def test_invalid_transition_blocked(self, client, db_session):
        """Approving an already-approved doc should be blocked (no-op transition)."""
        staff_tok = _register(client, "dr.badtrans@example.com", "staff", db_session)
        cust_tok = _register(client, "dr.badtrans.cust@example.com")
        case_id = _make_case(client, cust_tok)
        doc_id = _upload_doc(client, cust_tok, case_id)

        # First approval
        client.patch(
            f"/api/cases/{case_id}/documents/{doc_id}/review",
            json={"status": "reviewed"},
            headers=_h(staff_tok),
        )
        # Second approval — not a valid transition
        r = client.patch(
            f"/api/cases/{case_id}/documents/{doc_id}/review",
            json={"status": "reviewed"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 400


# ---------------------------------------------------------------------------
# Case status update (staff decision)
# ---------------------------------------------------------------------------

class TestCaseStatusUpdate:
    """PATCH /api/cases/{case_id}/status"""

    def test_staff_can_move_to_in_review(self, client, db_session):
        staff_tok = _register(client, "cs.staff.inreview@example.com", "staff", db_session)
        cust_tok = _register(client, "cs.cust.inreview@example.com")
        case_id = _make_case(client, cust_tok)
        _submit_case(client, cust_tok, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "in_review"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 200
        assert r.json()["status"] == "in_review"

    def test_staff_can_reject_with_notes(self, client, db_session):
        staff_tok = _register(client, "cs.staff.reject@example.com", "staff", db_session)
        cust_tok = _register(client, "cs.cust.reject@example.com")
        case_id = _make_case(client, cust_tok)
        _submit_case(client, cust_tok, case_id)
        client.patch(f"/api/cases/{case_id}/status", json={"status": "in_review"}, headers=_h(staff_tok))

        r = client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "rejected", "staff_notes": "Missing proof of insurance"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 200
        d = r.json()
        assert d["status"] == "rejected"
        assert d["staff_notes"] == "Missing proof of insurance"

    def test_approval_blocked_without_all_docs_reviewed(self, client, db_session):
        """Attempting to approve when required docs are not all reviewed should return 422."""
        staff_tok = _register(client, "cs.staff.gate@example.com", "staff", db_session)
        cust_tok = _register(client, "cs.cust.gate@example.com")
        case_id = _make_case(client, cust_tok)
        _submit_case(client, cust_tok, case_id)
        client.patch(f"/api/cases/{case_id}/status", json={"status": "in_review"}, headers=_h(staff_tok))

        # Try to approve without reviewing any documents
        r = client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "approved"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 422
        detail = r.json()["detail"]
        assert "blocking_documents" in detail

    def test_customer_cannot_update_case_status(self, client, db_session):
        staff_tok = _register(client, "cs.cust.noaction@example.com", "staff", db_session)
        cust_tok = _register(client, "cs.cust.noaction2@example.com")
        case_id = _make_case(client, cust_tok)
        _submit_case(client, cust_tok, case_id)

        r = client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "in_review"},
            headers=_h(cust_tok),
        )
        assert r.status_code == 403

    def test_staff_notes_cleared_on_reopen(self, client, db_session):
        """When a rejected case is re-opened to in_review, staff_notes should clear."""
        staff_tok = _register(client, "cs.staff.reopen@example.com", "staff", db_session)
        cust_tok = _register(client, "cs.cust.reopen@example.com")
        case_id = _make_case(client, cust_tok)
        _submit_case(client, cust_tok, case_id)
        client.patch(f"/api/cases/{case_id}/status", json={"status": "in_review"}, headers=_h(staff_tok))
        client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "rejected", "staff_notes": "Some notes"},
            headers=_h(staff_tok),
        )

        # Customer resubmits, then staff re-opens
        client.post(f"/api/cases/{case_id}/resubmit", headers=_h(cust_tok))
        r = client.patch(
            f"/api/cases/{case_id}/status",
            json={"status": "in_review"},
            headers=_h(staff_tok),
        )
        assert r.status_code == 200
        assert r.json()["staff_notes"] is None
