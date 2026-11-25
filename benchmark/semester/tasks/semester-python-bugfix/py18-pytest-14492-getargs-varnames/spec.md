# pytest 14492 — `Code.getargs` treats bit masks as counts

Issue 14492 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14492), fixed by merged
PR #14493.

`Code.getargs(var=True)` added `raw.co_flags & CO_VARARGS` and `raw.co_flags & CO_VARKEYWORDS` directly
to the argument count. Those are masks (`0x04` and `0x08`), not counts, so the slice pulled unrelated
local variables into the argument list and omitted keyword-only arguments. The fix adds one slot per
present flag and includes `co_kwonlyargcount` in the declared position. The extracted method is upstream
at the broken revision; the harness supplies only the code object the method reads.
