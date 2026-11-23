"""Add staff_notes column to cases table.

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-23

Adds the staff_notes TEXT column introduced when the per-case rejection-notes
feature was implemented. The column is nullable; existing rows default to NULL.

Applied to the running database directly via:
  ALTER TABLE cases ADD COLUMN IF NOT EXISTS staff_notes TEXT;
This migration file tracks that change for future database recreations.
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "cases",
        sa.Column("staff_notes", sa.Text, nullable=True),
    )


def downgrade() -> None:
    op.drop_column("cases", "staff_notes")
