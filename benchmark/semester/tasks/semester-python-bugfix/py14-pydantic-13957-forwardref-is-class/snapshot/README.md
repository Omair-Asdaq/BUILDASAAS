# pydantic 13957 — `ForwardRef(is_class=...)` on Python 3.10.0

This snapshot is `_type_convert` from `pydantic/_internal/_typing_extra.py` at pydantic
revision `ca359e00` (the fix's parent), verbatim; only the imports it needs are added. The
reference is the same function at merged fix `7cb6ee4c`.

Python 3.10.0's `typing.ForwardRef.__init__` does not accept `is_class`; passing it raises
`TypeError: ForwardRef.__init__() got an unexpected keyword argument 'is_class'`. The fix
omits the keyword only on 3.10.0.

Licence: MIT (see `LICENSE.upstream`).
