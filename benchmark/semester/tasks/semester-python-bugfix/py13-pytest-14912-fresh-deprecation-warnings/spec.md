# pytest 14912 — fresh deprecation warning instances

A warning raised as an error must not reuse a process-lifetime instance: CPython appends to the
instance's traceback, so stale frames accumulate. The acceptance calls `check_ispytest(False)`
twice under `simplefilter("error")` and requires the second traceback to be no longer than the
first.
