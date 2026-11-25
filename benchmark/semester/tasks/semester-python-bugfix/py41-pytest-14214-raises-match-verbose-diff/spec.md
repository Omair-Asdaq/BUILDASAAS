# -v hint shown in raises diff, but verbosity not propagated in raises.py

Issue 14214 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14214), fixed by merged PR #14226.

When `pytest.raises(..., match=...)` renders the diff for a fully-escaped pattern, it calls `_diff_text` without the configured verbosity, so the output always says it is skipping identical leading characters even under `-v`.

Repair the extracted module: Read the assertion verbosity from the active config and pass it to `_diff_text`, so `-v` shows the full diff.

The extracted code is upstream at the broken revision; `reference/` is the merged fix.
