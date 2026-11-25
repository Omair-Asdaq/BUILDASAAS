"""Acceptance for pytest issue #15052.

A minimal reproduction of the reported off-by-one: `getlocation` must report
the function's own first line, absolutely, relative to a directory, and through
a `functools.wraps` wrapper.
"""

from __future__ import annotations

import functools
import inspect
import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from compat import getlocation  # noqa: E402


class Issue15052(unittest.TestCase):
    def test_absolute_location_uses_the_definition_line(self) -> None:
        def target():
            return None

        expected = f"{Path(inspect.getfile(target))}:{target.__code__.co_firstlineno}"
        self.assertEqual(getlocation(target), expected)

    def test_relative_location_uses_the_definition_line(self) -> None:
        def target():
            return None

        file = Path(inspect.getfile(target))
        expected = f"{file.name}:{target.__code__.co_firstlineno}"
        self.assertEqual(getlocation(target, curdir=file.parent), expected)

    def test_a_wrapped_function_resolves_to_the_real_definition(self) -> None:
        def target():
            return None

        @functools.wraps(target)
        def wrapper():
            return target()

        expected = f"{Path(inspect.getfile(target))}:{target.__code__.co_firstlineno}"
        self.assertEqual(getlocation(wrapper), expected)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
