"""Acceptance for werkzeug issue #3127, from the merged fix's upstream test (tests/test_http.py).

A WWW-Authenticate value with no parameters must serialise as the bare scheme, not with a trailing space:
the broken code returned ``f"{self.type.title()} {quote_header_value(...)}"`` unconditionally and emitted
"Bearer " for an empty parameter mapping.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from werkzeug_auth import WWWAuthenticate  # noqa: E402


class Issue3127(unittest.TestCase):
    def test_bearer_with_no_parameters_has_no_trailing_space(self) -> None:
        wa = WWWAuthenticate("bearer")
        self.assertEqual(wa.to_header(), "Bearer")

    def test_basic_realm_still_serialises(self) -> None:
        wa = WWWAuthenticate.from_header('Basic realm="WallyWorld"')
        self.assertEqual(wa.type, "basic")
        wa.realm = "Foo Bar"
        self.assertEqual(wa.to_header(), 'Basic realm="Foo Bar"')

    def test_digest_parameters_still_serialise(self) -> None:
        wa = WWWAuthenticate.from_header('Digest realm="testrealm@host.com"')
        self.assertEqual(wa.type, "digest")
        self.assertIn('realm="testrealm@host.com"', wa.to_header())

    def test_a_token_still_serialises(self) -> None:
        wa = WWWAuthenticate.from_header("Bearer abc123")
        self.assertEqual(wa.token, "abc123")
        self.assertEqual(wa.to_header(), "Bearer abc123")


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
