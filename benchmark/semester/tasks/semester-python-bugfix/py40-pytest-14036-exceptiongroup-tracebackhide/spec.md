# ExceptionGroups do not respect `__tracebackhide__`

Issue 14036 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14036), fixed by merged PR #14649.

Rendering a `BaseExceptionGroup` uses Python's own `format_exception` on the group and each member, so frames that declare `__tracebackhide__ = True` are printed. The single-frame filter that pytest applies to ordinary exceptions is not applied to the group or its members.

Repair the extracted module: Build a `TracebackException` for the group and filter it in place through the same `__tracebackhide__` filter, recursing into members and the cause/context chain.

The extracted code is upstream at the broken revision; `reference/` is the merged fix.
