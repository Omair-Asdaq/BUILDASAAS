"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_off_by_one_window_v4 import page_slice


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(page_slice(list(range(9)), 1, 3), [3, 4, 5])
    def test_case_1(self):
        self.assertEqual(page_slice([], 0, 3), [])


if __name__ == '__main__':
    unittest.main()
