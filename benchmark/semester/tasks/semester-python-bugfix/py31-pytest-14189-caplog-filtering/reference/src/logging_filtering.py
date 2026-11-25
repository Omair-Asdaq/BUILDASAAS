"""Verbatim extraction of pytest's ``LogCaptureFixture.filtering`` from ``src/_pytest/logging.py`` at the
pinned revision.

The context manager inside ``Extracted`` is upstream unchanged; the rest of the class is a labelled harness
supplying ``handler`` — a real ``logging.Handler`` — which is all the method touches. MIT licence; see
LICENSE.upstream.
"""
from __future__ import annotations

from contextlib import contextmanager
import logging
from typing import Generator

# --- labelled harness: the one attribute the method reads (not the code under test) ---


class Extracted:
    """Labelled harness: the capture handler and the upstream method under test."""

    def __init__(self) -> None:
        self.handler = logging.Handler(level=logging.NOTSET)

    # --- upstream code under test (appended below) ---
    @contextmanager
    def filtering(self, filter_: logging.Filter) -> Generator[None]:
        """Context manager that temporarily adds the given filter to the caplog's
        :meth:`handler` for the 'with' statement block, and removes that filter at the
        end of the block.

        :param filter_: A custom :class:`logging.Filter` object.

        .. versionadded:: 7.5
        """
        already_present = filter_ in self.handler.filters
        if already_present:
            yield
        else:
            try:
                self.handler.addFilter(filter_)
                yield
            finally:
                self.handler.removeFilter(filter_)


