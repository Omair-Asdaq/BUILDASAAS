"""Hidden acceptance, from issue #1575 and the merged fix #1593 (upstream test cases)."""
import sys
import typing
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from make import _is_class_var


class Acceptance(unittest.TestCase):
    def test_a_forward_ref_classvar_is_recognised(self):
        self.assertTrue(_is_class_var(typing.ForwardRef('ClassVar[str]')))

    def test_a_plain_string_classvar_is_recognised(self):
        self.assertTrue(_is_class_var('typing.ClassVar[dict]'))

    def test_a_quoted_classvar_is_recognised(self):
        self.assertTrue(_is_class_var("'typing.ClassVar[dict]'"))

    def test_a_non_classvar_is_not(self):
        self.assertFalse(_is_class_var('int'))


if __name__ == '__main__':
    unittest.main()
