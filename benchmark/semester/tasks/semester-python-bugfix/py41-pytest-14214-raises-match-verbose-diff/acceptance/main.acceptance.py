"""Hidden acceptance, from issue #14214 and the merged fix #14226 (upstream test case)."""
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

import _pytest.assertion.util as assertion_util
from _pytest.raises import RaisesExc


class FakeConfig:
    def __init__(self, verbosity: int) -> None:
        self.verbosity = verbosity

    def get_verbosity(self, verbosity_type=None) -> int:  # noqa: ANN001, ARG002
        return self.verbosity


class Acceptance(unittest.TestCase):
    def setUp(self) -> None:
        self.previous = getattr(assertion_util, '_config', None)

    def tearDown(self) -> None:
        assertion_util._config = self.previous

    def reason(self, verbosity: int) -> str:
        assertion_util._config = FakeConfig(verbosity)
        prefix = 'A' * 60
        expected = prefix + ' expected_ending'
        actual = prefix + ' actual_ending'
        raises = RaisesExc(ValueError, match=f'^{re.escape(expected)}$')
        self.assertFalse(raises.matches(ValueError(actual)))
        reason = raises.fail_reason
        self.assertIsInstance(reason, str)
        return reason

    def test_verbose_prints_the_full_diff(self):
        reason = self.reason(1)
        self.assertNotIn('Skipping', reason)
        self.assertIn('expected_ending', reason)
        self.assertIn('actual_ending', reason)

    def test_without_verbose_the_identical_prefix_is_skipped(self):
        reason = self.reason(0)
        self.assertIn('Skipping', reason)
        self.assertIn('identical leading', reason)


if __name__ == '__main__':
    unittest.main()
