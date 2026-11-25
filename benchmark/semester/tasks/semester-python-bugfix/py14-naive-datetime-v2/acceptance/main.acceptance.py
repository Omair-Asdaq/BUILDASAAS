"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_naive_datetime_v2 import is_before


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(is_before('2026-01-01T00:00:00+02:00', '2026-01-01T00:30:00+00:00'), True)
    def test_case_1(self):
        self.assertEqual(is_before('2026-02-01T12:00:00+00:00', '2026-02-01T13:00:00+02:00'), False)


if __name__ == '__main__':
    unittest.main()
