"""Acceptance for pytest issue #6750.

The first case is a minimal reproduction of the reported behaviour: a bound
method passed with ``cls`` must keep its argument. The second case is the
upstream ``test_getfuncargnames_methods`` from ``testing/python/fixtures.py`` at
the fixed revision.
"""

from __future__ import annotations

import sys
import unittest
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from compat import getfuncargnames  # noqa: E402


class Issue6750(unittest.TestCase):
    def test_bound_method_with_cls_keeps_its_arguments(self) -> None:
        class A:
            def method(self, value):
                raise NotImplementedError()

            @classmethod
            def cm(cls, value):
                raise NotImplementedError()

            @staticmethod
            def sm(value):
                raise NotImplementedError()

        self.assertEqual(getfuncargnames(A().method, cls=A), ("value",))
        self.assertEqual(getfuncargnames(A.cm, cls=A), ("value",))
        self.assertEqual(getfuncargnames(A.sm, cls=A), ("value",))
        self.assertEqual(getfuncargnames(A.method), ("self", "value"))

    def test_upstream_getfuncargnames_methods(self) -> None:
        class A:
            def f(self, arg1, arg2="hello"):
                raise NotImplementedError()

            def g(self, /, arg1, arg2="hello"):
                raise NotImplementedError()

            def h(self, *, arg1, arg2="hello"):
                raise NotImplementedError()

            def j(self, arg1, *, arg2, arg3="hello"):
                raise NotImplementedError()

            def k(self, /, arg1, *, arg2, arg3="hello"):
                raise NotImplementedError()

        self.assertEqual(getfuncargnames(A().f), ("arg1",))
        self.assertEqual(getfuncargnames(A().g), ("arg1",))
        self.assertEqual(getfuncargnames(A().h), ("arg1",))
        self.assertEqual(getfuncargnames(A().j), ("arg1", "arg2"))
        self.assertEqual(getfuncargnames(A().k), ("arg1", "arg2"))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
