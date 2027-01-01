"""upgrade mixer channel defaults to industrial paste barrels (30cc CH1 + 5x 10cc)

Revision ID: e5b8c23d10a7
Revises: d4f9a31c2e81
Create Date: 2027-01-01 10:20:00.000000

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'e5b8c23d10a7'
down_revision: Union[str, Sequence[str], None] = 'd4f9a31c2e81'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade uncalibrated medical syringe defaults to industrial EFD paste barrels."""
    op.execute(
        """
        UPDATE mixer_channels
        SET syringe_capacity_ml = 30.0,
            barrel_inner_diameter_mm = 22.48,
            max_stroke_mm = 75.6,
            ml_per_mm = 0.3969
        WHERE position = 1
          AND abs(syringe_capacity_ml - 20.0) < 0.05
          AND abs(barrel_inner_diameter_mm - 19.1) < 0.05
        """
    )
    op.execute(
        """
        UPDATE mixer_channels
        SET barrel_inner_diameter_mm = 15.75,
            max_stroke_mm = 51.5,
            ml_per_mm = 0.1948
        WHERE position >= 2
          AND abs(syringe_capacity_ml - 10.0) < 0.05
          AND abs(barrel_inner_diameter_mm - 14.5) < 0.05
        """
    )
    op.execute(
        """
        UPDATE mixer_channels
        SET prime_mm = 0.45
        WHERE abs(prime_mm - 0.8) < 0.01
        """
    )
    op.execute(
        """
        UPDATE mixer_channels
        SET retract_mm = 0.45
        WHERE abs(retract_mm - 0.8) < 0.01
        """
    )


def downgrade() -> None:
    """Revert unmodified industrial barrel defaults back to medical syringe defaults."""
    op.execute(
        """
        UPDATE mixer_channels
        SET syringe_capacity_ml = 20.0,
            barrel_inner_diameter_mm = 19.1,
            max_stroke_mm = 70.0,
            ml_per_mm = 0.2865
        WHERE position = 1
          AND abs(syringe_capacity_ml - 30.0) < 0.05
          AND abs(barrel_inner_diameter_mm - 22.48) < 0.05
        """
    )
    op.execute(
        """
        UPDATE mixer_channels
        SET barrel_inner_diameter_mm = 14.5,
            max_stroke_mm = 60.5,
            ml_per_mm = 0.1651
        WHERE position >= 2
          AND abs(syringe_capacity_ml - 10.0) < 0.05
          AND abs(barrel_inner_diameter_mm - 15.75) < 0.05
        """
    )
    op.execute(
        """
        UPDATE mixer_channels
        SET prime_mm = 0.8
        WHERE abs(prime_mm - 0.45) < 0.01
        """
    )
    op.execute(
        """
        UPDATE mixer_channels
        SET retract_mm = 0.8
        WHERE abs(retract_mm - 0.45) < 0.01
        """
    )
