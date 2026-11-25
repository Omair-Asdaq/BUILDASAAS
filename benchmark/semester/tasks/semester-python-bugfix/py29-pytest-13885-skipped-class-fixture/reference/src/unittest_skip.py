"""Verbatim extraction of pytest's UnitTestCase._register_unittest_skip_fixture from
src/_pytest/unittest.py at the pinned revision.

The method inside ``Extracted`` is upstream unchanged; the rest of the class is a labelled harness for the
fixture manager and the two pytest exceptions it uses. MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

from typing import Any

# --- labelled harness: the pytest names the method uses (not the code under test) ---


class _Skip(Exception):
    """pytest's `skip.Exception`: it carries a reason and marks itself as a whole-item skip."""

    def __init__(self, msg: str, *, _use_item_location: bool = False) -> None:
        self.msg = msg
        self._use_item_location = _use_item_location
        super().__init__(msg)


class skip:
    """The ``_pytest.outcomes.skip`` helper object (only its exception is used here)."""

    Exception = _Skip


class FixtureRequest:
    """The request object the registered fixture receives."""


class _FixtureManager:
    """Records every fixture registration so a test can inspect and invoke it."""

    def __init__(self) -> None:
        self.registered: list[dict[str, Any]] = []

    def _register_fixture(self, **kwargs: Any) -> None:
        self.registered.append(kwargs)


class _Session:
    def __init__(self) -> None:
        self._fixturemanager = _FixtureManager()


class Extracted:
    """Labelled harness for the collaborators, plus the upstream method under test."""

    def __init__(self) -> None:
        self.session = _Session()
        self.nodeid = 'tests/test_mod.py::TestThing'

    # --- upstream code under test (appended below) ---
    def _register_unittest_skip_fixture(self, cls: type) -> None:
        """Register an auto-use fixture to skip tests for a class decorated
        with @unittest.skip or @unittest.skipIf (#13885)."""

        def unittest_skip_fixture(request: FixtureRequest) -> None:
            reason = getattr(cls, "__unittest_skip_why__", "")
            raise skip.Exception(reason, _use_item_location=True)

        self.session._fixturemanager._register_fixture(
            name=f"_unittest_skip_fixture_{cls.__qualname__}",
            func=unittest_skip_fixture,
            nodeid=self.nodeid,
            scope="class",
            autouse=True,
        )

