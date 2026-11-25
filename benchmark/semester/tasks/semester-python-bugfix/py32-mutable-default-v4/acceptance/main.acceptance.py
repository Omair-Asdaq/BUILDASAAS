"""Hidden acceptance. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from repro_mutable_default_v4 import add_tag


class Acceptance(unittest.TestCase):
    def test_symptom(self):
        first = add_tag("a3")
        second = add_tag("b3")
        self.assertEqual(first, ["a3"])
        self.assertEqual(second, ["b3"])
        self.assertEqual(add_tag("y", ["x"]), ["x", "y"])


if __name__ == '__main__':
    unittest.main()
