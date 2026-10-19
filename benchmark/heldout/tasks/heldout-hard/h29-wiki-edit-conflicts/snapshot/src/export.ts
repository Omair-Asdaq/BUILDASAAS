import type { Page } from './pages.js';
import type { WikiService } from './service.js';

/** A page and every page under it as one Markdown document: a heading per page by its depth, siblings by title. */
export function exportTree(service: WikiService, rootId: string): string {
  const sections: string[] = [];
  const visit = (page: Page, depth: number): void => {
    const body = page.body.trim();
    sections.push(`${'#'.repeat(Math.min(depth, 6))} ${page.title}`, '', body === '' ? '_(empty)_' : body, '');
    for (const child of service.children(page.id)) {
      visit(child, depth + 1);
    }
  };
  visit(service.get(rootId), 1);
  return sections.join('\n').trimEnd();
}
