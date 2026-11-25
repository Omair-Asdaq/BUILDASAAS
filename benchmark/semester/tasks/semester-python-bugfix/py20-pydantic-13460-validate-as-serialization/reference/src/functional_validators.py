"""Verbatim extraction of pydantic's ValidateAs from pydantic/functional_validators.py.

The class below is upstream unchanged at the pinned revision; the labelled harness above it supplies the
core-schema builders it calls and the handler protocol it is typed against. MIT licence; see
LICENSE.upstream.
"""
from __future__ import annotations

from typing import Any, Callable, TypeVar

# --- labelled harness: the core-schema builders and handler protocol (not the code under test) ---


class _GENERATE_SCHEMA_ERRORS(Exception):
    """pydantic's tuple of errors meaning "no core schema can be generated for this type"."""


GENERATE_SCHEMA_ERRORS = (_GENERATE_SCHEMA_ERRORS,)


class GetCoreSchemaHandler:
    """The narrow slice of pydantic's handler this class uses: it returns a core schema for a source."""

    def __call__(self, source: Any) -> dict[str, Any]:
        raise NotImplementedError


class core_schema:
    """The builders ValidateAs calls, with pydantic_core's argument shapes."""

    @staticmethod
    def any_schema() -> dict[str, Any]:
        return {"type": "any"}

    @staticmethod
    def no_info_after_validator_function(
        function: Callable[[Any], Any],
        schema: dict[str, Any] | None = None,
        *,
        serialization: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        result: dict[str, Any] = {"type": "function-after", "function": function}
        if schema is not None:
            result["schema"] = schema
        if serialization is not None:
            result["serialization"] = serialization
        return result

    @staticmethod
    def wrap_serializer_function_ser_schema(
        function: Callable[..., Any], *, schema: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        return {"type": "wrap", "function": function, "schema": schema}


_FromTypeT = TypeVar("_FromTypeT")

class ValidateAs:
    """A helper class to validate a custom type from a type that is natively supported by Pydantic.

    Args:
        from_type: The type natively supported by Pydantic to use to perform validation.
        instantiation_hook: A callable taking the validated type as an argument, and returning
            the populated custom type.

    Example:
        ```python {lint="skip"}
        from typing import Annotated

        from pydantic import BaseModel, TypeAdapter, ValidateAs

        class MyCls:
            def __init__(self, a: int) -> None:
                self.a = a

            def __repr__(self) -> str:
                return f"MyCls(a={self.a})"

        class Model(BaseModel):
            a: int


        ta = TypeAdapter(
            Annotated[MyCls, ValidateAs(Model, lambda v: MyCls(a=v.a))]
        )

        print(ta.validate_python({'a': 1}))
        #> MyCls(a=1)
        ```
    """

    # TODO: make use of PEP 747
    def __init__(self, from_type: type[_FromTypeT], /, instantiation_hook: Callable[[_FromTypeT], Any]) -> None:
        self.from_type = from_type
        self.instantiation_hook = instantiation_hook

    def __get_pydantic_core_schema__(self, source: Any, handler: GetCoreSchemaHandler) -> core_schema.CoreSchema:
        # Lazy import to avoid cycle:
        from pydantic._internal._generate_schema import GENERATE_SCHEMA_ERRORS

        from_type_schema = handler(self.from_type)
        schema = core_schema.no_info_after_validator_function(
            self.instantiation_hook,
            schema=from_type_schema,
        )
        try:
            ser_schema = handler(source)
        except GENERATE_SCHEMA_ERRORS:
            ser_schema = core_schema.any_schema()

        # TODO: pydantic-core currently doesn't accept it, but we should be able to provide an
        # arbitrary core schema for serialization (currently `simple_ser_schema()` can be used,
        # but only allow specifying a specific `'type`). Working around this with a wrap serializer
        # is already done in other parts of the code base, so grep for similar cases when fixing:
        schema['serialization'] = core_schema.wrap_serializer_function_ser_schema(
            function=lambda v, h: h(v), schema=ser_schema
        )
        return schema
