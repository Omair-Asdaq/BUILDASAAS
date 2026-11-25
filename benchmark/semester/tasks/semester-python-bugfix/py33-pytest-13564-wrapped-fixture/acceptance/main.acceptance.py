"""Acceptance for pytest issue #13564, from the merged fix and its upstream tests (testing/python/fixtures.py).

A fixture decorated so that `@pytest.fixture` ends up *under* another decorator is not discoverable, and the
broken collector said nothing: the fixture simply went missing. The fix walks the `__wrapped__` chain looking
for a `FixtureFunctionDefinition` and warns, naming the decorator order to use instead. These tests drive the
decision directly: which objects are wrapped fixtures, and which message each decorator order produces.
"""

from __future__ import annotations

import functools
import types
import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

import fixtures_wrapped as module  # noqa: E402
from fixtures_wrapped import (  # noqa: E402
    Extracted,
    FixtureFunctionDefinition,
    FixtureFunctionMarker,
)


def fixture(function):
    """Apply `@pytest.fixture` the way pytest does, producing a `FixtureFunctionDefinition`."""
    return FixtureFunctionDefinition(
        function=function,
        fixture_function_marker=FixtureFunctionMarker(),
        _ispytest=True,
    )


def custom_decorator(function):
    """A decorator *above* `@pytest.fixture`, using functools.wraps."""

    @functools.wraps(function)
    def wrapper(*args, **kwargs):
        return function(*args, **kwargs)

    return wrapper


class Issue13564(unittest.TestCase):
    def setUp(self) -> None:
        self.subject = Extracted()
        module.WARNINGS.clear()

    def check(self, name: str, obj: object) -> None:
        # The broken revision has no wrapper check at all, which is the defect: report it as a failure of
        # this suite's own expectation rather than letting an AttributeError look like a broken harness.
        check = getattr(self.subject, '_check_for_wrapped_fixture', None)
        if check is None:
            self.fail('a fixture hidden behind a decorator is not reported at all')
        check(name, obj)

    def find(self, obj: object):
        finder = getattr(self.subject, '_find_wrapped_fixture_def', None)
        if finder is None:
            self.fail('a fixture hidden behind a decorator is not reported at all')
        return finder(obj)

    def test_a_bare_fixture_is_not_wrapped(self) -> None:
        bare = fixture(lambda: None)
        self.assertIs(self.find(bare), bare)
        self.check('fixt', bare)
        self.assertEqual(module.WARNINGS, [], 'a correctly ordered fixture was warned about')

    def test_a_custom_decorator_above_the_fixture_is_reported(self) -> None:
        wrapped = custom_decorator(fixture(lambda: None))
        self.assertIsNotNone(
            self.find(wrapped), 'the wrapped fixture was not found in the __wrapped__ chain'
        )
        self.check('fixt', wrapped)
        self.assertEqual(len(module.WARNINGS), 1, 'no warning was raised for a wrapped fixture')
        self.assertIn('wrapped in decorators', module.WARNINGS[0][1])

    def test_a_classmethod_above_the_fixture_names_the_order(self) -> None:
        self.check('fixt', classmethod(fixture(lambda cls: None)))
        self.assertEqual(len(module.WARNINGS), 1, 'no warning was raised for @classmethod above a fixture')
        self.assertIn('wrapped by @classmethod', module.WARNINGS[0][1])
        self.assertIn('place @pytest.fixture above @classmethod', module.WARNINGS[0][1])

    def test_a_staticmethod_above_the_fixture_names_the_order(self) -> None:
        self.check('fixt', staticmethod(fixture(lambda: None)))
        self.assertEqual(len(module.WARNINGS), 1, 'no warning was raised for @staticmethod above a fixture')
        self.assertIn('wrapped by @staticmethod above', module.WARNINGS[0][1])

    def test_the_warning_is_attached_to_the_underlying_function(self) -> None:
        self.check('fixt', custom_decorator(fixture(lambda: None)))
        # `warn_explicit_for` needs a real function, not the descriptor.
        self.assertIsInstance(module.WARNINGS[0][0], types.FunctionType)

    def test_an_unrelated_object_is_ignored(self) -> None:
        self.check('fixt', 42)
        self.assertEqual(module.WARNINGS, [])


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
