"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_retry_counter_v1 import attempts


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(attempts(1), 2)
    def test_case_1(self):
        self.assertEqual(attempts(0), 1)


if __name__ == '__main__':
    unittest.main()
