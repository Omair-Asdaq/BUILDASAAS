"""Verbatim extraction of pytest's fixture-wrapper warning from ``src/_pytest/fixtures.py`` at the pinned
revision.

``FixtureFunctionDefinition``, ``_find_wrapped_fixture_def`` and ``_check_for_wrapped_fixture`` below are
upstream unchanged. Above them is a labelled shim for the four helpers they call: ``check_ispytest``,
``fail``, ``safe_getattr``, ``warn_explicit_for`` and the ``PytestWarning`` type — the warning sink is what
the test observes. MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

from collections.abc import Callable
import functools
import inspect
import types
from typing import Any, cast

# --- labelled shim: the helpers the extracted code calls (not the code under test) ---

WARNINGS: list[tuple[object, str]] = []


class PytestWarning(UserWarning):
    """pytest's warning category."""


def check_ispytest(ispytest: bool) -> None:
    if not ispytest:
        raise SystemExit('You should not be calling this outside of pytest.')


def fail(message: str, pytrace: bool = True) -> None:
    raise AssertionError(message)


def safe_getattr(obj: object, name: str, default: object = None) -> object:
    try:
        return getattr(obj, name)
    except Exception:
        return default


def warn_explicit_for(func: object, message: Warning) -> None:
    """pytest's helper: it warns against the *function object*, which is what the test inspects."""
    WARNINGS.append((func, str(message)))


class FixtureFunctionMarker:
    """The marker pytest attaches when `@pytest.fixture` is applied."""

    def __init__(self, name: str | None = None) -> None:
        self.name = name


class Extracted:
    """Labelled harness for the collaborators, plus the upstream code under test."""

    # --- upstream code under test (appended below) ---
    # the broken revision warns about none of these wrapper orders (the defect)


class FixtureFunctionDefinition:
    def __init__(
        self,
        *,
        function: Callable[..., Any],
        fixture_function_marker: FixtureFunctionMarker,
        instance: object | None = None,
        _ispytest: bool = False,
    ) -> None:
        check_ispytest(_ispytest)
        self.name = fixture_function_marker.name or function.__name__
        # In order to show the function that this fixture contains in messages.
        # Set the __name__ to be same as the function __name__ or the given fixture name.
        self.__name__ = self.name
        self._fixture_function_marker = fixture_function_marker
        if instance is not None:
            self._fixture_function = cast(
                Callable[..., Any], function.__get__(instance)
            )
        else:
            self._fixture_function = function
        functools.update_wrapper(self, function)

    def __repr__(self) -> str:
        return f"<pytest_fixture({self._fixture_function})>"

    def __get__(self, instance, owner=None):
        """Behave like a method if the function it was applied to was a method."""
        return FixtureFunctionDefinition(
            function=self._fixture_function,
            fixture_function_marker=self._fixture_function_marker,
            instance=instance,
            _ispytest=True,
        )

    def __call__(self, *args: Any, **kwds: Any) -> Any:
        message = (
            f'Fixture "{self.name}" called directly. Fixtures are not meant to be called directly,\n'
            "but are created automatically when test functions request them as parameters.\n"
            "See https://docs.pytest.org/en/stable/explanation/fixtures.html for more information about fixtures, and\n"
            "https://docs.pytest.org/en/stable/deprecations.html#calling-fixtures-directly"
        )
        fail(message, pytrace=False)

    def _get_wrapped_function(self) -> Callable[..., Any]:
        return self._fixture_function


