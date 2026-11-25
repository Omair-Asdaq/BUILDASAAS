"""Hidden acceptance, from issue #14089 and the merged fix #14115. Never shown to the agent."""
import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from mock_val_ser import MockValSer


class Acceptance(unittest.TestCase):
    def test_copy_an_uninitialised_mock(self):
        mock = object.__new__(MockValSer)
        try:
            copied = copy.copy(mock)
        except RecursionError:
            self.fail('copying an uninitialised MockValSer raised RecursionError')
        self.assertIsInstance(copied, MockValSer)

    def test_deepcopy_an_uninitialised_mock(self):
        mock = object.__new__(MockValSer)
        try:
            copied = copy.deepcopy(mock)
        except RecursionError:
            self.fail('deepcopying an uninitialised MockValSer raised RecursionError')
        self.assertIsInstance(copied, MockValSer)


if __name__ == '__main__':
    unittest.main()
