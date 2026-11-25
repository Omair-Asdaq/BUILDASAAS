# --no-summary disables the pytest_terminal_summary hook

This snapshot is a verbatim extraction of `TerminalReporter.pytest_sessionfinish` and
`TerminalReporter.pytest_terminal_summary` from `src/_pytest/terminal.py` at the verified broken revision.
The small harness above them supplies the hook registry, the summary sections and the exit codes they
touch; it is not the code under test.

- Issue: https://github.com/pytest-dev/pytest/issues/14724
- Broken revision: `85003621822f9c10063940068ccacc9c12b8c73f`
- Fixed revision: `6f1b078537cf4ab14d0a7b29972c4e73f23a9011`
- Licence: MIT (see LICENSE.upstream)
