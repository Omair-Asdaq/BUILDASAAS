# pytest 10210 — pytest.approx does not raise for a nested container of a different type

Issue 10210 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/10210), fixed by merged PR
#14934.

`Approx` refuses a nested data structure because it cannot descend into it, but the guard asked
`isinstance(value, type(expected))` — true only when the nested container is of the *same* type as its
parent. A `list` inside a `tuple`, a `dict` inside a `list` or a `set` inside a `list` slipped through and
failed later with a confusing result. The fix tests for any `Collection` and exempts `str`, `bytes` and
`bytearray`, which are exactly-comparable leaves.

Repair the extracted constructor. The harness above it is not part of the fix.
