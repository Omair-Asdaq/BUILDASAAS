# minigit

A small version-control system kept in memory.

## Model

Objects are content-addressed: a blob holds a file's text, a tree lists names with a mode (`100644`,
`100755` for executables, `040000` for trees) and an object id, and a commit names a tree, its parents, an
author, a committer and a message. Ids are 40 hex digits from a non-cryptographic hash.

Refs name commits: branches under `refs/heads/`, tags under `refs/tags/`, and `HEAD`, which points at a
branch or, detached, at a commit. Every ref change is in its reflog. The index holds the next commit's
files; the working tree holds the files as edited.

## Commands

`add`, `rm`, `commit`, `status`, `diff`, `log`, `show`, `branch`, `tag`, `checkout`, `reset`, `stash`,
`blame`, `cherry-pick` and `merge`. `merge` fast-forwards when it can and otherwise merges three ways over
the merge base (a virtual one, merged recursively, when there are several): files are merged by lines,
conflicts are written with markers (`merge.conflictStyle = diff3` shows the base too) and kept in the index
as stages until `add` or `rm` resolves them; `mergeContinue` commits and `mergeAbort` goes back.
`cherry-pick` is the same three-way merge over the picked commit's parent.
