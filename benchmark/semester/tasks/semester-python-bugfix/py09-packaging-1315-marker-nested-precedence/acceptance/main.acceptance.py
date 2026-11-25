"""Acceptance for packaging issue #1315.

The upstream regression: `str(Marker(...))` must preserve a nested group's parentheses so
that reparsing the string evaluates the same as the original marker.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from packaging.markers import Marker  # noqa: E402


class Issue1315(unittest.TestCase):
    def test_str_preserves_nested_group_precedence(self) -> None:
        marker = Marker(
            'python_version < "3.10" and '
            '((sys_platform == "linux" or sys_platform == "darwin"))'
        )
        reparsed = Marker(str(marker))
        for env in (
            {"python_version": "3.12", "sys_platform": "darwin"},
            {"python_version": "3.12", "sys_platform": "linux"},
            {"python_version": "3.9", "sys_platform": "darwin"},
        ):
            with self.subTest(env=env):
                self.assertEqual(reparsed.evaluate(env), marker.evaluate(env))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
