"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_slug_normalization_v4 import slugify


class Acceptance(unittest.TestCase):
    def test_case_0(self):
        self.assertEqual(slugify('Café No3 42!'), "cafe-no3-42")
    def test_case_1(self):
        self.assertEqual(slugify('  Hello, World  '), "hello-world")


if __name__ == '__main__':
    unittest.main()
