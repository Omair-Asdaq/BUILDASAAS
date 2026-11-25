"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_sort_key_stability_v2 import rank


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(rank([{"name": "b", "score": 6}, {"name": "a", "score": 6}, {"name": "c", "score": 10}]), [{"name": "c", "score": 10}, {"name": "a", "score": 6}, {"name": "b", "score": 6}])


if __name__ == '__main__':
    unittest.main()
