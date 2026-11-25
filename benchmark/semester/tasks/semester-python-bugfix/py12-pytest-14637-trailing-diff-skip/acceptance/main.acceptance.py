"""Acceptance for pytest issue #14637.

The trailing-skip branch must still run when the first characters differ. The upstream
regression: `callequal("x" + "z"*50, "y" + "z"*50)` must report an identical trailing run and
must not print the 50-character tail.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from compare_text import _diff_text  # noqa: E402


def highlighter(text: str, lexer: str | None = None) -> str:
    return text


class Issue14637(unittest.TestCase):
    def test_trailing_skip_when_the_prefixes_differ(self) -> None:
        left = "x" + "z" * 50
        right = "y" + "z" * 50
        lines = list(_diff_text(left, right, highlighter))
        self.assertTrue(any("identical trailing" in line for line in lines))
        for line in lines:
            self.assertNotIn("z" * 50, line)

    def test_leading_skip_still_works(self) -> None:
        lines = list(_diff_text("a" * 50 + "spam", "a" * 50 + "eggs", highlighter))
        self.assertTrue(any("identical leading" in line for line in lines))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
