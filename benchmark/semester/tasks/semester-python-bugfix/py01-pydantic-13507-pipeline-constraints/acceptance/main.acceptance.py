"""Hidden acceptance, derived from the issue and the merged fix #13516. Never shown to the agent."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'snapshot' / 'src'))

from pipeline import _apply_constraint
from annotated_types import Ge, Gt, Le, Lt, MultipleOf


class Acceptance(unittest.TestCase):
    def test_float_schema_takes_an_int_ge(self):
        schema = _apply_constraint({'type': 'float'}, Ge(0))
        self.assertEqual(schema.get('ge'), 0)

    def test_int_schema_takes_a_float_ge(self):
        schema = _apply_constraint({'type': 'int'}, Ge(0.0))
        self.assertEqual(schema.get('ge'), 0.0)

    def test_decimal_schema_takes_an_int_multiple(self):
        schema = _apply_constraint({'type': 'decimal'}, MultipleOf(2))
        self.assertEqual(schema.get('multiple_of'), 2)

    def test_chained_ge_and_le_are_both_kept(self):
        schema = _apply_constraint(_apply_constraint({'type': 'int'}, Ge(1)), Le(100))
        self.assertEqual(schema.get('ge'), 1)
        self.assertEqual(schema.get('le'), 100)

    def test_a_non_numeric_schema_still_gets_a_function_check(self):
        schema = _apply_constraint({'type': 'function'}, Gt(0))
        self.assertEqual(schema.get('type'), 'function-after')

    def test_float_lt_keeps_its_bound(self):
        schema = _apply_constraint({'type': 'float'}, Lt(1))
        self.assertEqual(schema.get('lt'), 1)


if __name__ == '__main__':
    unittest.main()
