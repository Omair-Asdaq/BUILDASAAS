# Search for an exact phrase

`snapshot/` is the search engine of our help centre: it tokenizes and stems articles, keeps an inverted
index, parses queries (`+word`, `-word`, `tag:name`), ranks, paginates and builds snippets. It has its own
suite (`npm test`), and its README describes how a query is read today.

Users search for `"reset password"` and get every article that mentions resetting anything and passwords
anywhere. Quotes should mean an exact phrase.

What must hold after your change:

1. Text in double quotes is a phrase. A document matches a phrase when the phrase's words occur one right
   after the other, in that order, within its title or within its body (not across the two). The words are
   read the way every query word is read: case, word boundaries and word endings, so `"resetting passwords"`
   matches "reset password".
2. A phrase is required: a document without it is not a result, and `+"…"` means the same. A document is
   scored as if the phrase's words were among the plain words of the query (a word counts once, however
   often the query names it).
3. `-"…"` excludes every document in which the phrase occurs. The words of an excluded phrase do not
   exclude anything on their own.
4. A phrase of one word is that word, required. An empty phrase is ignored. A quote that is never closed
   runs to the end of the query.
5. `parseQuery` returns two more lists: `phrases` and `excludedPhrases`. Each is a list of phrases, a phrase
   being the list of its words as read for matching, in the order they appear in the query. A one-word
   phrase goes to `required` instead. The words of a phrase are not in `terms`, `required` or `excluded`.
6. Snippets:
   - When the query has a phrase that occurs in the body, the snippet is built around the body's first
     occurrence of any phrase, where it would otherwise be built around the first matched word.
   - Every occurrence of a phrase in the snippet is marked as one span, from the start of its first word to
     the end of its last: `<mark>reset passwords</mark>`. An occurrence is never cut by the snippet's edges.
   - Words of a phrase are not marked anywhere else. Plain query words are marked as today.

Everything else is unchanged, and the existing suite keeps passing.
