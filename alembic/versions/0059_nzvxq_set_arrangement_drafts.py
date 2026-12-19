"""set_arrangement_drafts

Revision ID: 0059_nzvxq
Revises: 0058_xuokk
Create Date: 2026-12-19 20:01:33.982956

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0059_nzvxq'
down_revision: Union[str, Sequence[str], None] = '0058_xuokk'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "set_arrangement_drafts",
        sa.Column("set_id", sa.Integer(), sa.ForeignKey("sets.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token", sa.String(36), nullable=False),
        sa.Column("document", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("set_arrangement_drafts")
