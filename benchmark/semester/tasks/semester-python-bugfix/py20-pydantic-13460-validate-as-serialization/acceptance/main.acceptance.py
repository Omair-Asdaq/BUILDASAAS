"""Acceptance for pydantic issue #13460, from the merged fix and its upstream test
test_validate_as_known_serialization (tests/test_types.py).

ValidateAs(list[int], first_even) on an int field must validate the list and serialise as the int. The
schema returned by __get_pydantic_core_schema__ must carry a serialisation schema derived from the
annotated source type, not only the validator for from_type.
"""

from __future__ import annotations

import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from functional_validators import GetCoreSchemaHandler, ValidateAs  # noqa: E402
from pydantic._internal._generate_schema import (  # noqa: E402
    GENERATE_SCHEMA_ERRORS as IMPORTED_GENERATE_SCHEMA_ERRORS,
)


def first_even(nums: list[int]) -> int:
    for i in nums:
        if i % 2 == 0:
            return i
    raise ValueError("Even not found.")


class _Handler(GetCoreSchemaHandler):
    """Records the types the class asks about and answers with distinguishable schemas."""

    def __init__(self, supported: set[object], fail_for: set[object] | None = None) -> None:
        self.supported = supported
        self.fail_for = fail_for or set()
        self.asked: list[object] = []

    def __call__(self, source):
        self.asked.append(source)
        if source in self.fail_for:
            raise IMPORTED_GENERATE_SCHEMA_ERRORS[0]("no core schema for this type")
        if source in self.supported:
            return {"type": "is-instance", "cls": source}
        return {"type": "any"}


class Issue13460(unittest.TestCase):
    def test_serialization_schema_is_taken_from_the_source_type(self) -> None:
        handler = _Handler(supported={int, list})
        schema = ValidateAs(list, first_even).__get_pydantic_core_schema__(int, handler)

        # Both the validating type and the serialised source type were asked about.
        self.assertIn(int, handler.asked)
        self.assertIn(list, handler.asked)
        self.assertIn("serialization", schema)
        serialization = schema["serialization"]
        self.assertEqual(serialization["type"], "wrap")
        self.assertIsNotNone(serialization.get("schema"))
        # The validating schema is still the one built for from_type.
        self.assertEqual(schema["schema"]["type"], "is-instance")

    def test_an_unserialisable_source_falls_back_to_any(self) -> None:
        handler = _Handler(supported={list}, fail_for={int})
        schema = ValidateAs(list, first_even).__get_pydantic_core_schema__(int, handler)
        self.assertIn("serialization", schema)
        self.assertEqual(schema["serialization"]["schema"], {"type": "any"})

    def test_the_instantiation_hook_is_the_validator(self) -> None:
        handler = _Handler(supported={int, list})
        schema = ValidateAs(list, first_even).__get_pydantic_core_schema__(int, handler)
        self.assertIs(schema["function"], first_even)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
