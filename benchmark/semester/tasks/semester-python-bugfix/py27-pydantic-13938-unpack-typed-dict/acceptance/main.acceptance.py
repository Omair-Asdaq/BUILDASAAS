"""Acceptance for pydantic issue #13938, from the merged fix and its upstream test
test_json_schema_arguments_var_kwargs_unpacked_typed_dict (tests/test_json_schema.py).

`**kwargs: Unpack[Options]` must appear in the JSON schema of a callable's arguments the way the issue
asks: the typed dictionary's properties are merged with the declared arguments', its `required` names are
merged with the arguments', and its `additionalProperties` (closed / extra-items) is carried over. The
broken method nests the whole typed dictionary under `additionalProperties` and has no way to know that
the variadic keyword arguments are a typed dictionary at all.
"""

from __future__ import annotations

import inspect
import sys
import traceback
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "snapshot" / "src"))

from json_schema import Extracted, register  # noqa: E402


def core(**kwargs):
    return kwargs


class Issue13938(unittest.TestCase):
    def setUp(self) -> None:
        self.subject = Extracted()
        # `name: str = 'job'` — a defaulted string argument.
        self.name_schema = register(
            core(type="default", schema=core(type="str")),
            {"default": "job", "type": "string"},
        )
        # `**kwargs: Unpack[Options]` — the typed dictionary with one required name.
        self.options_schema = register(
            core(type="typed-dict", ref="#/$defs/Options"),
            {
                "type": "object",
                "properties": {"timeout": {"title": "Timeout", "type": "integer"}},
                "required": ["timeout"],
            },
        )
        self.arguments = [{"name": "name", "schema": self.name_schema}]

    def test_unpacked_typed_dict_mode_is_supported(self) -> None:
        # The fix adds the parameter that tells the method the variadic kwargs are a typed dictionary.
        parameters = inspect.signature(Extracted.kw_arguments_schema).parameters
        self.assertIn(
            "var_kwargs_mode",
            parameters,
            "kw_arguments_schema has no way to know the variadic keyword arguments are a typed dictionary",
        )

    def test_typed_dict_properties_are_merged_into_the_arguments(self) -> None:
        schema = self.subject.kw_arguments_schema(
            self.arguments,
            self.options_schema,
            var_kwargs_mode="unpacked-typed-dict",
        )
        self.assertEqual(schema["type"], "object")
        self.assertEqual(
            schema["properties"]["name"], {"default": "job", "type": "string", "title": "Name"}
        )
        # The typed dictionary's properties are merged at the top level, not nested.
        self.assertIn("timeout", schema["properties"])
        self.assertEqual(schema["required"], ["timeout"])
        self.assertNotIn("additionalProperties", schema)

    def test_a_closed_typed_dict_carries_its_additional_properties(self) -> None:
        register(
            self.options_schema,
            {
                "type": "object",
                "properties": {"a": {"title": "A", "type": "integer"}},
                "required": ["a"],
                "additionalProperties": False,
            },
        )
        schema = self.subject.kw_arguments_schema(
            [], self.options_schema, var_kwargs_mode="unpacked-typed-dict"
        )
        self.assertEqual(schema["additionalProperties"], False)
        self.assertEqual(schema["required"], ["a"])

    def test_a_uniform_typed_dict_stays_under_additional_properties(self) -> None:
        uniform = register(core(type="typed-dict", ref="#/$defs/Extra"), {"type": "integer"})
        schema = self.subject.kw_arguments_schema(
            self.arguments, uniform, var_kwargs_mode="uniform"
        )
        self.assertEqual(schema["additionalProperties"], {"type": "integer"})

    def test_no_extra_kwargs_forbids_additional_properties(self) -> None:
        schema = self.subject.kw_arguments_schema(self.arguments, None)
        self.assertEqual(schema["additionalProperties"], False)


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=2).result
    if not result.wasSuccessful():
        traceback.print_exc()
        sys.exit(1)
