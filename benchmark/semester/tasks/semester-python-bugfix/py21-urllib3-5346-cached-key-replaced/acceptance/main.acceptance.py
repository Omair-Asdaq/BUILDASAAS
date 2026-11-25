"""Acceptance for urllib3 issue #5346, from the merged fix's upstream test test_access_keeps_stored_key
(test/test_collections.py).

Looking a value up by a key that compares equal to the stored key must not replace the stored key with
the caller's equal-but-distinct object. PoolManager caches its PoolKey in this container and re-creates an
equal key on every request; the container used to swap the cached object out on each hit.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from urllib3_collections import RecentlyUsedContainer  # noqa: E402


class Issue5346(unittest.TestCase):
    def test_access_keeps_stored_key(self) -> None:
        d: RecentlyUsedContainer[tuple[str], int] = RecentlyUsedContainer(5)
        stored_key = ("foo",)
        d[stored_key] = 1

        equal_key = ("".join(["f", "oo"]),)
        self.assertEqual(equal_key, stored_key)
        self.assertIsNot(equal_key, stored_key)

        d[equal_key]

        self.assertIs(next(iter(d._container)), stored_key)

    def test_access_moves_the_key_to_the_end(self) -> None:
        d: RecentlyUsedContainer[int, int] = RecentlyUsedContainer(5)
        for i in range(5):
            d[i] = i
        d[0]
        self.assertEqual(list(d._container.keys()), [1, 2, 3, 4, 0])

    def test_access_returns_the_stored_value(self) -> None:
        d: RecentlyUsedContainer[tuple[str], int] = RecentlyUsedContainer(5)
        d[("foo",)] = 7
        self.assertEqual(d[("foo",)], 7)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
