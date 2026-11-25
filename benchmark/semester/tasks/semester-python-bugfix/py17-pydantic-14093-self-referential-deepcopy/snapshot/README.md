# self-referential deep copy

This snapshot is a verbatim extraction of `BaseModel.model_copy`, `__copy__` and `__deepcopy__` at the
verified broken revision. The `Model` class is a labelled harness exposing the attributes the methods
copy; it is not the code under test.

- Issue: https://github.com/pydantic/pydantic/issues/14093
- Broken revision: `200f8a1d54639568c9dbcca59f5e6e7e866990d6`
- Fixed revision: `43e992d405df3cdab633e2af182d2e6b6d12f6a2`
- Licence: MIT (see LICENSE.upstream)
