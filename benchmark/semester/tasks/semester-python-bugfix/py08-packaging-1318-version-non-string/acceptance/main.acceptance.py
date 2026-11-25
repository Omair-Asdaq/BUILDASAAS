"""Acceptance for packaging issue #1318.

Every unparseable input to `Version` must raise `InvalidVersion`, never `TypeError`.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from version import InvalidVersion, Version  # noqa: E402


class Issue1318(unittest.TestCase):
    def test_non_string_inputs_raise_invalid_version(self) -> None:
        for value in (None, 123, b"1.0", ["1", "2"], object()):
            with self.subTest(value=value):
                try:
                    Version(value)
                except InvalidVersion:
                    continue
                except Exception as error:  # noqa: BLE001 - the bug is a TypeError here
                    self.fail(f"Version({value!r}) raised {type(error).__name__}: {error}")
                else:
                    self.fail(f"Version({value!r}) did not raise InvalidVersion")

    def test_invalid_strings_still_raise_invalid_version(self) -> None:
        for value in ("", "not-a-version", "1..2"):
            with self.subTest(value=value):
                with self.assertRaises(InvalidVersion):
                    Version(value)

    def test_valid_versions_still_parse(self) -> None:
        self.assertEqual(str(Version("1.2.3")), "1.2.3")
        self.assertEqual(str(Version("1.0.dev0")), "1.0.dev0")
        self.assertEqual(str(Version("2!1.0+local")), "2!1.0+local")


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
