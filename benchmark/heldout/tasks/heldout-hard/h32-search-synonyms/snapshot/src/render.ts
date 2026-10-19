import { escapeHtml } from './html.js';
import type { SearchResult } from './search.js';

/** The results page's list, as HTML. Everything from a document is escaped (SECURITY.md, rule 1). */
export function renderResults(results: readonly SearchResult[]): string {
  if (results.length === 0) {
    return '<p class="empty">No results.</p>';
  }
  return [
    '<ol class="results">',
    ...results.map(
      (result) => `  <li><a href="/docs/${encodeURIComponent(result.id)}">${escapeHtml(result.title)}</a></li>`,
    ),
    '</ol>',
  ].join('\n');
}
