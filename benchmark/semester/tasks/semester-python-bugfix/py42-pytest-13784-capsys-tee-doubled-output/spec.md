# Inclusion of capteesys in pytest function and run with -s causes doubled prints to stdout

Issue 13784 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/13784), fixed by merged PR #14205.

With `tee` enabled the capture object has already written the output to the original stream in real time. `CaptureFixture.close()` still calls `pop_outerr_to_orig()`, which writes it a second time, so captured output is duplicated.

Repair the extracted module: When `tee` is enabled, drain the capture with `readouterr()` instead of
writing it back to the original stream, and append the returned `(out, err)` to `_captured_out` and
`_captured_err` exactly as the non-tee branch does. Do not call `pop_outerr_to_orig()` in the tee branch.

The extracted code is upstream at the broken revision; `reference/` is the merged fix.
