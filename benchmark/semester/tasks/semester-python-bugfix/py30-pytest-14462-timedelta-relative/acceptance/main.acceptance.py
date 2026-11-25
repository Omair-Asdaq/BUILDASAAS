"""Acceptance for pytest issue #14462, from the merged fix and its upstream test (testing/python/approx.py).

For a `timedelta`, `rel` is a *fraction of the expected value*, not a `timedelta` and not an absolute
tolerance: `approx(timedelta(hours=1), rel=0.01)` allows ±36 s. The broken `ApproxTimedelta` demanded a
`timedelta` for `rel` and then took `max(abs, rel)` of two absolute tolerances, so a relative tolerance was
interpreted as an absolute one. It also silently accepted a negative tolerance.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from python_api import ApproxTimedelta  # noqa: E402


class Issue14462(unittest.TestCase):
    def test_a_relative_tolerance_is_a_fraction_of_the_expected_value(self) -> None:
        expected = timedelta(hours=1)
        approx = ApproxTimedelta(expected, rel=0.01)
        # 1% of one hour is 36 seconds.
        self.assertEqual(approx.abs, timedelta(seconds=36))
        self.assertIs(approx.rel, 0.01)
        self.assertTrue(expected == approx)
        self.assertTrue(expected + timedelta(seconds=35) == approx)
        self.assertFalse(expected + timedelta(seconds=37) == approx)

    def test_a_relative_tolerance_scales_with_the_expected_value(self) -> None:
        small = ApproxTimedelta(timedelta(seconds=100), rel=0.5)
        large = ApproxTimedelta(timedelta(seconds=1000), rel=0.5)
        self.assertEqual(small.abs, timedelta(seconds=50))
        self.assertEqual(large.abs, timedelta(seconds=500))

    def test_an_absolute_tolerance_still_works(self) -> None:
        approx = ApproxTimedelta(timedelta(hours=1), abs=timedelta(minutes=1))
        self.assertEqual(approx.abs, timedelta(minutes=1))
        self.assertTrue(timedelta(hours=1, seconds=59) == approx)
        self.assertFalse(timedelta(hours=1, seconds=61) == approx)

    def test_the_larger_of_abs_and_rel_wins(self) -> None:
        approx = ApproxTimedelta(
            timedelta(seconds=1000), abs=timedelta(seconds=5), rel=0.01
        )
        self.assertEqual(approx.abs, timedelta(seconds=10))

    def test_a_negative_relative_tolerance_is_refused(self) -> None:
        try:
            ApproxTimedelta(timedelta(hours=1), rel=-0.01)
        except ValueError:
            return
        self.fail('a negative relative tolerance was accepted')

    def test_a_timedelta_is_not_a_valid_relative_tolerance(self) -> None:
        try:
            ApproxTimedelta(timedelta(hours=1), rel=timedelta(seconds=1))
        except TypeError:
            return
        self.fail('a timedelta was accepted as a relative tolerance')

    def test_a_datetime_still_refuses_a_relative_tolerance(self) -> None:
        try:
            ApproxTimedelta(datetime(2024, 1, 1), rel=0.01)
        except TypeError:
            return
        self.fail('a datetime accepted a relative tolerance')


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
