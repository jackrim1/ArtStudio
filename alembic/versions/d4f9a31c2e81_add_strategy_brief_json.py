"""add strategy_brief_json to painting_layer_plans

Revision ID: d4f9a31c2e81
Revises: c8e2b41a9f04
Create Date: 2026-12-31 11:32:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd4f9a31c2e81'
down_revision: Union[str, Sequence[str], None] = 'c8e2b41a9f04'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add nullable strategy_brief_json column for Phase 0 painting-specific rules."""
    with op.batch_alter_table('painting_layer_plans', schema=None) as batch_op:
        batch_op.add_column(sa.Column('strategy_brief_json', sa.JSON(), nullable=True))


def downgrade() -> None:
    """Drop strategy_brief_json column."""
    with op.batch_alter_table('painting_layer_plans', schema=None) as batch_op:
        batch_op.drop_column('strategy_brief_json')
