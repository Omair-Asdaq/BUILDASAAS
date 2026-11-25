"""Acceptance for pydantic issue #14093.

A deep copy of a self-referential model must preserve the cycle: the copy's child, extra value and
private value that pointed at the original must point at the copy. The same holds for
``model_copy(deep=True)`` and for the selective ``update=`` path, which shares one memo.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from deepcopy_model import Model  # noqa: E402


def node():
    original = Model()
    original.child = original
    original.__pydantic_extra__ = {"extra_child": original}
    original.__pydantic_private__ = {"_private": original}
    return original


class Issue14093(unittest.TestCase):
    def assert_cycle(self, copied, original) -> None:
        self.assertIsNot(copied, original)
        self.assertIs(copied.child, copied)
        self.assertIs(copied.__pydantic_extra__["extra_child"], copied)
        self.assertIs(copied.__pydantic_private__["_private"], copied)

    def test_deepcopy_preserves_the_cycle(self) -> None:
        original = node()
        try:
            copied = deepcopy(original)
        except RecursionError:
            self.fail("deepcopy of a self-referential model raised RecursionError")
        self.assert_cycle(copied, original)

    def test_model_copy_deep_preserves_the_cycle(self) -> None:
        original = node()
        try:
            copied = original.model_copy(deep=True)
        except RecursionError:
            self.fail("model_copy(deep=True) of a self-referential model raised RecursionError")
        self.assert_cycle(copied, original)

    def test_model_copy_deep_with_update_shares_one_memo(self) -> None:
        original = node()
        try:
            copied = original.model_copy(deep=True, update={"extra_child": None})
        except RecursionError:
            self.fail("model_copy(deep=True, update=...) of a self-referential model raised RecursionError")
        self.assertIsNot(copied, original)
        self.assertIs(copied.child, copied)
        self.assertIsNone(copied.__pydantic_extra__["extra_child"])
        self.assertIs(copied.__pydantic_private__["_private"], copied)

    def test_mutually_referential_models(self) -> None:
        a = Model()
        b = Model()
        a.child = b
        b.child = a
        try:
            copied = deepcopy(a)
        except RecursionError:
            self.fail("deepcopy of mutually referential models raised RecursionError")
        self.assertIsNot(copied.child, b)
        self.assertIs(copied.child.child, copied)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
