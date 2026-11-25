"""Acceptance for pytest issue #14189, from the merged fix's upstream test (testing/logging/test_fixture.py).

`caplog.filtering` adds a filter for the duration of the `with` block and removes it afterwards. When the
same filter object is used by an *outer* block and then again by a nested one, the inner block's exit used to
remove the filter the outer block still needs, so the rest of the outer block ran unfiltered. The fix only
removes a filter it actually added.
"""

from __future__ import annotations

import logging
import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from logging_filtering import Extracted  # noqa: E402


def make_filter(name: str = 'target') -> logging.Filter:
    return logging.Filter(name)


class Issue14189(unittest.TestCase):
    def setUp(self) -> None:
        self.subject = Extracted()

    def test_a_nested_block_does_not_remove_the_outer_filter(self) -> None:
        shared = make_filter()
        with self.subject.filtering(shared):
            self.assertIn(shared, self.subject.handler.filters)
            with self.subject.filtering(shared):
                self.assertIn(
                    shared,
                    self.subject.handler.filters,
                    'the filter was missing inside the nested block',
                )
            self.assertIn(
                shared,
                self.subject.handler.filters,
                'the nested block removed the filter the outer block still needs',
            )
        self.assertNotIn(shared, self.subject.handler.filters)

    def test_the_filter_is_removed_after_the_block(self) -> None:
        a = make_filter('a')
        with self.subject.filtering(a):
            self.assertIn(a, self.subject.handler.filters)
        self.assertNotIn(a, self.subject.handler.filters)

    def test_two_different_filters_are_independent(self) -> None:
        a = make_filter('a')
        b = make_filter('b')
        with self.subject.filtering(a):
            with self.subject.filtering(b):
                self.assertIn(a, self.subject.handler.filters)
                self.assertIn(b, self.subject.handler.filters)
            self.assertIn(a, self.subject.handler.filters)
            self.assertNotIn(b, self.subject.handler.filters)

    def test_the_block_still_filters_records(self) -> None:
        # The filter really is in effect while the block runs: this handler ignores other loggers.
        record = logging.LogRecord('other', logging.INFO, __file__, 1, 'msg', None, None)
        with self.subject.filtering(make_filter('target')):
            self.assertFalse(self.subject.handler.filter(record))


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
