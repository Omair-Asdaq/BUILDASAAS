"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_sort_key_stability_v3 import rank


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(rank([{"name": "b", "score": 7}, {"name": "a", "score": 7}, {"name": "c", "score": 11}]), [{"name": "c", "score": 11}, {"name": "a", "score": 7}, {"name": "b", "score": 7}])


if __name__ == '__main__':
    unittest.main()
