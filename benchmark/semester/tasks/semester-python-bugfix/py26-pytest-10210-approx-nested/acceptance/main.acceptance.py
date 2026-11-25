"""Acceptance for pytest issue #10210, from the merged fix's upstream test (testing/python/approx.py).

`pytest.approx()` accepts nested-like sequences only at the leaves; a genuine nested container must raise
TypeError. The broken guard asked `isinstance(value, type(expected))`, which only catches a container of the
*same* type: a `list` inside a `tuple` (or a `str` inside a `list`, which is a leaf) was classified by the
wrong rule. The string classes are exactly-comparable leaves and must not be refused.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from approx import ApproxSequenceLike  # noqa: E402


def approx_sequence(expected):
    return ApproxSequenceLike(expected, rel=None, abs=None, nan_ok=False)


class Issue10210(unittest.TestCase):
    def test_a_list_inside_a_tuple_raises(self) -> None:
        try:
            approx_sequence(((1, 2), [3, 4]))
        except TypeError as error:
            self.assertIn("does not support nested data structures", str(error))
        else:
            self.fail("a nested list inside a tuple was accepted instead of raising TypeError")

    def test_a_dict_inside_a_list_raises(self) -> None:
        try:
            approx_sequence([{"a": 1}])
        except TypeError as error:
            self.assertIn("does not support nested data structures", str(error))
        else:
            self.fail("a nested dict inside a list was accepted instead of raising TypeError")

    def test_a_set_inside_a_list_raises(self) -> None:
        try:
            approx_sequence([{1, 2}])
        except TypeError as error:
            self.assertIn("does not support nested data structures", str(error))
        else:
            self.fail("a nested set inside a list was accepted instead of raising TypeError")

    def test_exactly_comparable_leaves_are_not_refused(self) -> None:
        # str, bytes and bytearray are collections but compare exactly; they are leaves, not nesting.
        approx = approx_sequence(["three", b"four", bytearray(b"five")])
        self.assertEqual(list(approx.expected), ["three", b"four", bytearray(b"five")])

    def test_flat_scalars_are_accepted(self) -> None:
        approx = approx_sequence([1, 2.5, None, 3])
        self.assertEqual(list(approx.expected), [1, 2.5, None, 3])

    def test_a_flat_tuple_is_accepted(self) -> None:
        approx = approx_sequence((1, 2, 3))
        self.assertEqual(tuple(approx.expected), (1, 2, 3))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
