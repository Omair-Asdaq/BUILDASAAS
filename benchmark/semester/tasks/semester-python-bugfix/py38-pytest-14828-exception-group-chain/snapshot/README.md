# Exception groups raised from another exception print their cause chain twice

This snapshot is the whole `src/_pytest` package at the verified broken revision (`_code/code.py` is the only
module that differs), copied verbatim. It is not an authored harness.

- Issue: https://github.com/pytest-dev/pytest/issues/14828
- Broken revision: `604e2d0390c3850ded48788bdc9e4a5fb7013744`
- Fixed revision: `e739014f38d284f1ce57745cdd4e13392fb56165`
- Licence: MIT (see LICENSE.upstream)
