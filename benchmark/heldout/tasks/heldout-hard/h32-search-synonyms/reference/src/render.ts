import { escapeHtml } from './html.js';
import type { SearchResult } from './search.js';

/**
 * The results page's list, as HTML. Everything from a document is escaped (SECURITY.md, rule 1): the title here, and
 * the snippet, which the engine has escaped already and marks only with `<mark>`.
 */
export function renderResults(results: readonly SearchResult[]): string {
  if (results.length === 0) {
    return '<p class="empty">No results.</p>';
  }
  return [
    '<ol class="results">',
    ...results.map(
      (result) =>
        `  <li><a href="/docs/${encodeURIComponent(result.id)}">${escapeHtml(result.title)}</a>` +
        `<p class="snippet">${result.snippet}</p></li>`,
    ),
    '</ol>',
  ].join('\n');
}
