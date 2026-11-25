"""Acceptance for pytest issue #14724, from the merged fix's upstream test (testing/test_terminal.py).

With --no-summary, pytest's own FAILURES/ERRORS/... sections are suppressed, but the
pytest_terminal_summary hook must still be raised so third-party plugins (coverage, for example) can
report. Before the fix that hook was never called when --no-summary was set, so those plugins went silent.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from terminal import (  # noqa: E402
    ExitCode,
    _Reporter,
    pytest_sessionfinish,
    pytest_terminal_summary,
)


def _session(exitstatus: int = ExitCode.OK):
    return type("Session", (), {"exitstatus": exitstatus, "shouldstop": None, "shouldfail": None})()


class Issue14724(unittest.TestCase):
    def test_no_summary_still_raises_the_terminal_summary_hook(self) -> None:
        reporter = _Reporter(no_summary=True)
        generator = pytest_sessionfinish(reporter, _session(), ExitCode.OK)
        next(generator)
        with self.assertRaises(StopIteration):
            next(generator)
        self.assertEqual(len(reporter.config.hook.calls), 1)

    def test_no_summary_skips_pytest_own_sections(self) -> None:
        reporter = _Reporter(no_summary=True)
        list(pytest_terminal_summary(reporter))
        self.assertNotIn("failures", reporter.calls)
        self.assertNotIn("short_test_summary", reporter.calls)

    def test_summary_on_still_runs_the_sections(self) -> None:
        reporter = _Reporter(no_summary=False)
        list(pytest_terminal_summary(reporter))
        self.assertIn("failures", reporter.calls)
        self.assertIn("short_test_summary", reporter.calls)

    def test_the_hook_is_not_raised_outside_the_summary_exit_codes(self) -> None:
        reporter = _Reporter(no_summary=False)
        generator = pytest_sessionfinish(reporter, _session(), 99)
        next(generator)
        with self.assertRaises(StopIteration):
            next(generator)
        self.assertEqual(len(reporter.config.hook.calls), 0)

    def test_sessionfinish_still_reports_stats(self) -> None:
        reporter = _Reporter(no_summary=True)
        generator = pytest_sessionfinish(reporter, _session(), ExitCode.OK)
        try:
            next(generator)
            next(generator)
        except StopIteration:
            pass
        self.assertIn("stats", reporter.calls)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
