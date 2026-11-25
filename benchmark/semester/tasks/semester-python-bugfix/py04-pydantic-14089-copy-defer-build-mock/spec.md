# copy.copy() of a defer_build model's __pydantic_validator__ raises RecursionError

Issue 14089 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/14089), fixed by merged PR #14115.

Copying (or unpickling) the mock `__pydantic_validator__` of a `defer_build` model raises `RecursionError`: `__getattr__` retries itself while looking for an unset slot.

Repair the extracted module: Raise `AttributeError` for a slot name that reaches `__getattr__` (the instance was made without `__init__`), so the copy protocol can fall through instead of recursing.

The extracted code is upstream at the broken revision; the labelled stubs are not part of the fix.
