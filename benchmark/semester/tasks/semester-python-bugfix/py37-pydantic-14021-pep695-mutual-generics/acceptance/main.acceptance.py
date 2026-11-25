"""Acceptance for pydantic issue #14021, from the merged fix and its upstream test
(tests/test_forward_ref.py: test_pep695_mutually_recursive_generic_models).

With PEP 695 syntax, `class Node[T1](BaseModel): parent: 'Parent[T1] | None'` and
`class Parent[T2](BaseModel): child: 'Node[T2]'` are mutually recursive. When `Parent` is created, `Node[T2]`
already exists and its `parent` annotation is rebuilt during `Parent`'s schema generation — where `T1` must be
resolved from the origin class (`Node`), not from the parametrization's namespace. Before the fix that
rebuild raised `NameError: name 'T1' is not defined`.

This needs Python 3.12's PEP 695 syntax, so the fixture runs on a 3.12 image; the same commit's `TypeVar`
tests are the #11223 fixture.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from pydantic import BaseModel  # noqa: E402


class Node[T1](BaseModel):
    val: T1
    parent: 'Parent[T1] | None' = None


class Parent[T2](BaseModel):
    child: 'Node[T2]'


class Issue14021(unittest.TestCase):
    def test_mutually_recursive_pep695_generics_rebuild(self) -> None:
        # `Node[T2]` is created before `Parent` exists, so `Node`'s `parent` field is rebuilt while
        # `Parent`'s schema is built. `T1` has to be resolved from the origin class `Node`.
        try:
            Parent.model_rebuild()
        except NameError as error:
            self.fail(f'rebuilding a parametrized generic raised NameError: {error}')
        child = Parent(child={'val': 1}).child
        self.assertEqual(child.val, 1)
        self.assertIsNone(child.parent)


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
