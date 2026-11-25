"""Acceptance for pydantic issue #13957.

Simulate Python 3.10.0: replace `ForwardRef` with a constructor that rejects `is_class` and
`sys` with `version_info == (3, 10, 0)`. `_type_convert("...")` must not raise TypeError, and
the resulting reference must carry the argument.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

import typing_extra  # noqa: E402


class Python310ForwardRef:
    """The Python 3.10.0 constructor shape: no `is_class` keyword."""

    def __init__(self, arg, *, is_argument: bool = True) -> None:
        self.arg = arg
        self.is_argument = is_argument


class Issue13957(unittest.TestCase):
    def test_python_310_0_does_not_pass_is_class(self) -> None:
        original_sys = typing_extra.sys
        original_forward_ref = typing_extra.ForwardRef
        typing_extra.sys = SimpleNamespace(version_info=(3, 10, 0))
        typing_extra.ForwardRef = Python310ForwardRef
        try:
            try:
                reference = typing_extra._type_convert("SomeType")
            except TypeError as error:
                self.fail(f"ForwardRef on Python 3.10.0 rejected is_class: {error}")
        finally:
            typing_extra.sys = original_sys
            typing_extra.ForwardRef = original_forward_ref
        self.assertEqual(reference.arg, "SomeType")
        self.assertFalse(reference.is_argument)

    def test_none_and_non_strings_are_unchanged(self) -> None:
        self.assertIs(typing_extra._type_convert(None), type(None))
        marker = object()
        self.assertIs(typing_extra._type_convert(marker), marker)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
