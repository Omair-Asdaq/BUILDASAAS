"""Acceptance for pydantic issue #13971, from the merged fix's upstream test
test_json_schema_mode_override_nested_cache_key (tests/test_json_schema.py).

`ConfigDict(json_schema_mode_override='validation')` makes a model generate its *validation* schema whatever
mode the request names, and a nested class without an override keeps the mode of the request that reached it.
The broken `generate_inner` pushed the class config onto the stack only *after* the definitions-cache lookup,
so the entry was keyed by the requested mode rather than the mode actually used, and whichever mode happened
to generate a class first was served for every later request — the result depended on the order of the
requests.

The contract below is the upstream test's, asserted in both request orders.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from pydantic import BaseModel, ConfigDict, computed_field  # noqa: E402
from pydantic.json_schema import models_json_schema  # noqa: E402


class Inner(BaseModel):
    a: int = 0

    @computed_field
    @property
    def c(self) -> int:
        return 1


class Outer(BaseModel):
    model_config = ConfigDict(json_schema_mode_override='validation')

    inner: Inner


class Issue13971(unittest.TestCase):
    def check(self, reverse: bool) -> None:
        inputs: list[tuple[type[BaseModel], str]] = [
            (Outer, 'serialization'),
            (Inner, 'validation'),
        ]
        if reverse:
            inputs.reverse()

        mapping, schema = models_json_schema(inputs)

        self.assertEqual(mapping[(Inner, 'validation')], {'$ref': '#/$defs/Inner-Input'})
        self.assertEqual(schema['$defs']['Inner-Input'], Inner.model_json_schema(mode='validation'))
        # `Inner` sets no override, so it uses the mode the *enclosing generation* was requested with.
        self.assertEqual(
            schema['$defs']['Outer']['properties']['inner'],
            {'$ref': '#/$defs/Inner-Output'},
        )
        self.assertEqual(schema['$defs']['Inner-Output'], Inner.model_json_schema(mode='serialization'))

    def test_the_cache_key_is_correct_in_request_order(self) -> None:
        self.check(reverse=False)

    def test_the_cache_key_is_correct_in_the_reverse_order(self) -> None:
        self.check(reverse=True)


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
