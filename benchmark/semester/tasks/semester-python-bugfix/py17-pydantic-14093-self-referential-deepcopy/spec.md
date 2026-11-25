# pydantic 14093 — deep-copying a self-referential model

Issue 14093 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/14093), fixed by merged
PR #14116.

`__deepcopy__` created the copy but never registered it in the memo, so a field that pointed back at
the model recursed (or was duplicated) instead of resolving to the copy. `model_copy(deep=True,
update=...)` had the same omission in its shared memo. The extracted methods are upstream at the
broken revision; the harness supplies only the attributes they copy.
