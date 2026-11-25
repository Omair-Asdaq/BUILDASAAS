from __future__ import annotations

from typing import Any, Generic, Literal, Protocol, TypeVar

from pydantic_core import CoreSchema, SchemaSerializer, SchemaValidator

from errors import PydanticErrorCodes, PydanticUserError
from plugin._schema_validator import PluggableSchemaValidator

ValSer = TypeVar('ValSer', bound=SchemaValidator | PluggableSchemaValidator | SchemaSerializer)
T = TypeVar('T')
T_co = TypeVar('T_co', covariant=True)

class AttemptRebuild(Protocol[T_co]):
    def __call__(self, *, parent_namespace_depth: int = ...) -> T_co | None: ...



class MockValSer(Generic[ValSer]):
    """Mocker for `pydantic_core.SchemaValidator` or `pydantic_core.SchemaSerializer` which optionally attempts to
    rebuild the thing it's mocking when one of its methods is accessed and raises an error if that fails.
    """

    __slots__ = '_error_message', '_code', '_val_or_ser', '_attempt_rebuild'

    def __init__(
        self,
        error_message: str,
        *,
        code: PydanticErrorCodes,
        val_or_ser: Literal['validator', 'serializer'],
        attempt_rebuild: AttemptRebuild[ValSer] | None = None,
    ) -> None:
        self._error_message = error_message
        self._val_or_ser = SchemaValidator if val_or_ser == 'validator' else SchemaSerializer
        self._code: PydanticErrorCodes = code
        self._attempt_rebuild = attempt_rebuild

    def __getattr__(self, item: str) -> None:
        __tracebackhide__ = True
        # A slot name only reaches `__getattr__()` if it was never set, i.e. the instance was created without `__init__()`
        # (when copying/unpickling).
        if item in MockValSer.__slots__:
            raise AttributeError(item)
        if self._attempt_rebuild:
            val_ser = self._attempt_rebuild()
            if val_ser is not None:
                return getattr(val_ser, item)

        # raise an AttributeError if `item` doesn't exist
        getattr(self._val_or_ser, item)
        raise PydanticUserError(self._error_message, code=self._code)

    def rebuild(self, *, parent_namespace_depth: int = 5) -> ValSer | None:
        if self._attempt_rebuild:
            val_ser = self._attempt_rebuild(parent_namespace_depth=parent_namespace_depth)
            if val_ser is not None:
                return val_ser
            else:
                raise PydanticUserError(self._error_message, code=self._code)
        return None

