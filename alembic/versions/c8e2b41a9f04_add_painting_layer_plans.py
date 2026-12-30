"""add painting layer plans table

Revision ID: c8e2b41a9f04
Revises: a7c4e91f20b3
Create Date: 2026-12-30 19:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c8e2b41a9f04'
down_revision: Union[str, Sequence[str], None] = 'a7c4e91f20b3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'painting_layer_plans',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('artwork_id', sa.Integer(), nullable=False),
        sa.Column('title', sa.String(length=200), nullable=False),
        sa.Column('quality_tier', sa.String(length=32), nullable=False),
        sa.Column('status', sa.String(length=32), nullable=False),
        sa.Column('artist_summary', sa.String(length=2000), nullable=False),
        sa.Column('ground_json', sa.JSON(), nullable=False),
        sa.Column('stages_json', sa.JSON(), nullable=False),
        sa.Column('error_message', sa.String(length=500), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['artwork_id'], ['artworks.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('painting_layer_plans', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_painting_layer_plans_artwork_id'), ['artwork_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_painting_layer_plans_status'), ['status'], unique=False)
        batch_op.create_index(batch_op.f('ix_painting_layer_plans_user_id'), ['user_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('painting_layer_plans', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_painting_layer_plans_user_id'))
        batch_op.drop_index(batch_op.f('ix_painting_layer_plans_status'))
        batch_op.drop_index(batch_op.f('ix_painting_layer_plans_artwork_id'))

    op.drop_table('painting_layer_plans')
