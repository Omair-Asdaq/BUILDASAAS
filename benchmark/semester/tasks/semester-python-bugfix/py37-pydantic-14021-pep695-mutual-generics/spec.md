# `model_rebuild()` fails with NameError on PEP 695 generic models with forward references

Issue 14021 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/14021), fixed by merged PR
#14054 — the same commit as #11223, whose `TypeVar` tests are a separate task.

With PEP 695 syntax `class Node[T1](BaseModel): parent: 'Parent[T1] | None'` and
`class Parent[T2](BaseModel): child: 'Node[T2]'` are mutually recursive. When `Parent` is created, `Node[T2]`
already exists and its `parent` annotation is rebuilt during `Parent`'s schema generation, where `T1` must be
resolved from the *origin* class rather than the parametrization's namespace; the broken rebuild raised
`NameError: name 'T1' is not defined`.

This needs Python 3.12's PEP 695 syntax, so the fixture is measured on a 3.12 image (the sandbox Dockerfile
takes `PYTHON_VERSION`); the default 3.11 image cannot parse the module at all and the gate would say so.

Repair the extracted package. The whole `pydantic/` tree is copied verbatim at each revision.
