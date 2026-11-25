"""Acceptance for packaging issue #1500, from the merged fix's upstream test (tests/test_requirements.py).

A specifier list that contains a ``===`` arbitrary-equality item must still be parsed by SpecifierSet, even
when the item is followed by a comma and further specifiers or whitespace. Before the fix
_try_parse_specifier_set returned None for any text containing "===", so the fallback version_many path
split the text and Requirement() rejected strings the PEP 508 grammar accepts.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from packaging.requirements import Requirement  # noqa: E402


CASES = [
    "===bar===",
    "===arbitrarystring,>=1",
    ">=1,===arbitrarystring",
    "===arbitrarystring,>= 1",
    "===arbitrarystring, >=1",
    "===arbitrarystring , != 1.0",
    " (===arbitrarystring,>= 1)",
]

# The marker form is accepted and parses the same specifier list before the ";".
MARKER_CASE = "===arbitrarystring,>= 1 ; python_version >= '3'"


class Issue1500(unittest.TestCase):
    def test_a_single_arbitrary_equality_item_is_accepted(self) -> None:
        # Before the fix this raised InvalidRequirement: a single-item list containing "===" was
        # refused the SpecifierSet fast path, parsed as a version_many, matched the PAD rule and
        # was reported as "Expected end or semicolon".
        accepted = 0
        for specifier in ("===bar===", "===arbitrarystring", " ===arbitrarystring", "===arbitrarystring  "):
            try:
                req = Requirement(f"foo{specifier}")
            except Exception as error:  # noqa: BLE001 - the broken revision raises InvalidRequirement
                self.fail(f"foo{specifier} was rejected: {error}")
            self.assertEqual(req.specifier, specifier.strip())
            accepted += 1
        self.assertEqual(accepted, 4)

    def test_multi_item_lists_are_accepted(self) -> None:
        accepted = 0
        for specifier in CASES:
            try:
                req = Requirement(f"foo{specifier}")
            except Exception as error:  # noqa: BLE001 - the broken revision raises InvalidRequirement
                self.fail(f"foo{specifier} was rejected: {error}")
            self.assertEqual(req.specifier, specifier.strip(" ()"))
            accepted += 1
        self.assertEqual(accepted, len(CASES))

    def test_a_marker_still_follows_an_arbitrary_equality_item(self) -> None:
        try:
            req = Requirement(f"foo{MARKER_CASE}")
        except Exception as error:  # noqa: BLE001 - the broken revision rejects the marker form
            self.fail(f"foo{MARKER_CASE} was rejected: {error}")
        self.assertEqual(req.specifier, "===arbitrarystring,>= 1")
        self.assertEqual(str(req.marker), 'python_version >= "3"')

    def test_the_item_is_kept_verbatim(self) -> None:
        req = Requirement("foo ===arbitrarystring,>=1")
        self.assertIn("===arbitrarystring", str(req.specifier))
        self.assertTrue(any(spec.operator == "===" for spec in req.specifier))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
