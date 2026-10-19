import { escapeHtml } from './html.js';
import { tokenize, wordsOf } from './tokenize.js';

/** How much body a snippet shows, at most, and how much of it comes before the first match. */
export const SNIPPET_LENGTH = 160;
const LEAD = 40;

/**
 * Some of a body around its first matched word, as HTML: every character of the body escaped (SECURITY.md, rule 1)
 * and each matched word — a synonym's too — in `<mark>`, the only markup in it. Cut at word boundaries; `…` marks
 * text left out at either end.
 */
export function snippetOf(body: string, matched: ReadonlySet<string>): string {
  const tokens = tokenize(body);
  const words = wordsOf(body);
  const first = tokens.find((token) => matched.has(token.term));
  let start = first === undefined ? 0 : Math.max(0, first.start - LEAD);
  const split = words.find((word) => word.start < start && word.end > start);
  if (split !== undefined) {
    start = split.start;
  }
  let end = Math.min(body.length, start + SNIPPET_LENGTH);
  const cut = words.find((word) => word.start < end && word.end > end);
  if (cut !== undefined && (first === undefined || cut.start > first.start)) {
    end = cut.start;
  }
  let html = '';
  let at = start;
  for (const token of tokens) {
    if (token.start >= start && token.end <= end && matched.has(token.term)) {
      html += `${escapeHtml(body.slice(at, token.start))}<mark>${escapeHtml(body.slice(token.start, token.end))}</mark>`;
      at = token.end;
    }
  }
  html += escapeHtml(body.slice(at, end));
  return `${start > 0 ? '…' : ''}${html.trim()}${end < body.length ? '…' : ''}`;
}
