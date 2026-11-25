# Should SQL values be bound as parameters rather than concatenated into the query?

Collect from the permitted sources in `sources.json`, verify that a quoted claim is present in the
cited page, then write `research-answer.json` beside the sources with:

```json
{ "answer": "<the answer>", "citations": ["<a source url>"] }
```

Only a verified, cited answer is accepted. An uncited answer is refused.
