"""Verbatim extraction of pydantic's GenerateJsonSchema.kw_arguments_schema from
pydantic/json_schema.py at the pinned revision.

The method inside ``Extracted`` below is upstream unchanged; the *other* methods on the class are a
labelled harness for the five collaborators it calls (the schema registry, the argument name and title
helpers, and the reference resolver). MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

from typing import Any

JsonSchemaValue = dict[str, Any]
CoreSchema = dict[str, Any]


_GENERATED: dict[int, dict[str, Any]] = {}


def register(core_schema: dict[str, Any], generated: dict[str, Any]) -> dict[str, Any]:
    """Register the JSON schema a test's core schema generates; returns the core schema."""
    _GENERATED[id(core_schema)] = generated
    return core_schema


class Extracted:
    """Labelled harness for the collaborators, plus the upstream method under test."""

    # --- harness: the five collaborators, each with the same contract as upstream ---

    def get_argument_name(self, argument: dict[str, Any]) -> str:
        return argument["name"]

    def generate_inner(self, schema: dict[str, Any]) -> dict[str, Any]:
        return dict(_GENERATED[id(schema)])

    def field_title_should_be_set(self, schema: dict[str, Any]) -> bool:
        return True

    def get_title_from_name(self, name: str) -> str:
        return name.title()

    def resolve_ref_schema(self, json_schema: dict[str, Any]) -> dict[str, Any]:
        return json_schema

    # --- upstream code under test (appended below) ---
    def kw_arguments_schema(
        self,
        arguments: list[core_schema.ArgumentsParameter],
        var_kwargs_schema: CoreSchema | None,
        *,
        var_kwargs_mode: core_schema.VarKwargsMode = 'uniform',
    ) -> JsonSchemaValue:
        """Generates a JSON schema that matches a schema that defines a function's keyword arguments.

        Args:
            arguments: The core schema.
            var_kwargs_schema: The core schema of the variadic keyword arguments, if any.
            var_kwargs_mode: How the variadic keyword arguments are validated.

        Returns:
            The generated JSON schema.
        """
        properties: dict[str, JsonSchemaValue] = {}
        required: list[str] = []
        for argument in arguments:
            name = self.get_argument_name(argument)
            argument_schema = self.generate_inner(argument['schema']).copy()
            if 'title' not in argument_schema and self.field_title_should_be_set(argument['schema']):
                argument_schema['title'] = self.get_title_from_name(name)
            properties[name] = argument_schema

            if argument['schema']['type'] != 'default':
                # This assumes that if the argument has a default value,
                # the inner schema must be of type WithDefaultSchema.
                # I believe this is true, but I am not 100% sure
                required.append(name)

        json_schema: JsonSchemaValue = {'type': 'object', 'properties': properties}
        if required:
            json_schema['required'] = required

        if var_kwargs_schema is None:
            json_schema['additionalProperties'] = False
        elif var_kwargs_mode == 'unpacked-typed-dict':
            # The validator validates the extra keyword arguments against the typed dictionary,
            # so its properties are merged with the arguments ones (overlapping names are rejected
            # at schema generation time). The typed dictionary also controls extra keyword arguments.
            # Note: in theory, `resolve_ref_schema()` could fail, but in practice this can't happen
            # as the TypedDict's definition is generated before the arguments schema.
            typed_dict_json_schema = self.resolve_ref_schema(self.generate_inner(var_kwargs_schema))
            properties.update(typed_dict_json_schema.get('properties', {}))
            required.extend(typed_dict_json_schema.get('required', []))
            if required:
                json_schema['required'] = required
            if 'additionalProperties' in typed_dict_json_schema:
                json_schema['additionalProperties'] = typed_dict_json_schema['additionalProperties']
        else:
            additional_properties_schema = self.generate_inner(var_kwargs_schema)
            if additional_properties_schema:
                json_schema['additionalProperties'] = additional_properties_schema
        return json_schema
