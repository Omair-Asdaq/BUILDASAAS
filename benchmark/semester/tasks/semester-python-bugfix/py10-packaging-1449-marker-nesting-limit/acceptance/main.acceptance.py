"""Acceptance for packaging issue #1449.

Deeply nested marker groups must be reported as `InvalidMarker`, never as `RecursionError`;
the documented nesting limit itself must still parse.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from packaging.markers import InvalidMarker, Marker  # noqa: E402


def nested(depth: int) -> str:
    return "(" * depth + 'python_version >= "3"' + ")" * depth


class Issue1449(unittest.TestCase):
    def test_deep_nesting_is_invalid_not_a_recursion_error(self) -> None:
        for depth in (201, 10_000):
            with self.subTest(depth=depth):
                try:
                    Marker(nested(depth))
                except InvalidMarker:
                    continue
                except RecursionError:
                    self.fail(f"{depth} nested groups raised RecursionError instead of InvalidMarker")
                else:
                    self.fail(f"{depth} nested groups were accepted instead of raising InvalidMarker")

    def test_the_limit_itself_still_parses(self) -> None:
        self.assertEqual(Marker(nested(200)), Marker('python_version >= "3"'))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
