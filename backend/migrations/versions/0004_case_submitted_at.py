"""Add submitted_at column to cases table.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-23

Adds a nullable TIMESTAMP column that is set when the customer submits
(POST /submit) or resubmits (POST /resubmit) a case. Null for cases created
before this column was introduced — the UI shows "Not recorded" in that case.

Applied to the running database directly via:
  ALTER TABLE cases ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP;
This migration file tracks that change for future database recreations.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "cases",
        sa.Column("submitted_at", sa.DateTime, nullable=True),
    )


def downgrade() -> None:
    op.drop_column("cases", "submitted_at")
