"""
Admin router — administrator-only operations.

User management (requires admin role):
  POST   /api/admin/users                   — create a staff account
  GET    /api/admin/users                   — list all staff and admin accounts
  PATCH  /api/admin/users/{user_id}         — activate or deactivate an account

Simulation control (staff or admin):
  POST   /api/admin/simulate/{location_id}  — run a day simulation for a location
  GET    /api/admin/locations               — list demo locations (for the UI)

Security notes:
  - Public registration (/api/auth/register) always creates customer accounts.
  - Only administrators may create staff accounts via this router.
  - Staff cannot create any accounts or elevate roles.
  - Deactivation immediately affects subsequent protected requests (get_current_user
    checks is_active on every call).
  - All account changes are recorded in audit_events.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.models import AuditEvent, Location, User, UserRole
from app.services.auth_service import hash_password
from app.services.deps import require_admin, require_staff
from app.services.queue_simulator import DEFAULT_PARAMS, run_simulation

router = APIRouter()


# ---------------------------------------------------------------------------
# Shared schemas
# ---------------------------------------------------------------------------

class LocationResponse(BaseModel):
    id: str
    name: str
    city: str
    is_demo: bool

    model_config = {"from_attributes": True}


class AdminUserResponse(BaseModel):
    id: str
    email: str
    full_name: str
    role: str
    is_active: bool
    created_at: str | None

    model_config = {"from_attributes": True}


# ---------------------------------------------------------------------------
# Admin: staff account management
# ---------------------------------------------------------------------------

class CreateStaffRequest(BaseModel):
    email: EmailStr
    full_name: str
    password: str
    role: str = "staff"   # accepted values: "staff" only (admin cannot self-create another admin)


@router.post("/users", response_model=AdminUserResponse, status_code=201)
def create_staff_account(
    payload: CreateStaffRequest,
    request: Request,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_admin),
) -> AdminUserResponse:
    """
    Create a staff account.  Only administrators may call this endpoint.
    The role field may only be "staff" — administrators cannot create other
    administrator accounts through this endpoint to limit privilege escalation.
    """
    if payload.role not in ("staff",):
        raise HTTPException(
            status_code=400,
            detail="Only 'staff' role may be assigned here. "
                   "Contact a system operator to provision additional administrators.",
        )

    if db.query(User).filter(User.email == payload.email).first():
        raise HTTPException(status_code=400, detail="Email already registered")

    new_user = User(
        email=payload.email,
        full_name=payload.full_name,
        hashed_password=hash_password(payload.password),
        role=UserRole.staff,
        is_active=True,
    )
    db.add(new_user)
    db.flush()   # get new_user.id before writing the audit event

    db.add(AuditEvent(
        user_id=admin_user.id,
        action="admin.create_staff",
        entity_type="user",
        entity_id=new_user.id,
        payload={
            "email": payload.email,
            "full_name": payload.full_name,
            "role": "staff",
        },
        ip_address=_client_ip(request),
    ))

    db.commit()
    db.refresh(new_user)
    return AdminUserResponse(
        id=new_user.id,
        email=new_user.email,
        full_name=new_user.full_name,
        role=new_user.role.value,
        is_active=new_user.is_active,
        created_at=new_user.created_at.isoformat() if new_user.created_at else None,
    )


@router.get("/users", response_model=list[AdminUserResponse])
def list_staff_accounts(
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_admin),
) -> list[AdminUserResponse]:
    """List all staff and admin accounts (excludes customers)."""
    users = (
        db.query(User)
        .filter(User.role.in_([UserRole.staff, UserRole.admin]))
        .order_by(User.created_at)
        .all()
    )
    return [
        AdminUserResponse(
            id=u.id,
            email=u.email,
            full_name=u.full_name,
            role=u.role.value,
            is_active=u.is_active,
            created_at=u.created_at.isoformat() if u.created_at else None,
        )
        for u in users
    ]


class UpdateStaffRequest(BaseModel):
    is_active: bool


@router.patch("/users/{user_id}", response_model=AdminUserResponse)
def update_staff_account(
    user_id: str,
    payload: UpdateStaffRequest,
    request: Request,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_admin),
) -> AdminUserResponse:
    """
    Activate or deactivate a staff account.
    Deactivation takes effect on the next protected request by that user —
    get_current_user checks is_active on every token decode.
    Administrators may not deactivate themselves.
    """
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.role == UserRole.customer:
        raise HTTPException(status_code=400, detail="This endpoint manages staff accounts only")
    if user.id == admin_user.id and not payload.is_active:
        raise HTTPException(status_code=400, detail="Administrators cannot deactivate their own account")

    old_active = user.is_active
    user.is_active = payload.is_active

    action = "admin.activate_user" if payload.is_active else "admin.deactivate_user"
    db.add(AuditEvent(
        user_id=admin_user.id,
        action=action,
        entity_type="user",
        entity_id=user.id,
        payload={
            "email": user.email,
            "role": user.role.value,
            "previous_is_active": old_active,
            "new_is_active": payload.is_active,
        },
        ip_address=_client_ip(request),
    ))

    db.commit()
    db.refresh(user)
    return AdminUserResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=user.role.value,
        is_active=user.is_active,
        created_at=user.created_at.isoformat() if user.created_at else None,
    )


# ---------------------------------------------------------------------------
# Simulation control — staff or admin
# ---------------------------------------------------------------------------

class SimulateRequest(BaseModel):
    hours: float = DEFAULT_PARAMS["simulation_hours"]
    arrival_rate_per_hour: float = DEFAULT_PARAMS["arrival_rate_per_hour"]
    active_windows: int = DEFAULT_PARAMS["active_windows"]


@router.get("/locations", response_model=list[LocationResponse])
def list_locations(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_staff),
) -> list[LocationResponse]:
    locs = db.query(Location).filter(Location.is_active.is_(True)).all()
    return [LocationResponse.model_validate(l) for l in locs]


@router.post("/simulate/{location_id}")
def trigger_simulation(
    location_id: str,
    payload: SimulateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_staff),
) -> dict:
    loc = db.get(Location, location_id)
    if not loc:
        raise HTTPException(status_code=404, detail="Location not found")
    if not loc.is_demo:
        raise HTTPException(status_code=403, detail="Simulation only allowed on demo locations")

    params = {
        "simulation_hours": payload.hours,
        "arrival_rate_per_hour": payload.arrival_rate_per_hour,
        "active_windows": payload.active_windows,
    }
    summary = run_simulation(
        db=db,
        location_id=location_id,
        staff_user_id=current_user.id,
        params=params,
    )
    return {"ok": True, "summary": summary}


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    if request.client:
        return request.client.host
    return None
