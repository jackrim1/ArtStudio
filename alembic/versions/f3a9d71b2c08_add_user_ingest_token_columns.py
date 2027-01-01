"""add ingest token columns to users table

Revision ID: f3a9d71b2c08
Revises: e5b8c23d10a7
Create Date: 2027-01-01 17:40:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'f3a9d71b2c08'
down_revision: Union[str, Sequence[str], None] = 'e5b8c23d10a7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add nullable personal quick-ingest token columns on users."""
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.add_column(sa.Column('ingest_token_hash', sa.String(length=128), nullable=True))
        batch_op.add_column(sa.Column('ingest_token_prefix', sa.String(length=24), nullable=True))
        batch_op.add_column(sa.Column('ingest_created_at', sa.DateTime(timezone=True), nullable=True))
        batch_op.create_index('ix_users_ingest_token_hash', ['ingest_token_hash'], unique=True)


def downgrade() -> None:
    """Remove quick-ingest token columns from users."""
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.drop_index('ix_users_ingest_token_hash')
        batch_op.drop_column('ingest_created_at')
        batch_op.drop_column('ingest_token_prefix')
        batch_op.drop_column('ingest_token_hash')
