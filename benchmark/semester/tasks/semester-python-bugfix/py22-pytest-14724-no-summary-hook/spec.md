# pytest 14724 — --no-summary silences the terminal-summary hook

Issue 14724 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14724), fixed by merged
PR #14730.

`TerminalReporter.pytest_sessionfinish` raised the `pytest_terminal_summary` hook only when
`self.no_summary` was false, so `--no-summary` did not merely suppress pytest's own FAILURES/ERRORS/…
sections — it also stopped third-party plugins (coverage, for one) from reporting anything at all. The
fix always raises the hook and suppresses only the built-in sections, which
`TerminalReporter.pytest_terminal_summary` now guards with `show_summary = not self.no_summary` while
still yielding so inner hook implementations run.

Repair the two extracted methods. The harness above them is not part of the fix.
