"""Verbatim extraction of pydantic's GenerateSchema._generate_schema_inner from
pydantic/_internal/_generate_schema.py at the pinned revision.

The method inside ``Extracted`` below is upstream unchanged; the rest of the class is a labelled harness
for the collaborators it calls. ``typing_objects`` mirrors the predicates pydantic imports from
``typing_inspection``: two of them are reached by this method, and the shim implements the semantics the
method relies on (a `typing.Self` marker, and `typing.Annotated`'s origin), not a stand-in answer. MIT
licence; see LICENSE.upstream.
"""
from __future__ import annotations

import dataclasses
import inspect
import types
import typing
from enum import Enum
from types import GenericAlias

PydanticUndefined = object()


class SelfMarker:
    """The value a test passes for a resolved ``typing.Self`` annotation."""

    def __repr__(self) -> str:
        return 'Self'


class _TypingObjects:
    """The ``typing_objects`` predicates this method calls, plus the ones its ``match_type`` fallback
    reaches (that method is not part of the extraction, but the dispatch lands in it)."""

    @staticmethod
    def is_self(obj: object) -> bool:
        return isinstance(obj, SelfMarker)

    @staticmethod
    def is_annotated(origin: object) -> bool:
        return origin is typing.Annotated or getattr(origin, '__name__', None) == 'Annotated'

    @staticmethod
    def is_literal(origin: object) -> bool:
        return origin is typing.Literal

    @staticmethod
    def is_any(obj: object) -> bool:
        return obj is typing.Any

    @staticmethod
    def is_final(obj: object) -> bool:
        return typing.get_origin(obj) is typing.Final

    @staticmethod
    def is_typealiastype(obj: object) -> bool:
        return type(obj).__name__ == 'TypeAliasType'

    @staticmethod
    def is_newtype(obj: object) -> bool:
        return hasattr(obj, '__supertype__')

    DEPRECATED_ALIASES_IDS: dict[int, object] = {}


typing_objects = _TypingObjects()


def is_union_origin(origin: object) -> bool:
    """`typing.Union[...]` and PEP 604's `int | None` share the union dispatch."""
    return origin is typing.Union or origin is types.UnionType


class ForwardRef:
    """The ``ForwardRef`` value the method re-resolves; the test registers its resolution."""

    _registry: dict[str, object] = {}

    def __init__(self, arg: str) -> None:
        self.__forward_arg__ = arg

    def __repr__(self) -> str:
        return f"ForwardRef({self.__forward_arg__!r})"


class PydanticRecursiveRef:
    """The recursive-reference marker the method converts to a definition reference."""

    def __init__(self, type_ref: str) -> None:
        self.type_ref = type_ref


def lenient_issubclass(obj: object, cls: type) -> bool:
    try:
        return inspect.isclass(obj) and issubclass(obj, cls)
    except TypeError:
        return False


class core_schema:
    """The schema builder the recursive-reference branch calls."""

    @staticmethod
    def definition_reference_schema(*, schema_ref: str) -> dict[str, object]:
        return {'type': 'definition-ref', 'schema_ref': schema_ref}


class Extracted:
    """Labelled harness for the collaborators, plus the upstream method under test."""

    # --- harness: the collaborators, each with the contract the method relies on ---

    def __init__(self) -> None:
        self.self_type: object | None = None
        self.model_type_stack = _NullStack()
        self._arbitrary_types = False

    def _resolve_self_type(self, obj: object) -> object:
        if self.self_type is None:
            raise TypeError('`typing.Self` is invalid in this context')
        return self.self_type

    def _union_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'union', 'obj': obj}

    def _annotated_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'annotated', 'obj': obj}

    def _literal_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'literal', 'obj': obj}

    def generate_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'generated', 'obj': obj}

    def _resolve_forward_ref(self, obj: object) -> object:
        return ForwardRef._registry[obj.__forward_arg__]

    def _model_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'model', 'obj': obj}

    def match_type(self, obj: object, origin: object) -> dict[str, object]:
        return {'type': 'match', 'obj': obj, 'origin': origin}

    def _arbitrary_type_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'arbitrary', 'obj': obj}

    def _unknown_type_schema(self, obj: object) -> dict[str, object]:
        return {'type': 'unknown', 'obj': obj}

    # --- upstream code under test (appended below) ---
    def _generate_schema_inner(self, obj: Any, origin: Any | None = PydanticUndefined) -> core_schema.CoreSchema:
        if typing_objects.is_self(obj):
            obj = self._resolve_self_type(obj)
            # The resolved type can be a parametrized generic (e.g. `GenericDataclass[int]`),
            # so the origin provided by the caller (computed on `Self`) is stale:
            origin = get_origin(obj)

        origin = origin if origin is not PydanticUndefined else get_origin(obj)

        if is_union_origin(origin):
            return self._union_schema(obj)

        if typing_objects.is_annotated(origin):
            return self._annotated_schema(obj)

        if typing_objects.is_literal(origin):
            return self._literal_schema(obj)

        if isinstance(obj, dict):
            # we assume this is already a valid schema
            return obj  # type: ignore[return-value]

        if isinstance(obj, str):
            obj = ForwardRef(obj)

        if isinstance(obj, ForwardRef):
            return self.generate_schema(self._resolve_forward_ref(obj))

        BaseModel = import_cached_base_model()

        if lenient_issubclass(obj, BaseModel):
            with self.model_type_stack.push(obj):
                return self._model_schema(obj)

        if isinstance(obj, PydanticRecursiveRef):
            return core_schema.definition_reference_schema(schema_ref=obj.type_ref)

        return self.match_type(obj, origin)


class _NullStack:
    """The context manager ``model_type_stack`` supplies."""

    def push(self, obj: object):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc: object) -> None:
        return None


class _BaseModel:
    """The model base the method checks against."""


def import_cached_base_model() -> type:
    return _BaseModel


def get_origin(obj: object) -> object:
    """``typing.get_origin`` with the harness's parametrized stand-in recognised."""
    if isinstance(obj, ParametrizedGeneric):
        return obj.origin
    return typing.get_origin(obj)


class ParametrizedGeneric:
    """``GenericDataclass[int]``-shaped: an origin and its arguments."""

    def __init__(self, origin: type, args: tuple[object, ...]) -> None:
        self.origin = origin
        self.args = args

    def __repr__(self) -> str:
        rendered = ', '.join(getattr(arg, '__name__', repr(arg)) for arg in self.args)
        return f'{self.origin.__name__}[{rendered}]'


class GenericDataclass:
    """The generic model the upstream test parametrizes."""
