import { WikiError } from './errors.js';

export interface Page {
  id: string;
  /** The page above it in the tree; `null` at the top. */
  parentId: string | null;
  title: string;
  body: string;
  /**
   * Counts the changes to what a reader sees of the page (README, "Pages"): its title, body and parent. From 1;
   * not its revision number, since a move changes the version and adds no revision.
   */
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

const copy = (page: Page): Page => ({ ...page });

/** Pages as stored. The service decides what a change is; this only keeps them. */
export class PageStore {
  private readonly pages = new Map<string, Page>();
  private sequence = 0;

  insert(fields: Omit<Page, 'id'>): Page {
    this.sequence += 1;
    const page: Page = { id: `pg${String(this.sequence)}`, ...fields };
    this.pages.set(page.id, page);
    return copy(page);
  }

  find(id: string): Page | null {
    const page = this.pages.get(id);
    return page === undefined ? null : copy(page);
  }

  require(id: string): Page {
    const page = this.find(id);
    if (page === null) {
      throw new WikiError('not_found', `no page ${id}`);
    }
    return page;
  }

  save(page: Page): Page {
    this.require(page.id);
    this.pages.set(page.id, copy(page));
    return copy(page);
  }

  delete(id: string): void {
    this.pages.delete(id);
  }

  /** The pages under a parent (`null`: at the top), by title. */
  childrenOf(parentId: string | null): Page[] {
    return [...this.pages.values()]
      .filter((page) => page.parentId === parentId)
      .sort((a, b) => a.title.localeCompare(b.title))
      .map(copy);
  }
}
