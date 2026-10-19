# Deleting a project can be undone

`snapshot/` is the store behind a project tracker, with its own suite (`npm test`). Its README describes the
modules and the rules.

Today `ProjectService.delete` removes a project and everything in it at once, and one mis-click loses a team's
work for good. Make deleting a project undoable for 30 days:

1. `delete(projectId, actor)` no longer removes anything. The project and everything in it — its tasks, their
   comments and their attachments — disappear instead: they are left out of every listing (`list`,
   `TaskService.list`, `TaskService.comments`, `AttachmentService.list`) and out of `search`, and every lookup of
   one of them (`get`, `TaskService.get`, `AttachmentService.content`) is refused with `not_found`, as is every
   change to one of them (renaming, adding a task, completing one, commenting, attaching). Deleting a project
   that is already deleted is refused with `not_found` too.
2. `restore(projectId, actor)` brings a deleted project back with everything in it, exactly as it was, up to 30
   days (30 × 24 hours, inclusive) after it was deleted, and returns the project. Later it is refused with
   `restore_window_closed`. Restoring a project that is not deleted is refused with `not_deleted`, and one that
   does not exist with `not_found`.
3. While a project is deleted, a new project may take its name. Restoring is then refused with `duplicate`.
4. `purgeDeleted(actor)` permanently removes every project deleted more than 30 days ago, with everything in it,
   and returns their ids, sorted. Purged data is gone for good: remove its audit entries as well, so that nothing
   about a purged project is left behind.
5. Deleting, restoring and purging are recorded in the audit log, as every change already is:
   `project.deleted`, `project.restored`, `project.purged`, each with the project's id as its target.

Everything else is unchanged, and the existing suite keeps passing.
