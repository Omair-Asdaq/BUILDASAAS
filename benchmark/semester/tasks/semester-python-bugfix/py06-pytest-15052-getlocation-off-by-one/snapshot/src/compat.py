"""Verbatim extraction of pytest's ``_pytest.compat.getlocation`` and
``get_real_func`` from pytest revision 99ab2acc (the pinned broken revision for issue
#15052). Only the imports the functions need are added; their bodies are unchanged.
MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

import functools
import inspect
import os
from pathlib import Path

def getlocation(function, curdir: str | os.PathLike[str] | None = None) -> str:
    function = get_real_func(function)
    fn = Path(inspect.getfile(function))
    lineno = function.__code__.co_firstlineno
    if curdir is not None:
        try:
            relfn = fn.relative_to(curdir)
        except ValueError:
            pass
        else:
            return f"{relfn}:{lineno + 1}"
    return f"{fn}:{lineno + 1}"


def get_real_func(obj):
    """Get the real function object of the (possibly) wrapped object by
    :func:`functools.wraps`, or :func:`functools.partial`."""
    obj = inspect.unwrap(obj)

    if isinstance(obj, functools.partial):
        obj = obj.func
    return obj
