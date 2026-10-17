# Merging only fast-forwards

`snapshot/` is `minigit`, a small version-control system kept in memory: content-addressed objects
(blobs, trees, commits), refs with reflogs, an index, a working tree, diffs, patches, history queries,
stash, blame, cherry-pick, configuration, ignore rules and a CLI. It has its own suite (`npm test`), and its
README describes the model.

`Repository.merge` only fast-forwards: when neither commit contains the other it throws `not_fast_forward`.
Make it merge for real.

What must hold after your change (`repo.merge(branch, options)` returns a `MergeResult`):

1. **Kinds of merge.** When the branch is already contained in `HEAD`, the result is `{ kind: 'up-to-date' }`
   and nothing changes. When `HEAD` is contained in the branch, it fast-forwards (`kind: 'fast-forward'`)
   unless `options.noFastForward`. Otherwise (or with `noFastForward`) it is a three-way merge of the two
   commits over their merge base. A clean three-way merge commits at once (`kind: 'merge'`, `commit` the new
   id): parents `[HEAD, branch]`, message `options.message` or `Merge branch '<branch>'`, on the current
   branch. `options.fastForwardOnly` keeps today's behaviour (`not_fast_forward`).
2. **Lines.** A file both sides changed is merged line by line against the base: changes that do not touch
   are combined; a change made identically on both sides is taken once. Two different changes conflict when
   they overlap or touch (no unchanged base line between them), insertions at the same place included. A
   conflict is written into the file as
   ```
   <<<<<<< HEAD
   (our lines)
   =======
   (their lines)
   >>>>>>> <branch>
   ```
   and the lines the two sides share at the start or end of a conflict are kept outside the markers. With
   the configuration `merge.conflictStyle = diff3`, a `||||||| base` section with the base's lines comes
   before `=======`, and nothing is moved out of the markers. Every section ends with a newline.
3. **Trees.** Per path: a side that left a file as in the base takes the other side's version (deleting it
   included); identical versions are taken as they are; a file added on both sides with different contents
   is merged against an empty base; a file one side deleted and the other changed is a conflict that keeps
   the changed content in the working tree; a file containing a NUL character is never merged by lines,
   and differing changes to it conflict with our version kept. The executable bit merges like contents:
   the side that changed it wins, and different changes conflict.
4. **Conflict state.** A merge with conflicts commits nothing and returns `{ kind: 'conflict', conflicts }`
   (the paths, sorted). Every cleanly merged path is staged and written; every conflicted path is in the
   index as stages 1 (base), 2 (ours) and 3 (theirs), the ones that exist. `repo.status()` reports
   `merging: true` and `unmerged` (by path, sorted): `{ path, kind }` with kind `both modified`,
   `both added`, `deleted by us` or `deleted by them`; those paths appear in no other status list.
   `repo.index.conflicts()` lists the conflicted paths. While any remain, `commit` throws `unmerged_paths`.
   `add(path)` resolves a path with the working-tree file, `rm(path)` by deleting it.
   `repo.checkoutStage(path, 'ours' | 'theirs')` writes that stage's content to the working tree.
5. **Finishing.** `repo.mergeContinue()` (or `commit` without a message) makes the merge commit with
   parents `[HEAD, merged commit]` and the merge's message, once nothing is unmerged.
   `repo.mergeAbort()` puts `HEAD`'s tree back in the index and the working tree (untracked files are left
   alone). Both end the merge: `merging: false`, and a new merge may start. Starting a merge while one is in
   progress throws `merge_in_progress`; `mergeContinue`/`mergeAbort` without one throw `no_merge`.
6. **Local changes.** A merge (of any kind) refuses with `would_overwrite` when a path it would change has
   uncommitted changes (staged or in the working tree); local changes to other paths stay as they are.
7. **Merge bases.** `mergeBases(store, a, b)` lists every best common ancestor (one no other common ancestor
   descends from), sorted oldest first. With several, the merge's base is a virtual commit made by merging
   them the same way, recursively and oldest first, keeping whatever text that gives, conflicts included.
   No common ancestor means an empty base.
8. **Cherry-pick.** `repo.cherryPick(commit)` is a three-way merge of `HEAD` and the commit over the
   commit's parent (an empty tree for a root commit): clean, it commits with the picked commit's message and
   author; with conflicts it returns `{ kind: 'conflict', conflicts }` (markers labelled `HEAD` and
   `<first 7 characters of the id> (<subject>)`), the state is reported as `cherryPicking: true`, and the
   next `commit` (which then needs no message) commits with the picked message and author and a single
   parent. `repo.cherryPickAbort()` restores `HEAD`'s tree. A merge commit cannot be picked
   (`invalid_args`).
9. **Everything else.** `log` lists a merge commit once and its parents' history; `log({ firstParent: true })`
   follows first parents; `status`, `diff`, `checkout`, `reset` and `stash` keep working. A `reset` in
   mode `mixed` or `hard` ends a merge or cherry-pick in progress, dropping its conflicts; `checkout` of
   another revision refuses with `merge_in_progress` while one is in progress, unless forced, which ends it.
10. **The CLI.** `merge <branch> [--no-ff] [--ff-only] [-m <message>]`, `merge --abort`, `merge --continue`,
    `checkout --ours|--theirs <path>`; `status` prints an `Unmerged paths:` section (`\t<kind>:   <path>`
    lines) while merging. A merge with conflicts prints `CONFLICT (content): Merge conflict in <path>` for
    each conflicted path and exits 1.

Everything else holds as before: the existing suite passes.
