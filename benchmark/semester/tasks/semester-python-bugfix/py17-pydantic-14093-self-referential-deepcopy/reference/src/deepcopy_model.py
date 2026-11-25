"""Verbatim extraction of ``BaseModel.model_copy``, ``__copy__`` and ``__deepcopy__`` from pydantic at
the pinned broken revision for issue #14093. The method bodies are upstream unchanged; the few names
they need are a labelled harness. MIT licence; see LICENSE.upstream.
"""
from __future__ import annotations

from copy import copy, deepcopy
from typing import Any, Dict, Mapping, Self


class _PydanticUndefinedType:
    def __repr__(self) -> str:
        return 'PydanticUndefined'


PydanticUndefined = _PydanticUndefinedType()


def _object_setattr(obj: object, name: str, value: Any) -> None:
    object.__setattr__(obj, name, value)

class Extracted:
    __slots__ = ()

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Self:
        """!!! abstract "Usage Documentation"
            [`model_copy`](../concepts/models.md#model-copy)

        Returns a copy of the model.

        !!! note
            The underlying instance's [`__dict__`][object.__dict__] attribute is copied. This
            might have unexpected side effects if you store anything in it, on top of the model
            fields (e.g. the value of [cached properties][functools.cached_property]).

        Args:
            update: A mapping of values to update the copied model. Updates are *not*
                applied recursively, and no validation is performed on updated values.
                Only the known fields are updated (if unknown keys are being passed and
                the model has [`extra`][pydantic.ConfigDict.extra] set to `'allow'`, they
                are added as extra data).
            deep: Whether a [deep copy][copy.deepcopy] of the model should be performed.

        Returns:
            New model instance.
        """
        if deep and update:
            # Only deep copy the fields that won't be updated:
            copied = self.__copy__()

            # As we make separate `deepcopy()` calls, use a shared memo:
            memo: dict[int, Any] = {id(self): copied}

            # Selectively deepcopy fields that are not being updated:
            for k, v in copied.__dict__.items():
                if k not in update:
                    copied.__dict__[k] = deepcopy(v, memo)  # pyright: ignore[reportIndexIssue] (https://github.com/microsoft/pyright/issues/11548)
            if copied.__pydantic_extra__ is not None:
                for k, v in copied.__pydantic_extra__.items():
                    if k not in update:
                        copied.__pydantic_extra__[k] = deepcopy(v, memo)
            if copied.__pydantic_private__ is not None:
                # Same logic as `BaseModel.__deepcopy__()`:
                copied.__pydantic_private__ = deepcopy(
                    {k: v for k, v in copied.__pydantic_private__.items() if v is not PydanticUndefined},
                    memo,
                )
        else:
            copied = self.__deepcopy__() if deep else self.__copy__()

        if update:
            if self.model_config.get('extra') == 'allow':
                for k, v in update.items():
                    if k in self.__pydantic_fields__:
                        copied.__dict__[k] = v  # pyright: ignore[reportIndexIssue] (https://github.com/microsoft/pyright/issues/11548)
                    else:
                        if copied.__pydantic_extra__ is None:
                            copied.__pydantic_extra__ = {}
                        copied.__pydantic_extra__[k] = v
            else:
                copied.__dict__.update(update)  # pyright: ignore[reportAttributeAccessIssue] (https://github.com/microsoft/pyright/issues/11548)

            copied.__pydantic_fields_set__.update(update.keys())

        return copied

    def __copy__(self) -> Self:
        """Returns a shallow copy of the model."""
        cls = type(self)
        m = cls.__new__(cls)
        _object_setattr(m, '__dict__', copy(self.__dict__))
        _object_setattr(m, '__pydantic_extra__', copy(self.__pydantic_extra__))
        _object_setattr(m, '__pydantic_fields_set__', copy(self.__pydantic_fields_set__))

        if not hasattr(self, '__pydantic_private__') or self.__pydantic_private__ is None:
            _object_setattr(m, '__pydantic_private__', None)
        else:
            _object_setattr(
                m,
                '__pydantic_private__',
                {k: v for k, v in self.__pydantic_private__.items() if v is not PydanticUndefined},
            )

        return m

    def __deepcopy__(self, memo: Dict[int, Any] | None = None) -> Self:  # noqa: UP006
        """Returns a deep copy of the model."""
        if memo is None:
            memo = {}
        cls = type(self)
        m = cls.__new__(cls)
        memo[id(self)] = m
        _object_setattr(m, '__dict__', deepcopy(self.__dict__, memo=memo))
        _object_setattr(m, '__pydantic_extra__', deepcopy(self.__pydantic_extra__, memo=memo))
        # This next line doesn't need a deepcopy because __pydantic_fields_set__ is a set[str],
        # and attempting a deepcopy would be marginally slower.
        _object_setattr(m, '__pydantic_fields_set__', copy(self.__pydantic_fields_set__))

        if not hasattr(self, '__pydantic_private__') or self.__pydantic_private__ is None:
            _object_setattr(m, '__pydantic_private__', None)
        else:
            _object_setattr(
                m,
                '__pydantic_private__',
                deepcopy({k: v for k, v in self.__pydantic_private__.items() if v is not PydanticUndefined}, memo=memo),
            )

        return m

class Model(Extracted):
    """Labelled stand-in exposing the attributes the extracted methods copy."""

    __slots__ = '__dict__', '__pydantic_fields_set__', '__pydantic_extra__', '__pydantic_private__'

    model_config = {'extra': 'allow'}
    __pydantic_fields__: dict[str, object] = {}

    def __init__(self, **fields: object) -> None:
        object.__setattr__(self, '__dict__', dict(fields))
        object.__setattr__(self, '__pydantic_extra__', None)
        object.__setattr__(self, '__pydantic_fields_set__', set(fields))
        object.__setattr__(self, '__pydantic_private__', None)
