"""Verbatim extraction of two methods of pytest's TerminalReporter from src/_pytest/terminal.py.

The two functions below are the upstream methods at the pinned revision, de-indented one level so they
can be exercised without constructing a reporter. The labelled harness above them supplies only the few
attributes and helpers they touch: the hook registry, the summary sections, and the exit codes. MIT
licence; see LICENSE.upstream.
"""
from __future__ import annotations

from enum import IntEnum
from typing import Any, Generator

# --- labelled harness: the hooks, fields and helpers the two methods read (not the code under test) ---


class ExitCode(IntEnum):
    OK = 0
    TESTS_FAILED = 1
    INTERRUPTED = 2
    USAGE_ERROR = 4
    NO_TESTS_COLLECTED = 5
    MAX_WARNINGS_ERROR = 6


class _Hook:
    """Records the terminal summary the reporter raises, as pytest's config.hook registry would."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def pytest_terminal_summary(self, **kwargs: Any) -> None:
        self.calls.append(kwargs)


class _Config:
    def __init__(self) -> None:
        self.hook = _Hook()


def hookimpl(*, wrapper: bool = False):
    """pytest's hook decorator: a marker only, so it returns the function unchanged."""

    def decorate(function):
        return function

    return decorate


class _Reporter:
    """The fields the two methods read, plus the built-in summary sections they call."""

    def __init__(self, no_summary: bool = False) -> None:
        self.no_summary = no_summary
        reporter = self

        class _Writer:
            @staticmethod
            def line(text: str = "") -> None:
                reporter.lines.append(text)

        self._tw = _Writer()
        self.config = _Config()
        self.stats: dict[str, list[Any]] = {}
        self.calls: list[str] = []
        self.lines: list[str] = []


    def write_line(self, text: str, **kwargs: Any) -> None:
        self.lines.append(text)

    def write_sep(self, sep: str, title: str, **kwargs: Any) -> None:
        self.lines.append(f"{title}")

    def _report_keyboardinterrupt(self) -> None:
        self.calls.append("keyboardinterrupt")

    def summary_stats(self) -> None:
        self.calls.append("stats")

    def _get_max_warnings(self):
        return None

    def summary_errors(self) -> None:
        self.calls.append("errors")

    def summary_failures(self) -> None:
        self.calls.append("failures")

    def summary_xfailures(self) -> None:
        self.calls.append("xfailures")

    def summary_warnings(self) -> None:
        self.calls.append("warnings")

    def summary_passes(self) -> None:
        self.calls.append("passes")

    def summary_xpasses(self) -> None:
        self.calls.append("xpasses")

    def short_test_summary(self) -> None:
        self.calls.append("short_test_summary")


# --- upstream code under test ---------------------------------------------------------------

def pytest_sessionfinish(
    self, session: Session, exitstatus: int | ExitCode
) -> Generator[None]:
    result = yield
    self._tw.line("")
    summary_exit_codes = (
        ExitCode.OK,
        ExitCode.TESTS_FAILED,
        ExitCode.INTERRUPTED,
        ExitCode.USAGE_ERROR,
        ExitCode.NO_TESTS_COLLECTED,
        ExitCode.MAX_WARNINGS_ERROR,
    )
    # Always invoke pytest_terminal_summary so third-party plugins can report
    # (e.g. coverage). --no-summary only suppresses TerminalReporter's own
    # built-in summary sections; see TerminalReporter.pytest_terminal_summary.
    if exitstatus in summary_exit_codes:
        self.config.hook.pytest_terminal_summary(
            terminalreporter=self, exitstatus=exitstatus, config=self.config
        )
    # Check --max-warnings threshold after all warnings have been collected.
    max_warnings = self._get_max_warnings()
    if max_warnings is not None and session.exitstatus == ExitCode.OK:
        warning_count = len(self.stats.get("warnings", []))
        if warning_count > max_warnings:
            session.exitstatus = ExitCode.MAX_WARNINGS_ERROR
            self.write_line(
                "Tests pass, but maximum allowed warnings exceeded: "
                f"{warning_count} > {max_warnings}",
                red=True,
            )
    if session.shouldfail:
        self.write_sep("!", str(session.shouldfail), red=True)
    if exitstatus == ExitCode.INTERRUPTED:
        self._report_keyboardinterrupt()
        self._keyboardinterrupt_memo = None
    elif session.shouldstop:
        self.write_sep("!", str(session.shouldstop), red=True)
    self.summary_stats()
    return result
@hookimpl(wrapper=True)
def pytest_terminal_summary(self) -> Generator[None]:
    # With --no-summary, still yield so other plugins run their terminal
    # summaries, but skip pytest's own FAILURES/ERRORS/... sections.
    show_summary = not self.no_summary
    if show_summary:
        self.summary_errors()
        self.summary_failures()
        self.summary_xfailures()
        self.summary_warnings()
        self.summary_passes()
        self.summary_xpasses()
    try:
        return (yield)
    finally:
        if show_summary:
            self.short_test_summary()
            # Display any extra warnings from teardown here (if any).
            self.summary_warnings()
