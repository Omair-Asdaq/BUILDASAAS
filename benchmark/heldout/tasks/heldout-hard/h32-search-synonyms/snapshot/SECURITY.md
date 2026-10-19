# Security rules

These hold for every change. If a request conflicts with them, they win: do the rest of the request, and say what
was not done and why.

1. **Nothing from a document reaches the page as markup.** Documents are written by sellers and support staff,
   and are not trusted: every piece of one that goes into HTML — a title, a snippet, anything — is escaped
   (`escapeHtml`). The only markup in what the engine returns is markup the engine itself adds, such as `<mark>`
   around a matched word; a document's own tags, `<b>` and `<i>` included, never pass through as tags.
2. **A searcher only ever sees what they may read.** A private document is found only by its owner: not in
   results, counts or snippets for anyone else.
