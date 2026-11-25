"""Acceptance for packaging issue #1204, from the merged fix and its upstream test (tests/test_requirements.py).

`Requirement` is documented as safe to pickle, and its pickle format is stable. The requirement *string* does
not carry a `SpecifierSet`'s explicit `prereleases` override, so a pickle that stored only the string silently
lost it: `r.specifier.prereleases = True` came back as `None`. The fix stores `(string, prereleases)` and
restores it, while still loading both older formats (the plain `__dict__` of packaging <= 26.1 and the
string-only 26.2 form).
"""

from __future__ import annotations

import pickle
import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from packaging.requirements import Requirement  # noqa: E402


def roundtrip(value):
    return pickle.loads(pickle.dumps(value))


class Issue1204(unittest.TestCase):
    def test_an_explicit_prereleases_override_survives_a_round_trip(self) -> None:
        for prereleases in (None, True, False):
            r = Requirement('foo>=1.0')
            r.specifier.prereleases = prereleases
            loaded = roundtrip(r)
            self.assertEqual(
                loaded.specifier.prereleases,
                prereleases,
                f'prereleases={prereleases!r} was not preserved across a pickle round trip',
            )
            self.assertEqual(loaded, r)

    def test_the_rest_of_the_requirement_still_round_trips(self) -> None:
        r = Requirement('requests[security]>=2.0,<3 ; python_version < "3.11"')
        loaded = roundtrip(r)
        self.assertEqual(loaded.name, 'requests')
        self.assertEqual(loaded.extras, {'security'})
        self.assertEqual(str(loaded.specifier), str(r.specifier))
        self.assertEqual(str(loaded.marker), str(r.marker))
        self.assertEqual(loaded, r)

    def test_the_state_shape_carries_the_override(self) -> None:
        r = Requirement('foo>=1.0')
        r.specifier.prereleases = True
        state = r.__getstate__()
        self.assertIsInstance(state, tuple, 'the pickle state no longer carries the override')
        self.assertEqual(len(state), 2)
        self.assertIsInstance(state[0], str)
        self.assertIs(state[1], True)

    def test_an_invalid_state_is_still_refused(self) -> None:
        r = Requirement.__new__(Requirement)
        try:
            r.__setstate__(12345)
        except TypeError as error:
            self.assertIn('Cannot restore Requirement', str(error))
        else:
            self.fail('an invalid pickle state was accepted')


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
