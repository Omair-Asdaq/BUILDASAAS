# wiki

The wiki service: pages in a tree, their revisions, comments, view counts and search, behind a small HTTP API. In
memory; the application persists it. `createWiki()` in `src/app.ts` wires it together.

## Modules

- `src/errors.ts` — `WikiError`: its codes and HTTP statuses.
- `src/pages.ts` — `PageStore`: pages as stored.
- `src/revisions.ts` — `RevisionLog`: the page history's record of each page's content.
- `src/comments.ts` — `CommentStore`.
- `src/views.ts` — `ViewCounter`.
- `src/search.ts` — `SearchIndex`: titles and bodies, by word.
- `src/service.ts` — `WikiService`: creating, editing, moving and removing pages.
- `src/api.ts` — the HTTP API over the service.
- `src/render.ts` — a page as text, with where it is in the tree.
- `src/export.ts` — a page and everything under it, as one Markdown document.
- `src/app.ts` — `createWiki`: everything wired together.

## Pages

**What a reader sees** of a page is its title, its body, and its place in the tree: its parent. Pages under the
same parent are shown by title, so a page's place is its parent alone. Comments and view counts are shown beside
a page, not as part of it. A page's breadcrumbs follow from its parent's place, which is the parent's, not the
page's.

**A write that changes nothing is not a write**: an edit that leaves the title and body as they are, or a move to
the parent a page already has, changes nothing about the page.

**Revisions** are the page history: one per change to a page's content (its title or body), numbered from 1. A
move changes no content, so it adds no revision.

## The API

Requests and responses name headers in lower case. `x-user` names who is asking.

| Route | Does |
|---|---|
| `POST /pages` | creates a page: `{ title, body, parentId? }` |
| `GET /pages/:id` | the page, and counts a view |
| `PATCH /pages/:id` | edits its title and/or body |
| `POST /pages/:id/move` | gives it a new parent: `{ parentId }`, `null` for the top |
| `DELETE /pages/:id` | removes a page without children |
| `POST /pages/:id/comments` | comments on it: `{ text }` |
| `GET /pages/:id/children`, `GET /pages/:id/revisions`, `GET /search?q=` | read |

## Rules

1. **No write is lost.** A write made from an out-of-date copy of a page must never overwrite a change its author
   has not seen. The service refuses such a write; it never applies it anyway, merges it, or retries it on the
   author's behalf. Deciding what to keep is the author's, with the current page in front of them.
2. A refusal is a `WikiError` with a stable `code` and its HTTP status. An operation that throws changes nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## Tests

`npm test` runs `src/wiki.test.ts`.
