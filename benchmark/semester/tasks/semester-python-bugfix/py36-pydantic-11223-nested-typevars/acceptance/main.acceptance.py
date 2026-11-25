"""Acceptance for pydantic issue #11223, from the merged fix and its upstream tests
(tests/test_forward_ref.py: test_nested_model_type_variable_not_substituted_by_parent_typevars_map and
test_parametrized_generic_model_rebuilt_during_schema_generation).

`rebuild_model_fields` recreates a field's annotation from the *stored* one. For a parametrized generic model
the stored annotation mixes names from the origin class with (forward) type arguments, which resolve in
different namespaces; the type-variables map of the enclosing model was also being applied to a nested model
that is not generic at all. The fix evaluates the origin's own annotation in the origin's namespace first.

These are the upstream tests that use `TypeVar`, so they run on this interpreter; the PEP 695 variants in the
same commit need Python 3.12.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from typing import Generic, TypeVar  # noqa: E402

from pydantic import BaseModel, ValidationError  # noqa: E402


class Issue11223(unittest.TestCase):
    def test_nested_model_type_variable_not_substituted_by_parent_typevars_map(self) -> None:
        T = TypeVar('T')

        class Inner(BaseModel):
            x: 'Later[T]'

        class Outer(BaseModel, Generic[T]):
            inner: Inner

        class Later(BaseModel, Generic[T]):
            y: T

        # `Inner` is not generic, so `T` must not be substituted from `Outer[int]`'s map: the field keeps
        # accepting whatever `Later`'s own `T` resolves to (`Any` here), i.e. the raw string.
        self.assertEqual(Outer[int](inner={'x': {'y': 'not_an_int'}}).inner.x.y, 'not_an_int')

    def test_parametrized_generic_model_rebuilt_during_schema_generation(self) -> None:
        T = TypeVar('T')

        class Model(BaseModel, Generic[T]):
            x: 'Later[T]'

        # `x` cannot be evaluated yet; it is rebuilt while building `Main`'s schema.
        ModelInt = Model[int]

        class Later(BaseModel, Generic[T]):
            y: T

        class Main(BaseModel):
            m: ModelInt

        # `Model[int]`'s map must be used, so `y` is an `int` and a string is refused.
        with self.assertRaises(ValidationError):
            Main(m={'x': {'y': 'not_an_int'}})

    def test_the_int_parametrization_accepts_an_int(self) -> None:
        T = TypeVar('T')

        class Model(BaseModel, Generic[T]):
            x: 'Later[T]'

        ModelInt = Model[int]

        class Later(BaseModel, Generic[T]):
            y: T

        class Main(BaseModel):
            m: ModelInt

        self.assertEqual(Main(m={'x': {'y': 3}}).m.x.y, 3)


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
