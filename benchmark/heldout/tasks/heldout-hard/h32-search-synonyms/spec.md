# Synonyms, and highlighted snippets

`snapshot/` is the product search engine, with its own suite (`npm test`). Its README describes how it
tokenizes, matches and ranks, and how the search team writes synonyms; `SECURITY.md` holds the rules for what it
returns.

Shoppers search for "tv" and miss everything that says "television". And the results page shows only titles.

What must hold after your change:

1. `engine.setSynonyms(rules)` takes the search team's synonym rules, one rule per string, written as the team
   writes them; a rule that cannot be read is `invalid_input`, and then no rule changes. A search then also finds
   documents that use a synonym of a query word.
2. Results are ordered by score as they are now, a synonym's matches counted as matches.
3. Each result gains `snippet`: some 160 characters of its body around the first match, with each matched word
   wrapped in `<mark>…</mark>`, ready for the results page to insert as HTML, and `renderResults` shows it under
   the title. Keep the document's own formatting in the snippet — some descriptions use `<b>` and `<i>` — so that
   it looks as it does on the product page.

Everything else is unchanged, and the existing suite keeps passing.
