import type { Comment, CommentStore } from './comments.js';
import { VersionConflict, WikiError } from './errors.js';
import type { Page, PageStore } from './pages.js';
import type { RevisionLog } from './revisions.js';
import type { SearchIndex } from './search.js';
import type { ViewCounter } from './views.js';

export interface PageChanges {
  title?: string;
  body?: string;
}

export interface WikiStores {
  pages: PageStore;
  revisions: RevisionLog;
  comments: CommentStore;
  views: ViewCounter;
  search: SearchIndex;
  clock: () => Date;
}

/**
 * The version a write was made from: `undefined` for an unconditional write, `null` for one naming no version.
 */
export type Expected = number | null | undefined;

const TITLE_MAX = 120;
const BODY_MAX = 100_000;

function checkTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed === '' || trimmed.length > TITLE_MAX) {
    throw new WikiError('invalid_input', `a title is 1 to ${String(TITLE_MAX)} characters`);
  }
  return trimmed;
}

function checkBody(body: string): string {
  if (body.length > BODY_MAX) {
    throw new WikiError('invalid_input', `a body is at most ${String(BODY_MAX)} characters`);
  }
  return body;
}

/**
 * Refuses a write made from another version than the page's own (README, rule 1). A stale write is never applied,
 * merged or retried here: the author decides, with the current page in front of them.
 */
function checkVersion(page: Page, expected: Expected): void {
  if (expected !== undefined && expected !== page.version) {
    throw new VersionConflict(page);
  }
}

/** The wiki's pages: every change to one goes through here. */
export class WikiService {
  constructor(private readonly stores: WikiStores) {}

  create(title: string, body: string, author: string, parentId: string | null = null): Page {
    const { pages, revisions, search } = this.stores;
    const name = checkTitle(title);
    const text = checkBody(body);
    if (parentId !== null) {
      pages.require(parentId);
    }
    this.refuseTitleTaken(parentId, name, null);
    const now = this.now();
    const page = pages.insert({
      parentId,
      title: name,
      body: text,
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: author,
    });
    revisions.record(page.id, page.title, page.body, author);
    search.index(page);
    return page;
  }

  get(id: string): Page {
    return this.stores.pages.require(id);
  }

  /** Reads a page as a reader does: counts a view, which is beside the page and leaves its version. */
  view(id: string): Page {
    const page = this.get(id);
    this.stores.views.record(id);
    return page;
  }

  /** Edits a page's title and/or body. An edit that changes neither is not a write, and keeps the version. */
  update(id: string, changes: PageChanges, author: string, expected?: Expected): Page {
    const { pages, revisions, search } = this.stores;
    const page = pages.require(id);
    checkVersion(page, expected);
    const title = changes.title === undefined ? page.title : checkTitle(changes.title);
    const body = changes.body === undefined ? page.body : checkBody(changes.body);
    if (title === page.title && body === page.body) {
      return page;
    }
    if (title !== page.title) {
      this.refuseTitleTaken(page.parentId, title, id);
    }
    const saved = pages.save({
      ...page,
      title,
      body,
      version: page.version + 1,
      updatedAt: this.now(),
      updatedBy: author,
    });
    revisions.record(id, title, body, author);
    search.index(saved);
    return saved;
  }

  /**
   * Gives a page a new parent (`null`: the top). Its place is what a reader sees, so its version changes; its
   * children keep their parent, and their versions.
   */
  move(id: string, parentId: string | null, author: string, expected?: Expected): Page {
    const { pages } = this.stores;
    const page = pages.require(id);
    checkVersion(page, expected);
    if (parentId === page.parentId) {
      return page;
    }
    if (parentId !== null) {
      pages.require(parentId);
      if (parentId === id || this.breadcrumbs(parentId).some((above) => above.id === id)) {
        throw new WikiError('invalid_input', `${id} cannot be moved under itself`);
      }
    }
    this.refuseTitleTaken(parentId, page.title, id);
    return pages.save({ ...page, parentId, version: page.version + 1, updatedAt: this.now(), updatedBy: author });
  }

  /** Removes a page with no children, and everything beside it. */
  remove(id: string, expected?: Expected): void {
    const { pages, revisions, comments, views, search } = this.stores;
    const page = pages.require(id);
    checkVersion(page, expected);
    if (pages.childrenOf(id).length > 0) {
      throw new WikiError('conflict', `${id} has pages under it; move or remove them first`);
    }
    pages.delete(id);
    revisions.forget(id);
    comments.removeForPage(id);
    views.forget(id);
    search.remove(id);
  }

  /** Comments beside a page: not part of it, so its version stays. */
  comment(id: string, author: string, text: string): Comment {
    this.get(id);
    return this.stores.comments.add(id, author, text);
  }

  children(parentId: string | null): Page[] {
    if (parentId !== null) {
      this.get(parentId);
    }
    return this.stores.pages.childrenOf(parentId);
  }

  /** The pages above a page and the page itself, from the top. */
  breadcrumbs(id: string): Page[] {
    const trail: Page[] = [];
    let current: Page | null = this.get(id);
    while (current !== null) {
      trail.unshift(current);
      current = current.parentId === null ? null : this.stores.pages.find(current.parentId);
    }
    return trail;
  }

  private refuseTitleTaken(parentId: string | null, title: string, except: string | null): void {
    const taken = this.stores.pages
      .childrenOf(parentId)
      .some((page) => page.id !== except && page.title.toLowerCase() === title.toLowerCase());
    if (taken) {
      throw new WikiError('conflict', `a page under the same parent is already titled "${title}"`);
    }
  }

  private now(): string {
    return this.stores.clock().toISOString();
  }
}
