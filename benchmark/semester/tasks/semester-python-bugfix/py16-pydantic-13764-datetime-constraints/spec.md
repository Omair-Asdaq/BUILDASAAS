# pydantic 13764 — `multiple_of` on date/time types

Issue 13764 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13764), fixed by merged
PR #13768.

The constraint pairing table advertised `multiple_of` for `date`, `time`, `datetime` and `timedelta`,
so the pipeline API accepted a constraint those schemas cannot apply and later raised. The fix removes
the numeric constraints from the date/time family and keeps the ordering inequalities. The extracted
table block is upstream at the broken revision.
