# ByteSize.human_readable() shows 1024.0KiB instead of 1.0MiB just below a unit boundary

This snapshot is a verbatim extraction of the upstream file at the verified broken revision.
- Issue: https://github.com/pydantic/pydantic/issues/14056
- Broken revision: `66d175c471f34404aabec5e223fb1791b3780ae9`
- Fixed revision: `e22d85f0af6dbd083e5dccaaa213f6b4ee9946b8`
- Licence: MIT (see LICENSE.upstream)

The modules named `annotated_types`, `pydantic_core` and `pydantic` are labelled stubs, only so the
extracted module can import. They are not the code under test.
