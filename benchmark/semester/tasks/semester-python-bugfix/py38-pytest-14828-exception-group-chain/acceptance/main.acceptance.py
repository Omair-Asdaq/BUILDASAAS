"""Acceptance for pytest issue #14828, from the merged fix's upstream tests
(testing/code/test_excinfo.py: test_exc_chain_repr_exception_group_with_cause,
test_exc_chain_repr_exception_group_with_context, test_exc_chain_repr_nested_exception_group_with_cause).

`ExceptionInfo.getrepr()` walks an exception's cause/context chain. An `ExceptionGroup` also carries its
members, and Python's own `format_exception` prints the group's cause too — so the group's cause chain was
rendered twice: once by the group itself and once by pytest's chain walk. The fix stops the walk at the group,
so each cause and each member appears exactly once.

The output assertions are the upstream ones, verbatim: a count of exactly one for every message.
"""

from __future__ import annotations

import io
import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from _pytest._code.code import ExceptionInfo  # noqa: E402
from _pytest._io import TerminalWriter  # noqa: E402


def render(excinfo: ExceptionInfo[BaseException]) -> str:
    """Render the representation to plain text, exactly as the upstream test does."""
    representation = excinfo.getrepr()
    file = io.StringIO()
    writer = TerminalWriter(file=file)
    writer.hasmarkup = False
    representation.toterminal(writer)
    return file.getvalue()


class Issue14828(unittest.TestCase):
    def test_exception_group_with_cause_prints_it_once(self) -> None:
        try:
            try:
                raise RuntimeError('original cause')
            except RuntimeError as cause:
                raise ExceptionGroup('group', [ValueError('inner')]) from cause
        except ExceptionGroup:
            excinfo = ExceptionInfo.from_current()

        output = render(excinfo)
        self.assertEqual(output.count('RuntimeError: original cause'), 1, output)
        self.assertEqual(output.count('ExceptionGroup: group'), 1, output)
        self.assertEqual(output.count('ValueError: inner'), 1, output)
        self.assertEqual(output.count('The above exception was the direct cause'), 1, output)

    def test_exception_group_with_context_prints_it_once(self) -> None:
        exc1 = RuntimeError('implicit context')
        try:
            raise exc1
        except RuntimeError as context:
            group = ExceptionGroup('group', [ValueError('inner')])
            group.__context__ = context
        try:
            raise group
        except ExceptionGroup:
            excinfo = ExceptionInfo.from_current()

        output = render(excinfo)
        self.assertEqual(output.count('RuntimeError: implicit context'), 1, output)
        self.assertEqual(output.count('During handling of the above exception'), 1, output)

    def test_nested_exception_group_with_cause_prints_it_once(self) -> None:
        try:
            try:
                raise RuntimeError('root cause')
            except RuntimeError as cause:
                raise ExceptionGroup('outer', [ExceptionGroup('inner', [ValueError('v')])]) from cause
        except ExceptionGroup:
            excinfo = ExceptionInfo.from_current()

        output = render(excinfo)
        self.assertEqual(output.count('RuntimeError: root cause'), 1, output)
        self.assertEqual(output.count('The above exception was the direct cause'), 1, output)


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
