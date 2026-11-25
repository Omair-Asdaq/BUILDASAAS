"""Acceptance for pytest issue #14912.

A deprecation warning raised as an error must not reuse one module-level instance: CPython
appends to the instance's existing ``__traceback__``, so a shared instance's traceback grows on
every raise. Each raise must use a fresh instance.
"""

from __future__ import annotations

import sys
import traceback
import unittest
import warnings
from pathlib import Path
from types import TracebackType

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from _pytest.deprecated import check_ispytest  # noqa: E402
from _pytest.warning_types import PytestDeprecationWarning  # noqa: E402


def count_frames(tb: TracebackType | None) -> int:
    frames = 0
    while tb is not None:
        frames += 1
        tb = tb.tb_next
    return frames


class PrivateClass:
    def __init__(self) -> None:
        check_ispytest(False)


class Issue14912(unittest.TestCase):
    def raise_and_count(self) -> int:
        with warnings.catch_warnings():
            warnings.simplefilter("error", PytestDeprecationWarning)
            try:
                PrivateClass()
            except PytestDeprecationWarning as error:
                return count_frames(error.__traceback__)
        self.fail("check_ispytest(False) did not raise PytestDeprecationWarning")

    def test_a_repeated_raise_does_not_grow_the_traceback(self) -> None:
        first = self.raise_and_count()
        second = self.raise_and_count()
        self.assertLessEqual(second, first)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
