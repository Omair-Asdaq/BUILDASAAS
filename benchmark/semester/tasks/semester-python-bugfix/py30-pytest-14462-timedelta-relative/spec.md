# pytest 14462 — a relative tolerance for timedelta is treated as an absolute one

Issue 14462 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14462), fixed by merged PR
#14466.

`pytest.approx` compares `timedelta` values through `ApproxTimedelta`. The broken class required `rel` to be
a `timedelta` and then computed `tolerance = max(abs, rel)` — so a *relative* tolerance was used verbatim as
an *absolute* one (`rel=timedelta(seconds=1)` meant ±1 s rather than ±1% of the expected value), and a
negative tolerance was accepted. The fix makes `rel` a number, computes `rel * expected` (which is a
`timedelta`), rejects negative and NaN tolerances, and keeps the larger of the two.

Repair the extracted classes. The shim above them supplies `builtins`, which upstream imports for the same
purpose (the tolerance parameter is named `abs`, so the builtin is reached through the module).
