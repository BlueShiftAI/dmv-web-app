"""
Documents router: upload, list, delete document files.
Staff-only: review individual documents (approve / request correction).

Endpoints
---------
POST   /{case_id}/documents                      Upload a file
GET    /{case_id}/documents                      List documents (with review state)
DELETE /{case_id}/documents/{doc_id}             Delete a file
PATCH  /{case_id}/documents/{doc_id}/review      Staff: record a review decision
"""
from __future__ import annotations

import mimetypes
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models.models import (
    Case,
    ChecklistItem,
    ChecklistItemStatus,
    Document,
    DocumentReviewEvent,
    DocumentStatus,
    User,
)
from app.services.deps import get_current_user, require_staff

router = APIRouter()

ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp", "application/pdf"}
# Minimal magic-byte signatures
MAGIC_BYTES: dict[bytes, str] = {
    b"\xff\xd8\xff": "image/jpeg",
    b"\x89PNG": "image/png",
    b"RIFF": "image/webp",
    b"%PDF": "application/pdf",
}

# Allowed review status values staff may submit
_REVIEWABLE_STATUSES = {DocumentStatus.reviewed, DocumentStatus.needs_replacement}

# Transitions allowed from each current status
_REVIEW_TRANSITIONS: dict[DocumentStatus, set[DocumentStatus]] = {
    DocumentStatus.uploaded_pending: {DocumentStatus.reviewed, DocumentStatus.needs_replacement},
    DocumentStatus.reviewed:         {DocumentStatus.needs_replacement},
    DocumentStatus.needs_replacement: {DocumentStatus.reviewed},
}


# ---------------------------------------------------------------------------
# Response schemas
# ---------------------------------------------------------------------------

class DocumentResponse(BaseModel):
    id: str
    original_filename: str
    storage_filename: str
    mime_type: str
    size_bytes: int
    status: str
    checklist_item_id: str | None
    created_at: str
    # Review fields (populated after first staff decision)
    reviewed_at: str | None
    # Customer-visible explanation (staff correction note)
    staff_notes: str | None

    model_config = {"from_attributes": True}


def _doc_to_response(d: Document) -> DocumentResponse:
    return DocumentResponse(
        id=d.id,
        original_filename=d.original_filename,
        storage_filename=d.storage_filename,
        mime_type=d.mime_type,
        size_bytes=d.size_bytes,
        status=d.status.value,
        checklist_item_id=d.checklist_item_id,
        created_at=d.created_at.isoformat(),
        reviewed_at=d.reviewed_at.isoformat() if d.reviewed_at else None,
        staff_notes=d.staff_notes,
    )


class DocumentReviewRequest(BaseModel):
    status: str   # "reviewed" or "needs_replacement"
    note: str | None = None   # required when status == needs_replacement


class DocumentReviewResponse(BaseModel):
    document_id: str
    previous_status: str
    new_status: str
    reviewed_by: str
    reviewed_at: str
    note: str | None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _validate_magic(data: bytes, declared_mime: str) -> None:
    for magic, mime in MAGIC_BYTES.items():
        if data.startswith(magic):
            if mime != declared_mime:
                raise HTTPException(status_code=400, detail="File content does not match declared type")
            return
    raise HTTPException(status_code=400, detail="Unrecognised file signature")


def _assert_case_access(case_id: str, current_user: User, db: Session) -> Case:
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")
    if case.user_id != current_user.id and current_user.role.value not in ("staff", "admin"):
        raise HTTPException(status_code=403, detail="Access denied")
    return case


# ---------------------------------------------------------------------------
# Upload
# ---------------------------------------------------------------------------

@router.post("/{case_id}/documents", response_model=DocumentResponse, status_code=201)
async def upload_document(
    case_id: str,
    file: UploadFile = File(...),
    checklist_item_id: str | None = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> DocumentResponse:
    _assert_case_access(case_id, current_user, db)

    if file.content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(status_code=400, detail=f"Unsupported file type: {file.content_type}")

    data = await file.read()
    if len(data) > settings.max_upload_size_bytes:
        raise HTTPException(status_code=413, detail="File too large")

    _validate_magic(data[:8], file.content_type)

    storage_filename = f"{uuid.uuid4()}_{Path(file.filename).name}"
    dest_dir = Path(settings.upload_dir) / case_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / storage_filename

    with open(dest_path, "wb") as f:
        f.write(data)

    doc = Document(
        case_id=case_id,
        checklist_item_id=checklist_item_id,
        original_filename=file.filename,
        storage_filename=storage_filename,
        storage_path=str(dest_path),
        mime_type=file.content_type,
        size_bytes=len(data),
        uploaded_by=current_user.id,
        status=DocumentStatus.uploaded_pending,
    )
    db.add(doc)

    # Update checklist item to uploaded (clears any previous needs_replacement)
    if checklist_item_id:
        item = db.get(ChecklistItem, checklist_item_id)
        if item and item.case_id == case_id:
            item.status = ChecklistItemStatus.uploaded

    db.commit()
    db.refresh(doc)
    return _doc_to_response(doc)


# ---------------------------------------------------------------------------
# List
# ---------------------------------------------------------------------------

@router.get("/{case_id}/documents", response_model=list[DocumentResponse])
def list_documents(
    case_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[DocumentResponse]:
    _assert_case_access(case_id, current_user, db)
    case = db.get(Case, case_id)
    return [_doc_to_response(d) for d in case.documents]


# ---------------------------------------------------------------------------
# Delete
# ---------------------------------------------------------------------------

@router.delete("/{case_id}/documents/{doc_id}", status_code=204, response_class=Response)
def delete_document(
    case_id: str,
    doc_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Response:
    case = _assert_case_access(case_id, current_user, db)

    doc = db.get(Document, doc_id)
    if not doc or doc.case_id != case_id:
        raise HTTPException(status_code=404, detail="Document not found")

    # Remove file from storage
    try:
        os.remove(doc.storage_path)
    except FileNotFoundError:
        pass  # already gone — still clean up DB record

    # Cascade deletes review_events via DB FK (ondelete=CASCADE in migration)
    db.delete(doc)

    # Reset checklist item to missing if no other docs remain for it
    if doc.checklist_item_id:
        item = db.get(ChecklistItem, doc.checklist_item_id)
        if item and item.case_id == case_id:
            remaining = (
                db.query(Document)
                .filter(
                    Document.checklist_item_id == doc.checklist_item_id,
                    Document.id != doc_id,
                )
                .count()
            )
            if remaining == 0:
                item.status = ChecklistItemStatus.missing

    db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Authenticated file serve (staff or owner)
# ---------------------------------------------------------------------------

@router.get("/{case_id}/documents/{doc_id}/file")
def serve_document(
    case_id: str,
    doc_id: str,
    download: bool = Query(False, description="Set true to force Content-Disposition: attachment"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> StreamingResponse:
    """
    Stream the raw file bytes for a single document.

    Access control mirrors the rest of the documents router: the case owner
    and any staff/admin user may access this endpoint. Raw storage_path is
    never exposed in the response.

    Set ?download=true to force a file download instead of inline preview.
    """
    _assert_case_access(case_id, current_user, db)

    doc = db.get(Document, doc_id)
    if not doc or doc.case_id != case_id:
        raise HTTPException(status_code=404, detail="Document not found")

    file_path = Path(doc.storage_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found in storage")

    content_type = doc.mime_type or "application/octet-stream"
    disposition = (
        f'attachment; filename="{doc.original_filename}"'
        if download
        else f'inline; filename="{doc.original_filename}"'
    )

    def _stream():
        with open(file_path, "rb") as f:
            while chunk := f.read(65536):
                yield chunk

    return StreamingResponse(
        _stream(),
        media_type=content_type,
        headers={"Content-Disposition": disposition},
    )


# ---------------------------------------------------------------------------
# Staff: review a document
# ---------------------------------------------------------------------------

@router.patch("/{case_id}/documents/{doc_id}/review", response_model=DocumentReviewResponse)
def review_document(
    case_id: str,
    doc_id: str,
    payload: DocumentReviewRequest,
    db: Session = Depends(get_db),
    reviewer: User = Depends(require_staff),
) -> DocumentReviewResponse:
    """
    Staff-only. Record an approve or correction-request decision on a document.

    Allowed transitions:
      uploaded_pending  → reviewed  (approve)
      uploaded_pending  → needs_replacement  (request correction)
      reviewed          → needs_replacement  (downgrade — with required note)
      needs_replacement → reviewed  (re-approve after customer re-uploads)

    A SELECT FOR UPDATE on the Document row serialises concurrent decisions.
    Both decisions are recorded in document_review_events; the Document's
    current-state columns are updated to the latest decision.
    """
    # Validate the requested status
    try:
        new_status = DocumentStatus(payload.status)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid status '{payload.status}'. Must be 'reviewed' or 'needs_replacement'.",
        )
    if new_status not in _REVIEWABLE_STATUSES:
        raise HTTPException(
            status_code=400,
            detail="Status must be 'reviewed' or 'needs_replacement'.",
        )

    # Note is required when requesting a correction
    if new_status == DocumentStatus.needs_replacement and not (payload.note or "").strip():
        raise HTTPException(
            status_code=422,
            detail="A note explaining the required correction is required when status is 'needs_replacement'.",
        )

    # Verify case access (staff already checked by require_staff)
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")

    # Lock the document row to serialise concurrent reviews
    doc = (
        db.query(Document)
        .filter(Document.id == doc_id, Document.case_id == case_id)
        .with_for_update()
        .first()
    )
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")

    # Validate transition
    allowed = _REVIEW_TRANSITIONS.get(doc.status, set())
    if new_status not in allowed:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Cannot transition document from '{doc.status.value}' to '{new_status.value}'. "
                f"Allowed: {[s.value for s in allowed] or 'none'}"
            ),
        )

    previous_status = doc.status
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    # Append history event
    event = DocumentReviewEvent(
        document_id=doc.id,
        reviewer_id=reviewer.id,
        previous_status=previous_status,
        new_status=new_status,
        note=payload.note,
        reviewed_at=now,
    )
    db.add(event)

    # Update document current-state cache
    doc.status = new_status
    doc.reviewed_by = reviewer.id
    doc.reviewed_at = now
    doc.staff_notes = payload.note   # only the latest note shown to customer

    # Sync checklist item status
    if doc.checklist_item_id:
        item = db.get(ChecklistItem, doc.checklist_item_id)
        if item and item.case_id == case_id:
            if new_status == DocumentStatus.reviewed:
                item.status = ChecklistItemStatus.reviewed
            elif new_status == DocumentStatus.needs_replacement:
                item.status = ChecklistItemStatus.needs_replacement

    db.commit()
    db.refresh(doc)

    return DocumentReviewResponse(
        document_id=doc.id,
        previous_status=previous_status.value,
        new_status=doc.status.value,
        reviewed_by=reviewer.id,
        reviewed_at=doc.reviewed_at.isoformat(),
        note=doc.staff_notes,
    )
