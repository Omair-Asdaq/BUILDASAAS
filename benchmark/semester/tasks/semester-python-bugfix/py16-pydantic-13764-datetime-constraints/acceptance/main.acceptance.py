"""Acceptance for pydantic issue #13764.

`multiple_of` is not a constraint the date/time/datetime/timedelta schemas accept; the pairing table
must not advertise it for them, or the pipeline API advertises a constraint that later fails. The
ordering inequalities are still valid for those types.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from known_metadata import CONSTRAINTS_TO_ALLOWED_SCHEMAS  # noqa: E402

DATETIME_TYPES = {"date", "time", "datetime", "timedelta"}


class Issue13764(unittest.TestCase):
    def test_multiple_of_is_not_advertised_for_datetime_types(self) -> None:
        allowed = CONSTRAINTS_TO_ALLOWED_SCHEMAS["multiple_of"]
        self.assertEqual(allowed & DATETIME_TYPES, set())

    def test_multiple_of_is_still_advertised_for_numbers(self) -> None:
        allowed = CONSTRAINTS_TO_ALLOWED_SCHEMAS["multiple_of"]
        self.assertIn("int", allowed)
        self.assertIn("float", allowed)

    def test_ordering_inequalities_remain_valid_for_datetime_types(self) -> None:
        for constraint in ("gt", "ge", "lt", "le"):
            self.assertEqual(
                CONSTRAINTS_TO_ALLOWED_SCHEMAS[constraint] & DATETIME_TYPES,
                DATETIME_TYPES,
                constraint,
            )


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
