"""Verbatim extraction of ``Code.getargs`` from pytest at the pinned broken revision for issue #14492.
The method body is upstream unchanged; the ``Code`` wrapper below is a labelled harness. MIT licence;
see LICENSE.upstream.
"""
from __future__ import annotations

import inspect

CO_VARARGS = inspect.CO_VARARGS
CO_VARKEYWORDS = inspect.CO_VARKEYWORDS

class Extracted:
    __slots__ = ()

    def getargs(self, var: bool = False) -> tuple[str, ...]:
        """Return a tuple with the argument names for the code object.

        If 'var' is set True also return the names of the variable and
        keyword arguments when present.
        """
        # Handy shortcut for getting args.
        raw = self.raw
        argcount = raw.co_argcount
        if var:
            argcount += raw.co_kwonlyargcount
            argcount += bool(raw.co_flags & CO_VARARGS)
            argcount += bool(raw.co_flags & CO_VARKEYWORDS)
        return raw.co_varnames[:argcount]

class Code(Extracted):
    """Labelled wrapper exposing ``raw``, the code object the method reads."""

    __slots__ = ('raw',)

    def __init__(self, obj) -> None:
        self.raw = obj
