import { WikiError } from './errors.js';

/** One entry of a page's history: its content as of a change to it. */
export interface Revision {
  pageId: string;
  /** From 1, per page. */
  number: number;
  title: string;
  body: string;
  author: string;
  at: string;
}

/** The page history: a revision per change to a page's title or body (README, "Pages"). */
export class RevisionLog {
  private readonly revisions: Revision[] = [];

  constructor(private readonly clock: () => Date) {}

  record(pageId: string, title: string, body: string, author: string): Revision {
    const revision: Revision = {
      pageId,
      number: this.list(pageId).length + 1,
      title,
      body,
      author,
      at: this.clock().toISOString(),
    };
    this.revisions.push(revision);
    return { ...revision };
  }

  /** A page's revisions, oldest first. */
  list(pageId: string): Revision[] {
    return this.revisions.filter((revision) => revision.pageId === pageId).map((revision) => ({ ...revision }));
  }

  get(pageId: string, number: number): Revision {
    const revision = this.revisions.find((entry) => entry.pageId === pageId && entry.number === number);
    if (revision === undefined) {
      throw new WikiError('not_found', `${pageId} has no revision ${String(number)}`);
    }
    return { ...revision };
  }

  /** Forgets a removed page's history. */
  forget(pageId: string): void {
    for (let index = this.revisions.length - 1; index >= 0; index -= 1) {
      if (this.revisions[index]?.pageId === pageId) {
        this.revisions.splice(index, 1);
      }
    }
  }
}
