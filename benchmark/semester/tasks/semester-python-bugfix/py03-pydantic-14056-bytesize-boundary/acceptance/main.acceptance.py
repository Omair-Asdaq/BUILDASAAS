"""Hidden acceptance, from issue #14056 and the merged fix #14176 (upstream test cases)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from byte_size import ByteSize


class Acceptance(unittest.TestCase):
    def test_one_mib_boundary(self):
        self.assertEqual(ByteSize(1048575).human_readable(), '1.0MiB')

    def test_negative_one_mib_boundary(self):
        self.assertEqual(ByteSize(-1048575).human_readable(), '-1.0MiB')

    def test_one_eib_boundary(self):
        self.assertEqual(ByteSize(1024**5 * 1024 - 1).human_readable(), '1.0EiB')

    def test_decimal_boundary(self):
        self.assertEqual(ByteSize(999_999).human_readable(decimal=True), '1.0MB')

    def test_decimal_below_boundary(self):
        self.assertEqual(ByteSize(999_949).human_readable(decimal=True), '999.9KB')


if __name__ == '__main__':
    unittest.main()
