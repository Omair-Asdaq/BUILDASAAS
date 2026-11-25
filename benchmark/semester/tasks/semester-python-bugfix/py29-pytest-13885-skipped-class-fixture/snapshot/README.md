# Fixture executed even if all tests are skipped

This snapshot is a verbatim extraction of `UnitTestCase._register_unittest_skip_fixture` from
`src/_pytest/unittest.py` at the verified broken revision — the broken revision has no such method, which is
the defect. The rest of the class is a labelled harness for the fixture manager and the two pytest
exceptions; it is not the code under test.

- Issue: https://github.com/pytest-dev/pytest/issues/13885
- Broken revision: `0a4f8891de22ae9bbf7f89252f64ba50080bbedb`
- Fixed revision: `62ca642621c0888b044ac5f663c78e86de063887`
- Licence: MIT (see LICENSE.upstream)
