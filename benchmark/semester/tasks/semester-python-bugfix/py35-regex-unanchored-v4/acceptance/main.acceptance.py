"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_regex_unanchored_v4 import is_valid_code


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(is_valid_code('AB123'), True)
    def test_case_1(self):
        self.assertEqual(is_valid_code('AB123xxxx'), False)
    def test_case_2(self):
        self.assertEqual(is_valid_code(1), False)


if __name__ == '__main__':
    unittest.main()
