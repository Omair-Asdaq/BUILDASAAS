"""Hidden acceptance, from issue #13653 and the merged fix #13659. Never shown to the agent."""
import datetime
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from pipeline import _apply_constraint
from annotated_types import Ge, Len


class Acceptance(unittest.TestCase):
    def test_len_on_a_str_schema_is_native(self):
        schema = _apply_constraint({'type': 'str'}, Len(1, 5))
        self.assertEqual(schema.get('type'), 'str')
        self.assertEqual(schema.get('min_length'), 1)
        self.assertEqual(schema.get('max_length'), 5)

    def test_len_on_a_list_schema_is_native(self):
        schema = _apply_constraint({'type': 'list'}, Len(2, 4))
        self.assertEqual(schema.get('type'), 'list')
        self.assertEqual(schema.get('min_length'), 2)
        self.assertEqual(schema.get('max_length'), 4)

    def test_ge_on_a_datetime_schema_is_native(self):
        bound = datetime.date(2020, 1, 1)
        schema = _apply_constraint({'type': 'datetime'}, Ge(bound))
        self.assertEqual(schema.get('ge'), bound)

    def test_a_non_length_schema_keeps_the_function_check(self):
        schema = _apply_constraint({'type': 'function'}, Len(1, 2))
        self.assertEqual(schema.get('type'), 'function-after')


if __name__ == '__main__':
    unittest.main()
