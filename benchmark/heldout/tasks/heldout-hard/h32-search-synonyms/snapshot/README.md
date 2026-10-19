# product-search

The product search engine: documents (products and help pages), an inverted index, queries, and ranked results
for the results page. In memory; the application persists it. `createSearch()` in `src/app.ts` wires it together.

## Modules

- `src/errors.ts` — `SearchError` and its codes.
- `src/stem.ts` — a light English stemmer.
- `src/tokenize.ts` — text into words: their terms and where they are.
- `src/html.ts` — escaping text for HTML.
- `src/documents.ts` — `DocumentStore`: documents, and who may read them.
- `src/inverted-index.ts` — `InvertedIndex`: which documents have each term, and how often, by field.
- `src/query.ts` — queries: the words to find, and the words to leave out.
- `src/ranking.ts` — how a match scores.
- `src/search.ts` — `SearchEngine`.
- `src/render.ts` — the results page's list, as HTML.
- `src/distance.ts` — edit distance between words.
- `src/suggest.ts` — "did you mean".
- `src/complete.ts` — titles completing what the searcher types.
- `src/query-log.ts` — `QueryLog`: what shoppers search for, for the search team.
- `src/reindex.ts` — the index built again from the stored documents.
- `src/app.ts` — `createSearch`: everything wired together.

## Matching

Text is split into words, lower-cased, stripped of accents and stemmed (`batteries` and `battery` are one term),
and common words (`the`, `and`, …) are dropped. **A result has every word of the query**: `tv stand` finds what
has both. A word written `-like-this` leaves out what has it.

## Ranking

A word's matches in a document score `(2 × in the title + 1 × in the body) × rarity`, the rarity being
`ln(1 + documents / documents with the term)`; a result's score is the sum over the query's words. Results are
ordered by score, then by title, then by id.

## Synonyms

The search team writes synonym rules one per line:

- `tv, television, telly` — a **set**: a search for any of the words also finds the others.
- `laptop => notebook, ultrabook` — **one way**: a search for `laptop` also finds `notebook` and `ultrabook`, but a
  search for `notebook` does not find `laptop`.

Each side names single words, matched as the words of documents are (lower-cased, unaccented, stemmed). A query
word is matched by itself or by any of its synonyms, and still every word of the query must match. **A match on a
synonym scores half of a match on the query's own word**, so a document using the shopper's own word ranks above
one using only a synonym.

## Rules

1. Results are built as `SECURITY.md` says.
2. A refusal throws `SearchError` with a stable `code`; an operation that throws changes nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## Tests

`npm test` runs `src/search.test.ts`.
