"""Add document_review_events table.

Revision ID: 0002
Revises: 0001
Create Date: 2026-01-01 00:00:00.000000

Adds an append-only history table for per-document review decisions.
No existing columns are changed; all existing document records remain
at their current status (uploaded_pending by default).
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "document_review_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "document_id",
            sa.String(36),
            sa.ForeignKey("documents.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column(
            "reviewer_id",
            sa.String(36),
            sa.ForeignKey("users.id"),
            nullable=False,
        ),
        sa.Column(
            "previous_status",
            sa.Enum(
                "uploaded_pending", "reviewed", "needs_replacement",
                name="documentstatus",
                create_type=False,   # enum already exists from migration 0001
            ),
            nullable=False,
        ),
        sa.Column(
            "new_status",
            sa.Enum(
                "uploaded_pending", "reviewed", "needs_replacement",
                name="documentstatus",
                create_type=False,
            ),
            nullable=False,
        ),
        sa.Column("note", sa.Text, nullable=True),
        sa.Column(
            "reviewed_at",
            sa.DateTime,
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "ix_document_review_events_document_id",
        "document_review_events",
        ["document_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_document_review_events_document_id", "document_review_events")
    op.drop_table("document_review_events")
