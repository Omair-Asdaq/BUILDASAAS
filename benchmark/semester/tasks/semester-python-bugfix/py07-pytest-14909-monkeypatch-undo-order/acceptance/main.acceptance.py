"""Acceptance for pytest issue #14909.

A failed `setitem`, `delitem` or `delattr` must leave the undo stack empty; a successful
sequence must still undo in the right order.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from monkeypatch import MonkeyPatch  # noqa: E402


class ExplodingSetItem(dict):
    def __setitem__(self, key, value):
        raise RuntimeError("setitem failed")


class ExplodingDelItem(dict):
    def __delitem__(self, key):
        raise RuntimeError("delitem failed")


class ExplodingDelAttr:
    value = 1

    def __delattr__(self, name):
        raise RuntimeError("delattr failed")


class Issue14909(unittest.TestCase):
    def test_setitem_failure_records_no_undo_entry(self) -> None:
        patch = MonkeyPatch()
        target = ExplodingSetItem()
        self.assertRaises(RuntimeError, patch.setitem, target, "x", 1)
        self.assertEqual(patch._setitem, [])

    def test_delitem_failure_records_no_undo_entry(self) -> None:
        patch = MonkeyPatch()
        target = ExplodingDelItem({"x": 1})
        self.assertRaises(RuntimeError, patch.delitem, target, "x")
        self.assertEqual(patch._setitem, [])

    def test_delattr_failure_records_no_undo_entry(self) -> None:
        patch = MonkeyPatch()
        target = ExplodingDelAttr()
        self.assertRaises(RuntimeError, patch.delattr, target, "value")
        self.assertEqual(patch._setattr, [])

    def test_successful_operations_still_undo(self) -> None:
        patch = MonkeyPatch()
        target = {"x": 1}
        patch.setitem(target, "x", 2)
        patch.delitem(target, "x")
        patch.undo()
        self.assertEqual(target, {"x": 1})


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
