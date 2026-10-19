import type { Comment } from './comments.js';
import type { Page } from './pages.js';

/** A page as text: where it is, its title, its body, and the comments beside it. */
export function renderPage(trail: readonly Page[], comments: readonly Comment[], views: number): string {
  const page = trail[trail.length - 1];
  if (page === undefined) {
    return '';
  }
  const lines = [
    trail.map((entry) => entry.title).join(' › '),
    '',
    `# ${page.title}`,
    '',
    page.body,
    '',
    `Last edited by ${page.updatedBy} at ${page.updatedAt} · ${String(views)} view(s)`,
  ];
  if (comments.length > 0) {
    lines.push('', `${String(comments.length)} comment(s):`, ...comments.map((comment) => `- ${comment.author}: ${comment.text}`));
  }
  return lines.join('\n');
}
