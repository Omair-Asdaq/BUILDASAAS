"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_money_rounding_v1 import split_amount


class Acceptance(unittest.TestCase):
    def test_symptom(self):
        expected = [3.35, 3.35, 3.35]
        self.assertEqual(split_amount(10.05, 3), expected)
        self.assertAlmostEqual(sum(split_amount(0.10, 3)), 0.10, places=2)


if __name__ == '__main__':
    unittest.main()
