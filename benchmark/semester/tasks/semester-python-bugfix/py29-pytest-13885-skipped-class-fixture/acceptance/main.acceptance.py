"""Acceptance for pytest issue #13885, from the merged fix and its upstream test (testing/test_unittest.py).

A `unittest.TestCase` subclass decorated with `@unittest.skip` / `@unittest.skipIf` used to run its
autouse fixtures before the skip took effect, so a class-scoped autouse fixture executed even though every
test in the class was skipped. The fix registers an autouse class-scoped fixture that raises `skip.Exception`
with the class's own reason, so the skip happens before the other autouse fixtures run.

The test drives the registered fixture the way pytest's fixture manager would: it looks it up by name,
checks it is autouse and class-scoped, and calls it to prove it skips with the recorded reason.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from unittest_skip import Extracted, FixtureRequest, skip  # noqa: E402


@unittest.skip('no backend available')
class SkippedByDecorator:
    pass


class FixtureRegistration(unittest.TestCase):
    def setUp(self) -> None:
        self.subject = Extracted()

    def registered(self, name_suffix: str):
        matches = [
            entry
            for entry in self.subject.session._fixturemanager.registered
            if entry['name'].endswith(name_suffix)
        ]
        self.assertEqual(len(matches), 1, f'expected one registration ending {name_suffix!r}')
        return matches[0]

    def test_the_skip_fixture_is_registered_autouse_at_class_scope(self) -> None:
        register = getattr(self.subject, '_register_unittest_skip_fixture', None)
        if register is None:
            self.fail('a skipped unittest class has no skip fixture: its autouse fixtures still run')
        register(SkippedByDecorator)
        entry = self.registered(SkippedByDecorator.__qualname__)
        self.assertTrue(entry['autouse'], 'the registered fixture is not autouse')
        self.assertEqual(entry['scope'], 'class')
        self.assertEqual(entry['nodeid'], self.subject.nodeid)
        self.assertTrue(callable(entry['func']))

    def test_the_registered_fixture_raises_the_class_reason(self) -> None:
        register = getattr(self.subject, '_register_unittest_skip_fixture', None)
        if register is None:
            self.fail('a skipped unittest class has no skip fixture: its autouse fixtures still run')
        register(SkippedByDecorator)
        entry = self.registered(SkippedByDecorator.__qualname__)
        try:
            entry['func'](FixtureRequest())
        except skip.Exception as error:
            self.assertEqual(error.msg, 'no backend available')
            self.assertTrue(error._use_item_location)
        else:
            self.fail('the skip fixture returned instead of raising skip.Exception')


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
