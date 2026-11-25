# pytest.approx does not raise in mixed data type nested structures

This snapshot is a verbatim extraction of `ApproxSequenceLike.__init__` and the `_is_nested_container`
helper from `src/_pytest/approx.py` at the verified broken revision, de-indented one level. The small
harness above them supplies the base class and the two helpers they call; it is not the code under test.

- Issue: https://github.com/pytest-dev/pytest/issues/10210
- Broken revision: `75e6815c55ac66dacf033ababa40c2a91b82e99c`
- Fixed revision: `b0de7356b509ed01777a485662e05a9dc8e23c67`
- Licence: MIT (see LICENSE.upstream)
