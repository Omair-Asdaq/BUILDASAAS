# attrs doesn't recognize ClassVar if not imported in Python 3.14

This snapshot is a verbatim extraction of the upstream file at the verified broken revision.
- Issue: https://github.com/python-attrs/attrs/issues/1575
- Broken revision: `6851ab593cd25f3c14393e9355d57d22bec2a074`
- Fixed revision: `97f8d175656bc03c373a1c9038048a4d312c307c`
- Licence: MIT (see LICENSE.upstream)

The modules named `annotated_types`, `pydantic_core` and `pydantic` are labelled stubs, only so the
extracted module can import. They are not the code under test.
