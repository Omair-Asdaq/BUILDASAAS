"""Verbatim extraction of ``GenerateJsonSchema.tagged_union_schema`` from pydantic at the pinned
broken revision for issue #13631. The method body is upstream unchanged; the small names around it
are a labelled harness so the method can run without the rest of pydantic. MIT licence; see
LICENSE.upstream.
"""
from __future__ import annotations

from enum import Enum
from typing import Any

JsonSchemaValue = dict[str, Any]


class PydanticOmit(Exception):
    """Labelled stand-in for pydantic's PydanticOmit."""


class PydanticInvalidForJsonSchema(Exception):
    """Labelled stand-in for pydantic's PydanticInvalidForJsonSchema."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def _deduplicate_schemas(schemas: list[JsonSchemaValue]) -> list[JsonSchemaValue]:
    deduplicated = []
    for schema in schemas:
        if schema not in deduplicated:
            deduplicated.append(schema)
    return deduplicated

class Extracted:
    def tagged_union_schema(self, schema: core_schema.TaggedUnionSchema) -> JsonSchemaValue:
        """Generates a JSON schema that matches a schema that allows values matching any of the given schemas, where
        the schemas are tagged with a discriminator field that indicates which schema should be used to validate
        the value.

        Args:
            schema: The core schema.

        Returns:
            The generated JSON schema.
        """
        generated: dict[str, JsonSchemaValue] = {}
        for k, v in schema['choices'].items():
            if isinstance(k, Enum):
                k = k.value
            elif isinstance(k, bool):
                # Use the JSON representation so that the discriminator mapping
                # can be matched against the serialized payload value
                k = 'true' if k else 'false'
            try:
                # Use str(k) since keys must be strings for json; while not technically correct,
                # it's the closest that can be represented in valid JSON
                generated[str(k)] = self.generate_inner(v).copy()
            except PydanticOmit:
                continue
            except PydanticInvalidForJsonSchema as exc:
                self.emit_warning('skipped-choice', exc.message)

        one_of_choices = _deduplicate_schemas(generated.values())
        json_schema: JsonSchemaValue = {'oneOf': one_of_choices}

        # This reflects the v1 behavior; TODO: we should make it possible to exclude OpenAPI stuff from the JSON schema
        openapi_discriminator = self._extract_discriminator(schema, one_of_choices)
        if openapi_discriminator is not None:
            json_schema['discriminator'] = {
                'propertyName': openapi_discriminator,
                'mapping': {k: v.get('$ref', v) for k, v in generated.items()},
            }

        return json_schema

"""Labelled harness for the extracted ``tagged_union_schema`` method."""
from typing import Any

JsonSchemaValue = dict[str, Any]


class Harness(Extracted):
    def __init__(self) -> None:
        self.warnings: list[tuple[str, str]] = []

    def generate_inner(self, schema: Any) -> JsonSchemaValue:
        return schema['json']

    def emit_warning(self, kind: str, message: str) -> None:
        self.warnings.append((kind, message))

    def _extract_discriminator(self, schema: Any, one_of_choices: list[JsonSchemaValue]) -> str | None:
        discriminator = schema.get('discriminator')
        return discriminator if isinstance(discriminator, str) else None
