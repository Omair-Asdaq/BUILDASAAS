"""Verbatim extraction of pytest's nested-container guard for ``pytest.approx``.

``ApproxSequenceLike.__init__`` and ``_is_nested_container`` are upstream unchanged at the pinned revision,
de-indented one level. The labelled harness above them supplies the base class and the two helpers the
constructor calls. MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

import pprint
from collections.abc import Collection, Mapping, Sequence, Sized
from datetime import timedelta
from decimal import Decimal
from typing import Any, TypeGuard

# --- labelled harness: the base class and helpers the constructor calls (not the code under test) ---


class Approx:
    """A stand-in for pytest's Approx base: it accepts the arguments and records them."""

    def __init__(self, expected, rel=None, abs=None, nan_ok=False) -> None:
        self.expected = expected
        self.rel = rel
        self.abs = abs
        self.nan_ok = nan_ok


def _is_sequence_like(expected: object) -> TypeGuard[Sequence[Any]]:
    return (
        hasattr(expected, "__getitem__")
        and isinstance(expected, Sized)
        and not isinstance(expected, str | bytes)
    )


# --- upstream code under test ---------------------------------------------------------------

class ApproxSequenceLike(Approx):
    """Labelled host for the extracted, upstream-unchanged `__init__` below."""

    def __init__(
        self,
        expected: Sequence[Any],
        rel: float | Decimal | timedelta | None,
        abs: float | Decimal | timedelta | None,
        nan_ok: bool,
    ) -> None:
        __tracebackhide__ = True

        for index, x in enumerate(expected):
            if _is_nested_container(x):
                msg = "pytest.approx() does not support nested data structures: {!r} at index {}\n  full sequence: {}"
                raise TypeError(msg.format(x, index, pprint.pformat(expected)))

        super().__init__(expected, rel=rel, abs=abs, nan_ok=nan_ok)


def _is_nested_container(value: object) -> bool:
    """Whether ``value`` is a container ``approx`` cannot descend into.

    ``str``, ``bytes`` and ``bytearray`` are collections as well, but they compare exactly and are handled
    as leaves, so they are not nesting.
    """
    return isinstance(value, Collection) and not isinstance(value, str | bytes | bytearray)
