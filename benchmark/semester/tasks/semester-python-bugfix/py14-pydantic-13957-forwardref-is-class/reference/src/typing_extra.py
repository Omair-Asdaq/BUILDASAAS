"""Verbatim extraction of pydantic's ``_type_convert`` from
``pydantic/_internal/_typing_extra.py`` at revision 7cb6ee4c (issue #13957). The function body is
unchanged; only the imports it needs are added. MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

import sys
from typing import Any, ForwardRef

NoneType = type(None)


def _type_convert(arg: Any) -> Any:
    """Convert `None` to `NoneType` and strings to `ForwardRef` instances.

    This is a vendored version of the private `typing._type_convert()` function. When
    evaluating a type, `ForwardRef._evaluate()` ends up being called, and is
    responsible for making this conversion. However, we still have to apply
    it for the first argument passed to our type evaluation functions, similarly
    to the `typing.get_type_hints()` function.
    """
    if arg is None:
        return NoneType
    if isinstance(arg, str):
        if sys.version_info[:3] == (3, 10, 0):
            return ForwardRef(arg, is_argument=False)
        else:
            # Like `typing.get_type_hints()`, assume the arg can be in any context,
            # hence the proper `is_argument` and `is_class` args:
            return ForwardRef(arg, is_argument=False, is_class=True)
    return arg
