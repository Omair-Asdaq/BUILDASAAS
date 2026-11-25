# pytest 14189 — a nested `caplog.filtering` block removes the outer block's filter

Issue 14189 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14189), fixed by merged PR
#14284.

`LogCaptureFixture.filtering` is a context manager that adds a filter to the capture handler for the
duration of the block and removes it on exit. When the *same filter object* is used by an enclosing block
and again by a nested one, the nested block's exit removed the filter that the enclosing block still needs,
so the rest of the enclosing block ran unfiltered — the opposite of what the caller asked for. The fix
records whether the filter was already present and only removes a filter it actually added.

Repair the extracted context manager. The class around it is a labelled harness supplying the capture
handler it touches.
