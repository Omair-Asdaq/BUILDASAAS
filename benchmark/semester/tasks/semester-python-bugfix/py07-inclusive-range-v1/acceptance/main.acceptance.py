"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_inclusive_range_v1 import count_between


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(count_between(1, 5), 5)
    def test_case_1(self):
        self.assertEqual(count_between(3, 3), 1)


if __name__ == '__main__':
    unittest.main()
