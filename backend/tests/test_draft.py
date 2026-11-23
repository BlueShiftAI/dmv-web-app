"""
Tests for form draft endpoints and requirements endpoint.
"""
import pytest


def _auth(client, email="draft.user@example.com"):
    r = client.post("/api/auth/register", json={
        "email": email, "full_name": "Draft User", "password": "TestPass1!", "role": "customer"
    })
    return r.json()["access_token"]


def _make_case(client, token):
    r = client.post("/api/cases", json={"scenario": "private_party_purchase"},
                    headers={"Authorization": f"Bearer {token}"})
    return r.json()["id"]


# ---------------------------------------------------------------------------
# Requirements endpoint
# ---------------------------------------------------------------------------

def test_requirements_endpoint(client):
    r = client.get("/api/requirements")
    assert r.status_code == 200
    data = r.json()
    assert "scenario" in data
    assert "documents" in data
    assert "forms" in data
    assert "steps" in data
    assert len(data["documents"]) >= 5  # at least the 5 required docs


def test_requirements_documents(client):
    r = client.get("/api/requirements/documents")
    assert r.status_code == 200
    docs = r.json()
    keys = [d["key"] for d in docs]
    assert "current_title" in keys
    assert "bill_of_sale" in keys
    assert "photo_id" in keys


# ---------------------------------------------------------------------------
# Draft endpoints
# ---------------------------------------------------------------------------

def test_get_draft_creates_empty(client):
    token = _auth(client, "getdraft@example.com")
    case_id = _make_case(client, token)
    r = client.get(f"/api/cases/{case_id}/draft",
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    data = r.json()
    assert data["form_type"] == "form_400"
    assert data["data"] == {}
    assert "metadata" in data


def test_save_draft_partial(client):
    token = _auth(client, "savedraft@example.com")
    case_id = _make_case(client, token)
    payload = {
        "data": {
            "vehicle": {
                "vin": "1HGCM82633A004352",
                "year": 2003,
                "make": "Honda",
                "model": "Accord",
            }
        },
        "is_complete": False,
    }
    r = client.put(f"/api/cases/{case_id}/draft",
                   json=payload,
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    data = r.json()
    assert data["data"]["vehicle"]["make"] == "Honda"
    assert data["version"] >= 1  # new draft starts at 1; subsequent saves increment


def test_save_draft_updates_case_vin(client):
    token = _auth(client, "vinupdate@example.com")
    case_id = _make_case(client, token)
    client.put(f"/api/cases/{case_id}/draft",
               json={"data": {"vehicle": {"vin": "3VWFE21C04M000001", "year": 2004,
                                          "make": "VW", "model": "Jetta"}},
                     "is_complete": False},
               headers={"Authorization": f"Bearer {token}"})
    r = client.get(f"/api/cases/{case_id}",
                   headers={"Authorization": f"Bearer {token}"})
    assert r.json()["vin"] == "3VWFE21C04M000001"


def test_save_draft_invalid_year(client):
    token = _auth(client, "baddraft@example.com")
    case_id = _make_case(client, token)
    r = client.put(f"/api/cases/{case_id}/draft",
                   json={"data": {"vehicle": {"vin": "XYZ", "year": 1800,
                                              "make": "Old", "model": "Car"}},
                         "is_complete": False},
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 422


def test_draft_unauthorized(client):
    token1 = _auth(client, "draftowner@example.com")
    token2 = _auth(client, "draftother@example.com")
    case_id = _make_case(client, token1)
    r = client.get(f"/api/cases/{case_id}/draft",
                   headers={"Authorization": f"Bearer {token2}"})
    assert r.status_code == 403


def test_draft_buyer_signature_saves_without_seller(client):
    """Buyer-only signature saves and marks complete — seller sig not required."""
    token = _auth(client, "buysig@example.com")
    case_id = _make_case(client, token)

    # First PUT: auto-creates the draft row; is_complete is ignored on creation
    # and defaults to False. Second PUT picks up the flag.
    base_data = {
        "data": {
            "signatures": {
                "buyer": {
                    "typed_name": "Jane Buyer",
                    "signed_at": "2024-01-01T12:00:00Z",
                }
                # seller omitted — must not block save
            }
        },
        "is_complete": True,
    }
    client.put(f"/api/cases/{case_id}/draft", json=base_data,
               headers={"Authorization": f"Bearer {token}"})
    r = client.put(f"/api/cases/{case_id}/draft", json=base_data,
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    data = r.json()
    assert data["is_complete"] is True
    assert data["data"]["signatures"]["buyer"]["typed_name"] == "Jane Buyer"
    assert "seller" not in data["data"]["signatures"]


def test_draft_legacy_seller_signature_round_trips(client):
    """Existing drafts that contain a seller signature still save and load unchanged."""
    token = _auth(client, "sellsig@example.com")
    case_id = _make_case(client, token)
    r = client.put(
        f"/api/cases/{case_id}/draft",
        json={
            "data": {
                "signatures": {
                    "buyer": {"typed_name": "Jane Buyer", "signed_at": "2024-01-01T12:00:00Z"},
                    "seller": {"typed_name": "Bob Seller", "signed_at": "2024-01-01T13:00:00Z"},
                }
            },
            "is_complete": False,
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 200
    sigs = r.json()["data"]["signatures"]
    # Both blocks preserved in storage
    assert sigs["buyer"]["typed_name"] == "Jane Buyer"
    assert sigs["seller"]["typed_name"] == "Bob Seller"


def test_download_pdf(client):
    token = _auth(client, "pdftest@example.com")
    case_id = _make_case(client, token)
    # Put some data first
    client.put(f"/api/cases/{case_id}/draft",
               json={"data": {"vehicle": {"vin": "1HGCM82633A004352", "year": 2003,
                                          "make": "Honda", "model": "Accord"},
                              "buyer": {"full_name": "Test Buyer",
                                        "address_line1": "123 Main St",
                                        "city": "Rock Hill", "state": "SC",
                                        "zip_code": "29730"}},
                     "is_complete": False},
               headers={"Authorization": f"Bearer {token}"})
    r = client.get(f"/api/cases/{case_id}/draft/pdf",
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    # Verify it starts with the PDF magic bytes
    assert r.content[:4] == b"%PDF"


# ---------------------------------------------------------------------------
# Checklist and lookup
# ---------------------------------------------------------------------------

def test_checklist_generates_items(client):
    token = _auth(client, "checklist2@example.com")
    case_id = _make_case(client, token)
    r = client.get(f"/api/cases/{case_id}/checklist",
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    items = r.json()
    assert len(items) >= 5
    keys = [i["requirement_key"] for i in items]
    assert "current_title" in keys
    assert "photo_id" in keys
    # All items start as missing
    for item in items:
        assert item["status"] == "missing"


def test_lookup_tax_not_found(client):
    token = _auth(client, "taxlookup@example.com")
    r = client.get("/api/lookup/tax/UNKNOWNVIN000000",
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    assert r.json()["status"] == "not_found"
    assert r.json()["simulated"] is True


def test_lookup_ownership_not_found(client):
    token = _auth(client, "ownerlookup@example.com")
    r = client.get("/api/lookup/ownership/UNKNOWNVIN000000",
                   headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    assert r.json()["status"] == "not_found"
    assert r.json()["simulated"] is True


# ---------------------------------------------------------------------------
# Staff access to application form PDF
# ---------------------------------------------------------------------------

def _register_staff(client, email, db_session):
    from app.models.models import User, UserRole
    from app.services.auth_service import hash_password
    if not db_session.query(User).filter(User.email == email).first():
        db_session.add(User(
            email=email,
            full_name="Staff User",
            hashed_password=hash_password("TestPass1!"),
            role=UserRole.staff,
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


def test_staff_can_download_application_form_pdf(client, db_session):
    """
    Staff must be able to fetch the application form PDF for any case
    (GET /api/cases/{case_id}/draft/pdf).
    """
    cust_tok = _auth(client, "pdfstaff_cust@example.com")
    staff_tok = _register_staff(client, "pdfstaff_staff@example.com", db_session)
    case_id = _make_case(client, cust_tok)

    # Customer saves some form data first
    client.put(
        f"/api/cases/{case_id}/draft",
        json={
            "data": {
                "vehicle": {"vin": "1HGCM82633A004352", "year": 2003,
                            "make": "Honda", "model": "Accord"},
                "buyer":   {"full_name": "Test Buyer",
                            "address_line1": "1 Main St",
                            "city": "Rock Hill", "state": "SC",
                            "zip_code": "29730"},
            },
            "is_complete": False,
        },
        headers={"Authorization": f"Bearer {cust_tok}"},
    )

    # Staff can retrieve the form PDF
    r = client.get(
        f"/api/cases/{case_id}/draft/pdf",
        headers={"Authorization": f"Bearer {staff_tok}"},
    )
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.content[:4] == b"%PDF"


def test_staff_can_download_application_form_pdf_empty_draft(client, db_session):
    """
    Staff can fetch the form PDF even when the customer has not filled in
    any data yet — the PDF should still be generated (empty sections).
    """
    cust_tok = _auth(client, "pdfstaff_empty_cust@example.com")
    staff_tok = _register_staff(client, "pdfstaff_empty_staff@example.com", db_session)
    case_id = _make_case(client, cust_tok)

    r = client.get(
        f"/api/cases/{case_id}/draft/pdf",
        headers={"Authorization": f"Bearer {staff_tok}"},
    )
    assert r.status_code == 200
    assert r.content[:4] == b"%PDF"


def test_other_customer_cannot_download_form_pdf(client):
    """
    A customer who does not own the case must not be able to fetch its
    application form PDF.
    """
    owner_tok = _auth(client, "pdfowner@example.com")
    other_tok = _auth(client, "pdfother@example.com")
    case_id = _make_case(client, owner_tok)

    r = client.get(
        f"/api/cases/{case_id}/draft/pdf",
        headers={"Authorization": f"Bearer {other_tok}"},
    )
    assert r.status_code == 403


def test_unauthenticated_cannot_download_form_pdf(client):
    """Unauthenticated requests to the form PDF endpoint must be rejected."""
    tok = _auth(client, "pdfanon@example.com")
    case_id = _make_case(client, tok)

    r = client.get(f"/api/cases/{case_id}/draft/pdf")
    assert r.status_code == 401
