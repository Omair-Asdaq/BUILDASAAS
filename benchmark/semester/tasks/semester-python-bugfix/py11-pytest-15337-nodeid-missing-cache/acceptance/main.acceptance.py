"""Acceptance for pytest issue #15337.

Simulate the Python 3.10.0 slotted-dataclass behaviour by deleting `_str_cache`; `str(NodeId)`
must still return the joined node id and repopulate the cache.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from nodeid import NodeId  # noqa: E402


class Issue15337(unittest.TestCase):
    def test_str_with_a_missing_cache_attribute(self) -> None:
        node_id = NodeId(path="a/test_b.py", names=("test_c",))
        object.__setattr__(node_id, "_str_cache", None)
        object.__delattr__(node_id, "_str_cache")
        try:
            text = str(node_id)
        except AttributeError as error:
            self.fail(f"str(NodeId) raised AttributeError when _str_cache was missing: {error}")
        self.assertEqual(text, "a/test_b.py::test_c")
        self.assertEqual(node_id._str_cache, "a/test_b.py::test_c")

    def test_str_still_round_trips(self) -> None:
        node_id = NodeId(path="a/test_b.py", names=("test_c",), params="1-x")
        self.assertEqual(str(node_id), "a/test_b.py::test_c[1-x]")
        self.assertEqual(NodeId.parse(str(node_id)), node_id)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
