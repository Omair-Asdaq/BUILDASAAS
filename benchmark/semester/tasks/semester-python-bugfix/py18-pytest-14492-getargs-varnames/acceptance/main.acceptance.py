"""Acceptance for pytest issue #14492.

`Code.getargs(var=True)` must return the declared arguments only. The bit flags `CO_VARARGS` and
`CO_VARKEYWORDS` are masks, not counts: adding them directly pulls local variables into the argument
list. Keyword-only arguments must be included in their declared position.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from pytest_code import Code  # noqa: E402


def f5(x, *y, **z):
    a1 = a2 = a3 = a4 = a5 = a6 = 1  # noqa: F841
    return (x, y, z, a1, a2, a3, a4, a5, a6)


def f6(x, *y, kw=1, **z):
    a1 = a2 = a3 = a4 = a5 = a6 = 1  # noqa: F841
    return (x, y, kw, z, a1, a2, a3, a4, a5, a6)


class Issue14492(unittest.TestCase):
    def test_varargs_and_varkw_are_one_slot_each(self) -> None:
        f5(1, 2, 3, z=4)
        self.assertEqual(Code(f5.__code__).getargs(var=True), ("x", "y", "z"))

    def test_keyword_only_argument_is_kept(self) -> None:
        f6(1, 2, kw=3, z=4)
        self.assertEqual(Code(f6.__code__).getargs(var=True), ("x", "kw", "y", "z"))

    def test_positional_only_names_are_unchanged(self) -> None:
        def plain(a, b):
            local = a
            return b, local

        self.assertEqual(Code(plain.__code__).getargs(), ("a", "b"))
        self.assertEqual(Code(plain.__code__).getargs(var=True), ("a", "b"))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
