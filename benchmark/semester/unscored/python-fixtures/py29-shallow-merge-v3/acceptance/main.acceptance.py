"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_shallow_merge_v3 import merge


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(merge({"db": {"host": "a", "port": 3}, "x": 1}, {"db": {"port": 9}}), {"db": {"host": "a", "port": 9}, "x": 1})


if __name__ == '__main__':
    unittest.main()
