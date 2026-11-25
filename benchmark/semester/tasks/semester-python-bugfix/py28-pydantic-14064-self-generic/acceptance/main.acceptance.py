"""Acceptance for pydantic issue #14064, from the merged fix and its upstream test
test_self_type_in_parametrized_generic_dataclass (tests/test_types_self.py).

A field annotated ``ref: Self | None`` inside a *parametrized generic* dataclass (`SelfRef[int]`) must be
resolved against the parametrization. The caller computes `origin` from `typing.Self`, which is stale once
`Self` has been replaced by the parametrized generic (`SelfRef[int]`), so the method has to recompute the
origin after resolving `Self`. Without that, the resolved generic is not recognised and the recursive field
collapses to an unknown schema instead of referring back to the model.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from generate_schema import (  # noqa: E402
    Extracted,
    GenericDataclass,
    ParametrizedGeneric,
    SelfMarker,
)


class Issue14064(unittest.TestCase):
    def setUp(self) -> None:
        self.subject = Extracted()
        self.self_ref = ParametrizedGeneric(GenericDataclass, (int,))
        # `Self` resolves to the parametrized generic the field belongs to.
        self.subject.self_type = self.self_ref
        self.self_annotation = SelfMarker()

    def test_a_self_field_inside_a_parametrized_generic_resolves_to_its_origin(self) -> None:
        # The caller passed an origin computed on `Self`, which is stale: `Self` now means
        # `GenericDataclass[int]`, and its origin must be recomputed from the resolved value.
        schema = self.subject._generate_schema_inner(self.self_annotation, origin=SelfMarker)
        self.assertEqual(schema['type'], 'match')
        self.assertEqual(schema['obj'], self.self_ref)
        self.assertIs(
            schema['origin'],
            GenericDataclass,
            'the origin was not recomputed after Self resolved to a parametrized generic',
        )

    def test_an_absent_origin_is_computed_from_the_object(self) -> None:
        schema = self.subject._generate_schema_inner(self.self_ref, origin=object())
        # `PydanticUndefined` is the sentinel for "not supplied"; anything else is used as given.
        self.assertEqual(schema['type'], 'match')
        self.assertEqual(schema['obj'], self.self_ref)

    def test_a_plain_union_is_still_a_union(self) -> None:
        import typing

        schema = self.subject._generate_schema_inner(int | None)
        self.assertEqual(schema['type'], 'union')

    def test_a_dict_is_assumed_to_be_a_schema(self) -> None:
        schema = self.subject._generate_schema_inner({'type': 'int'})
        self.assertEqual(schema, {'type': 'int'})

    def test_a_recursive_reference_is_a_definition_reference(self) -> None:
        from generate_schema import PydanticRecursiveRef

        schema = self.subject._generate_schema_inner(PydanticRecursiveRef('#/$defs/Model'))
        self.assertEqual(schema, {'type': 'definition-ref', 'schema_ref': '#/$defs/Model'})


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
