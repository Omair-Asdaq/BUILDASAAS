# pytest 11933 â€” re-emitted warnings are attributed to the `warnings` module

Issue 11933 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/11933), fixed by merged
PR #14747.

`WarningsChecker.__exit__` re-emits every unmatched recorded warning so a warning the caller chose not
to assert still surfaces. It passed `module=w.__module__`, and a `warnings.WarningMessage`'s
`__module__` is the stdlib `warnings` module itself, not the module the warning was emitted from. A
`module`-based filter installed in the surrounding `catch_warnings` block therefore matched the
re-emitted warning under the wrong name: a filter meant for the original emitter missed it, and a filter
that ignored `warnings` swallowed it. The fix drops the explicit `module` argument so
`warn_explicit` derives it from the original filename, as it did before the recorder existed.

Repair the extracted classes. The harness above them is not part of the fix.
