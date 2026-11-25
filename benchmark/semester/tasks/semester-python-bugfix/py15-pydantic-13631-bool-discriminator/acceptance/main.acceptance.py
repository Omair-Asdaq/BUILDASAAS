"""Acceptance for pydantic issue #13631.

A tagged union discriminated by a ``bool`` must map the two choices under the JSON spelling
``"true"``/``"false"``, because a serialized payload carries booleans, not Python's ``True``/``False``
repr. Other choice keys keep their existing spelling.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from enum import Enum
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from tagged_union import Harness  # noqa: E402


class Shade(Enum):
    LIGHT = "light"
    DARK = "dark"


def choice(json_schema):
    return {"json": json_schema}


class Issue13631(unittest.TestCase):
    def test_bool_choices_use_the_json_spelling(self) -> None:
        harness = Harness()
        schema = {
            "choices": {True: choice({"type": "boolean", "const": True}), False: choice({"type": "boolean", "const": False})},
            "discriminator": "enabled",
        }
        result = harness.tagged_union_schema(schema)
        self.assertEqual(set(result["discriminator"]["mapping"]), {"true", "false"})
        self.assertEqual(
            result["discriminator"]["mapping"]["true"], {"type": "boolean", "const": True}
        )
        self.assertEqual(
            result["discriminator"]["mapping"]["false"], {"type": "boolean", "const": False}
        )

    def test_enum_choices_still_use_the_value(self) -> None:
        harness = Harness()
        schema = {"choices": {Shade.LIGHT: choice({"const": "light"})}, "discriminator": "shade"}
        result = harness.tagged_union_schema(schema)
        self.assertEqual(list(result["discriminator"]["mapping"]), ["light"])

    def test_integer_choices_keep_their_string_form(self) -> None:
        harness = Harness()
        schema = {"choices": {1: choice({"const": 1}), 2: choice({"const": 2})}, "discriminator": "kind"}
        result = harness.tagged_union_schema(schema)
        self.assertEqual(set(result["discriminator"]["mapping"]), {"1", "2"})


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
