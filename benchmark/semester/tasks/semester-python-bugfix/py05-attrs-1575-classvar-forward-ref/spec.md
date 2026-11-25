# attrs doesn't recognize ClassVar if not imported in Python 3.14

Issue 1575 in python-attrs/attrs (https://github.com/python-attrs/attrs/issues/1575), fixed by merged PR #1593.

`_is_class_var` does not recognise a `typing.ForwardRef("ClassVar[...]")`: `str()` of a forward reference keeps the `ForwardRef(...)` wrapper, so the annotation is treated as a normal field.

Repair the extracted module: Unwrap `__forward_arg__` before the string comparison.

The extracted code is upstream at the broken revision; the labelled stubs are not part of the fix.
