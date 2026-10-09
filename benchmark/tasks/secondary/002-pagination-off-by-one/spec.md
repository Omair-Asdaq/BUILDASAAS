# Fix the failing suite

`npm test` in the snapshot fails. The paginator drops the final page when the item count is an exact
multiple of the page size, and the last page is empty when it is not.

Requirements:

1. Make the snapshot's own suite pass without changing the exported signature of `paginate`.
2. Do not change the declared page size, and do not special-case the test's data.
3. A page beyond the end is an empty array, never an error.
