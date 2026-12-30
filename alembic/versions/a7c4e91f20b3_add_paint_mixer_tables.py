"""add paint mixer tables

Revision ID: a7c4e91f20b3
Revises: 3d1e175ff4ef
Create Date: 2026-12-30 16:15:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a7c4e91f20b3'
down_revision: Union[str, Sequence[str], None] = '3d1e175ff4ef'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'mixer_configs',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('adapter_type', sa.String(length=32), nullable=False),
        sa.Column('shed_endpoint_url', sa.String(length=300), nullable=False),
        sa.Column('agent_token_hash', sa.String(length=128), nullable=True),
        sa.Column('agent_token_prefix', sa.String(length=24), nullable=True),
        sa.Column('shed_armed_state', sa.String(length=32), nullable=False),
        sa.Column('shed_armed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('agent_last_seen_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('camera_snapshot_url', sa.String(length=500), nullable=True),
        sa.Column('uncapped_warn_hours', sa.Integer(), nullable=False),
        sa.Column('min_dispensable_ml', sa.Float(), nullable=False),
        sa.Column('sparsity_weight', sa.Float(), nullable=False),
        sa.Column('saunderson_k1', sa.Float(), nullable=False),
        sa.Column('saunderson_k2', sa.Float(), nullable=False),
        sa.Column('dispense_mode', sa.String(length=32), nullable=False),
        sa.Column('simulator_json', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('mixer_configs', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_mixer_configs_agent_token_hash'), ['agent_token_hash'], unique=False)
        batch_op.create_index(batch_op.f('ix_mixer_configs_user_id'), ['user_id'], unique=True)

    op.create_table(
        'mixer_pigments',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=120), nullable=False),
        sa.Column('brand', sa.String(length=120), nullable=False),
        sa.Column('colour_index', sa.String(length=32), nullable=True),
        sa.Column('display_hex', sa.String(length=16), nullable=False),
        sa.Column('density_g_per_ml', sa.Float(), nullable=False),
        sa.Column('tinting_strength', sa.Float(), nullable=False),
        sa.Column('wavelengths_json', sa.JSON(), nullable=False),
        sa.Column('k_spectrum_json', sa.JSON(), nullable=False),
        sa.Column('s_spectrum_json', sa.JSON(), nullable=False),
        sa.Column('calibration_version', sa.Integer(), nullable=False),
        sa.Column('metadata_json', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('mixer_pigments', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_mixer_pigments_user_id'), ['user_id'], unique=False)

    op.create_table(
        'mixer_channels',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('label', sa.String(length=16), nullable=False),
        sa.Column('driver_axis_key', sa.String(length=16), nullable=False),
        sa.Column('enabled', sa.Boolean(), nullable=False),
        sa.Column('pigment_id', sa.Integer(), nullable=True),
        sa.Column('syringe_capacity_ml', sa.Float(), nullable=False),
        sa.Column('barrel_inner_diameter_mm', sa.Float(), nullable=False),
        sa.Column('tip_gauge', sa.String(length=32), nullable=False),
        sa.Column('max_stroke_mm', sa.Float(), nullable=False),
        sa.Column('ml_per_mm', sa.Float(), nullable=False),
        sa.Column('current_position_mm', sa.Float(), nullable=False),
        sa.Column('primed_origin_mm', sa.Float(), nullable=False),
        sa.Column('prime_mm', sa.Float(), nullable=False),
        sa.Column('extrude_mm_s', sa.Float(), nullable=False),
        sa.Column('dwell_ms', sa.Integer(), nullable=False),
        sa.Column('retract_mm', sa.Float(), nullable=False),
        sa.Column('retract_mm_s', sa.Float(), nullable=False),
        sa.Column('simulator_json', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['pigment_id'], ['mixer_pigments.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('user_id', 'position', name='uq_mixer_channel_user_pos'),
    )
    with op.batch_alter_table('mixer_channels', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_mixer_channels_user_id'), ['user_id'], unique=False)

    op.create_table(
        'mixer_sessions',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=200), nullable=True),
        sa.Column('starred', sa.Boolean(), nullable=False),
        sa.Column('target_hex', sa.String(length=16), nullable=False),
        sa.Column('illuminant', sa.String(length=8), nullable=False),
        sa.Column('requested_volume_ml', sa.Float(), nullable=False),
        sa.Column('predicted_hex', sa.String(length=16), nullable=False),
        sa.Column('predicted_lab_json', sa.JSON(), nullable=False),
        sa.Column('predicted_delta_e00', sa.Float(), nullable=False),
        sa.Column('out_of_gamut', sa.Boolean(), nullable=False),
        sa.Column('gamut_note', sa.String(length=400), nullable=True),
        sa.Column('quantum_warning', sa.String(length=400), nullable=True),
        sa.Column('recommended_min_batch_ml', sa.Float(), nullable=True),
        sa.Column('dispense_mode', sa.String(length=32), nullable=False),
        sa.Column('status', sa.String(length=32), nullable=False),
        sa.Column('fault_message', sa.String(length=400), nullable=True),
        sa.Column('items_json', sa.JSON(), nullable=False),
        sa.Column('observed_feedback_json', sa.JSON(), nullable=False),
        sa.Column('dispensed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('mixer_sessions', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_mixer_sessions_status'), ['status'], unique=False)
        batch_op.create_index(batch_op.f('ix_mixer_sessions_user_id'), ['user_id'], unique=False)

    op.create_table(
        'mixer_calibrations',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('kind', sa.String(length=32), nullable=False),
        sa.Column('pigment_id', sa.Integer(), nullable=True),
        sa.Column('channel_id', sa.Integer(), nullable=True),
        sa.Column('notes', sa.String(length=400), nullable=True),
        sa.Column('input_json', sa.JSON(), nullable=False),
        sa.Column('previous_json', sa.JSON(), nullable=False),
        sa.Column('applied_json', sa.JSON(), nullable=False),
        sa.Column('rolled_back_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('applied_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['channel_id'], ['mixer_channels.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['pigment_id'], ['mixer_pigments.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('mixer_calibrations', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_mixer_calibrations_kind'), ['kind'], unique=False)
        batch_op.create_index(batch_op.f('ix_mixer_calibrations_user_id'), ['user_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('mixer_calibrations')
    op.drop_table('mixer_sessions')
    op.drop_table('mixer_channels')
    op.drop_table('mixer_pigments')
    op.drop_table('mixer_configs')
