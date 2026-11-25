# MonkeyPatch.setattr() leaves a stale undo entry when setattr raises

This snapshot is `src/_pytest` copied verbatim from the verified broken revision.
- Issue: https://github.com/pytest-dev/pytest/issues/14161
- Broken revision: `fd90f701b3356998fc0562a1fae3c52afcf8e0dc`
- Fixed revision: `47ed628df2b39ff114c069e70a5cc4ccbdc89b97`
- Licence: MIT (see LICENSE.upstream)

`reference/` holds the merged fix for the file(s) named in the manifest provenance. The rest of
the package is unchanged; these are the real upstream modules, not stubs.
