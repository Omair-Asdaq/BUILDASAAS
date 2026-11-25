"""A labelled stub for the annotated-types package, only so the extracted module can import."""
from dataclasses import dataclass

@dataclass(frozen=True)
class Gt:
    gt: object

@dataclass(frozen=True)
class Ge:
    ge: object

@dataclass(frozen=True)
class Lt:
    lt: object

@dataclass(frozen=True)
class Le:
    le: object

@dataclass(frozen=True)
class Len:
    min_length: object = None
    max_length: object = None

@dataclass(frozen=True)
class MultipleOf:
    multiple_of: object

@dataclass(frozen=True)
class Timezone:
    tz: object

@dataclass(frozen=True)
class Interval:
    gt: object = None
    ge: object = None
    lt: object = None
    le: object = None

@dataclass(frozen=True)
class Predicate:
    func: object

from typing import Protocol, runtime_checkable

@runtime_checkable
class SupportsGt(Protocol):
    def __gt__(self, other: object) -> bool: ...

@runtime_checkable
class SupportsGe(Protocol):
    def __ge__(self, other: object) -> bool: ...

@runtime_checkable
class SupportsLt(Protocol):
    def __lt__(self, other: object) -> bool: ...

@runtime_checkable
class SupportsLe(Protocol):
    def __le__(self, other: object) -> bool: ...

@runtime_checkable
class SupportsMod(Protocol):
    def __mod__(self, other: object) -> object: ...

@runtime_checkable
class SupportsDiv(Protocol):
    def __truediv__(self, other: object) -> object: ...
