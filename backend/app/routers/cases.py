"""
Cases router: create, retrieve, and list registration cases.

Status transitions (simulated — not legally binding):
  Customer:  draft    → submitted       POST /{id}/submit
             rejected → submitted       POST /{id}/resubmit
  Staff:     submitted → in_review      PATCH /{id}/status  {"status": "in_review"}
             in_review → approved       PATCH /{id}/status  {"status": "approved"}
             in_review → rejected       PATCH /{id}/status  {"status": "rejected"}
             rejected  → in_review      PATCH /{id}/status  {"status": "in_review"}  (re-open)

Case approval gate
  A case may only be approved when every document uploaded for it has been
  individually reviewed by staff (status == "reviewed"), OR the document's
  linked checklist item has been waived (ChecklistItem.status == "waived").
  Documents still at "uploaded_pending" or "needs_replacement" block approval.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.models import (
    Case,
    CaseStatus,
    ChecklistItem,
    ChecklistItemStatus,
    Document,
    DocumentStatus,
    Notification,
    User,
)
from app.services.deps import get_current_user, require_staff

router = APIRouter()


class CaseCreateRequest(BaseModel):
    location_id: str | None = None
    scenario: str = "private_party_purchase"
    vin: str | None = None


class CaseResponse(BaseModel):
    id: str
    user_id: str
    status: str
    scenario: str
    vin: str | None
    created_at: str | None = None
    updated_at: str | None = None
    # Staff notes written at rejection (or any status update with notes).
    # Null until staff first provides notes.
    staff_notes: str | None = None
    # ISO-8601 timestamp of most recent customer submission. Null for cases
    # created before this column was added (shown as "Not recorded" in the UI).
    submitted_at: str | None = None

    model_config = {"from_attributes": True}


def _case_response(c: Case) -> CaseResponse:
    """Single place to build a CaseResponse from an ORM instance."""
    return CaseResponse(
        id=c.id,
        user_id=c.user_id,
        status=c.status.value,
        scenario=c.scenario,
        vin=c.vin,
        created_at=c.created_at.isoformat() if c.created_at else None,
        updated_at=c.updated_at.isoformat() if c.updated_at else None,
        staff_notes=c.staff_notes,
        submitted_at=c.submitted_at.isoformat() if c.submitted_at else None,
    )


@router.get("", response_model=list[CaseResponse])
def list_cases(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[CaseResponse]:
    cases = (
        db.query(Case)
        .filter(Case.user_id == current_user.id)
        .order_by(Case.created_at.desc())
        .all()
    )
    return [_case_response(c) for c in cases]


@router.post("", response_model=CaseResponse, status_code=201)
def create_case(
    payload: CaseCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> CaseResponse:
    if payload.scenario != "private_party_purchase":
        raise HTTPException(
            status_code=400,
            detail=(
                "This scenario isn\u2019t covered in this demo. "
                "Please visit scdmv.net or contact the Rock Hill SCDMV office directly."
            ),
        )
    case = Case(
        user_id=current_user.id,
        location_id=payload.location_id,
        scenario=payload.scenario,
        vin=payload.vin,
    )
    db.add(case)
    db.commit()
    db.refresh(case)
    return _case_response(case)


# ---------------------------------------------------------------------------
# Staff: list submitted and in-review cases across all users
# (must be registered BEFORE the /{case_id} dynamic route)
# ---------------------------------------------------------------------------

@router.get("/pending", response_model=list[CaseResponse])
def list_pending_cases(
    db: Session = Depends(get_db),
    staff_user: User = Depends(require_staff),
) -> list[CaseResponse]:
    """
    Staff-only: return all cases in submitted or in_review status.

    Ordered by original submission date ascending (oldest first) so staff
    serve cases in first-come-first-served order. Cases without a recorded
    submission timestamp (pre-migration rows) sort last. Case ID is used as a
    deterministic tie-breaker for equal timestamps.
    """
    from sqlalchemy import nulls_last
    cases = (
        db.query(Case)
        .filter(Case.status.in_([CaseStatus.submitted, CaseStatus.in_review]))
        .order_by(nulls_last(Case.submitted_at.asc()), Case.id.asc())
        .all()
    )
    return [_case_response(c) for c in cases]


@router.get("/{case_id}", response_model=CaseResponse)
def get_case(
    case_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> CaseResponse:
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")
    if case.user_id != current_user.id and current_user.role.value not in ("staff", "admin"):
        raise HTTPException(status_code=403, detail="Access denied")
    return _case_response(case)


# ---------------------------------------------------------------------------
# Customer: submit a case for staff review
# ---------------------------------------------------------------------------

@router.post("/{case_id}/submit", response_model=CaseResponse)
def submit_case(
    case_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> CaseResponse:
    """
    Transition a case from draft → submitted.
    Only the case owner may submit; case must be in draft status.
    This is a simulated submission — no real government system is contacted.
    """
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")
    if case.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied")
    if case.status != CaseStatus.draft:
        raise HTTPException(
            status_code=400,
            detail=f"Case cannot be submitted from status '{case.status.value}'. Only draft cases may be submitted.",
        )

    from datetime import datetime, timezone as _tz
    case.status = CaseStatus.submitted
    case.submitted_at = datetime.now(_tz.utc).replace(tzinfo=None)
    db.add(Notification(
        user_id=current_user.id,
        title="Case submitted for review",
        body=(
            "Your registration case has been submitted and is awaiting staff review. "
            "This is a simulated submission — not an official SCDMV filing."
        ),
        notification_type="info",
        entity_id=case_id,
    ))
    db.commit()
    db.refresh(case)
    return _case_response(case)


# ---------------------------------------------------------------------------
# Customer: resubmit a previously rejected case
# ---------------------------------------------------------------------------

@router.post("/{case_id}/resubmit", response_model=CaseResponse)
def resubmit_case(
    case_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> CaseResponse:
    """
    Transition a case from rejected → submitted.

    Only the case owner may resubmit. The case must be in 'rejected' status.

    Readiness check: every required checklist item that is still 'missing'
    blocks resubmission. Items already uploaded, reviewed, needs_replacement,
    or waived are not blocking. This prevents a customer from resubmitting
    without addressing the gaps staff identified.

    Staff document approval is NOT required to resubmit — the customer is
    asking staff to review again, not claiming the documents are already
    approved.

    The prior rejection notes are preserved on the case row so staff can see
    them during re-review. They are cleared when staff open the new review.
    """
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")
    if case.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied")
    if case.status != CaseStatus.rejected:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Case cannot be resubmitted from status '{case.status.value}'. "
                "Only rejected cases may be resubmitted."
            ),
        )

    # Readiness check: required items still missing block resubmission.
    missing_items = (
        db.query(ChecklistItem)
        .filter(
            ChecklistItem.case_id == case_id,
            ChecklistItem.is_required == True,  # noqa: E712
            ChecklistItem.status == ChecklistItemStatus.missing,
        )
        .all()
    )
    if missing_items:
        raise HTTPException(
            status_code=422,
            detail={
                "message": (
                    f"Cannot resubmit: {len(missing_items)} required item(s) are still missing. "
                    "Please upload the required documents before resubmitting."
                ),
                "missing_items": [
                    {"requirement_key": item.requirement_key, "label": item.label}
                    for item in missing_items
                ],
            },
        )

    from datetime import datetime, timezone as _tz
    case.status = CaseStatus.submitted
    # Preserve the original submission timestamp — resubmission must not reset
    # the case's position in the first-come-first-served queue.
    if case.submitted_at is None:
        case.submitted_at = datetime.now(_tz.utc).replace(tzinfo=None)
    db.add(Notification(
        user_id=current_user.id,
        title="Case resubmitted for review",
        body=(
            "Your registration case has been resubmitted and is awaiting staff review. "
            "This is a simulated submission — not an official SCDMV filing."
        ),
        notification_type="info",
        entity_id=case_id,
    ))
    db.commit()
    db.refresh(case)
    return _case_response(case)


# ---------------------------------------------------------------------------
# Staff: advance or change case status
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Case approval gate helper
# ---------------------------------------------------------------------------

class _BlockingDocument:
    def __init__(self, checklist_item_id: str | None, label: str) -> None:
        self.checklist_item_id = checklist_item_id
        self.label = label


def _check_approval_gate(case: Case, db: Session) -> list[_BlockingDocument]:
    """
    Return a list of blocking document descriptors.

    Rules:
    - Every Document linked to this case must have status == "reviewed", UNLESS
      its linked ChecklistItem has status == "waived".
    - Documents with no checklist_item_id are checked unconditionally.
    - An empty return list means the gate passes.
    """
    docs = (
        db.query(Document)
        .filter(Document.case_id == case.id)
        .all()
    )
    blocking: list[_BlockingDocument] = []
    for doc in docs:
        if doc.status == DocumentStatus.reviewed:
            continue  # approved — not a blocker

        # Check if the linked checklist item is waived
        if doc.checklist_item_id:
            from app.models.models import ChecklistItem
            item = db.get(ChecklistItem, doc.checklist_item_id)
            if item and item.status == ChecklistItemStatus.waived:
                continue  # waived — not a blocker

        # Document is uploaded_pending or needs_replacement — it blocks approval
        label = doc.original_filename
        if doc.checklist_item_id:
            from app.models.models import ChecklistItem
            item = db.get(ChecklistItem, doc.checklist_item_id)
            if item:
                label = item.label
        blocking.append(_BlockingDocument(
            checklist_item_id=doc.checklist_item_id,
            label=label,
        ))
    return blocking


_STAFF_ALLOWED_TRANSITIONS: dict[CaseStatus, set[CaseStatus]] = {
    CaseStatus.submitted: {CaseStatus.in_review},
    CaseStatus.in_review: {CaseStatus.approved, CaseStatus.rejected},
    CaseStatus.rejected:  {CaseStatus.in_review},   # re-open after customer corrects
}

_STATUS_NOTIFICATIONS: dict[CaseStatus, tuple[str, str]] = {
    CaseStatus.in_review: (
        "Your case is under review",
        "A staff member has started reviewing your registration case.",
    ),
    CaseStatus.approved: (
        "Case approved — preparation complete",
        (
            "Your registration preparation has been reviewed and approved. "
            "This is a demo approval only — bring your documents to the Rock Hill SCDMV office "
            "to complete the official registration."
        ),
    ),
    CaseStatus.rejected: (
        "Case returned — action required",
        (
            "Your registration case has been returned by staff. "
            "Please review the staff notes, correct any issues, and resubmit."
        ),
    ),
}


class CaseStatusUpdateRequest(BaseModel):
    status: str
    staff_notes: str | None = None


@router.patch("/{case_id}/status", response_model=CaseResponse)
def update_case_status(
    case_id: str,
    payload: CaseStatusUpdateRequest,
    db: Session = Depends(get_db),
    staff_user: User = Depends(require_staff),
) -> CaseResponse:
    """
    Staff-only: transition a case through the review lifecycle.
    Allowed transitions:
      submitted  → in_review
      in_review  → approved | rejected
      rejected   → in_review  (re-open)
    """
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")

    try:
        new_status = CaseStatus(payload.status)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Unknown status '{payload.status}'")

    allowed = _STAFF_ALLOWED_TRANSITIONS.get(case.status, set())
    if new_status not in allowed:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Cannot transition from '{case.status.value}' to '{new_status.value}'. "
                f"Allowed: {[s.value for s in allowed] or 'none'}"
            ),
        )

    # Approval gate — only enforced on the in_review → approved transition
    if new_status == CaseStatus.approved:
        blockers = _check_approval_gate(case, db)
        if blockers:
            raise HTTPException(
                status_code=422,
                detail={
                    "message": (
                        f"Cannot approve: {len(blockers)} document(s) have not been "
                        "individually approved or waived by staff."
                    ),
                    "blocking_documents": [
                        {"checklist_item_id": b.checklist_item_id, "label": b.label}
                        for b in blockers
                    ],
                },
            )

    case.status = new_status

    # Persist staff notes on the Case row so they are always retrievable via
    # the cases API. Clear them when the case is re-opened for review so the
    # customer doesn't see stale notes from an earlier rejection.
    if payload.staff_notes:
        case.staff_notes = payload.staff_notes
    elif new_status == CaseStatus.in_review:
        case.staff_notes = None  # re-opened — wipe previous rejection notes

    # Notify the case owner
    notif_title, notif_body = _STATUS_NOTIFICATIONS.get(
        new_status,
        ("Case status updated", f"Your case status changed to {new_status.value}."),
    )
    if payload.staff_notes:
        notif_body = f"{notif_body}\n\nStaff notes: {payload.staff_notes}"
    db.add(Notification(
        user_id=case.user_id,
        title=notif_title,
        body=notif_body,
        notification_type="info" if new_status == CaseStatus.in_review else (
            "success" if new_status == CaseStatus.approved else "warning"
        ),
        entity_id=case_id,
    ))

    db.commit()
    db.refresh(case)
    return _case_response(case)
