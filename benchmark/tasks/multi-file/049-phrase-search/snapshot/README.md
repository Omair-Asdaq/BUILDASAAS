# help-search

The search engine of the help centre. `SearchEngine` holds the articles and answers queries; everything is
in memory and rebuilt from the article store at start-up.

## Modules

- `src/stemmer.ts` — word endings: `passwords` and `resetting` are read as `password` and `reset`.
- `src/tokenizer.ts` — words, with their position and where they are in the text.
- `src/documents.ts` — the article store.
- `src/inverted-index.ts` — which words occur in which article, and how often, per field.
- `src/query.ts` — how a query is read.
- `src/ranking.ts` — how results are scored.
- `src/highlight.ts` — the snippet shown under a result.
- `src/suggest.ts` — "did you mean".
- `src/facets.ts` — tag counts for the filter sidebar.
- `src/paginate.ts` — pages of results.
- `src/search.ts` — `SearchEngine`.

## How a query is read

- Words are letters and digits; everything else separates them. Case does not matter, and word endings are
  stemmed (see `stem`).
- A plain word is optional. A query with a required word (`+word`) needs none of them; a query without
  one needs at least one of them in each result. More of them score higher either way.
- `+word` is required: every result has it. `-word` is excluded: no result has it.
- `tag:name` keeps results with that tag. A query of tags alone lists every article with them.
- A word counts in an article's title or body. A word in the title weighs twice as much as in the body.
- Results are sorted by score, highest first, then by article id.

## Tests

`npm test` runs `src/search.test.ts`.
