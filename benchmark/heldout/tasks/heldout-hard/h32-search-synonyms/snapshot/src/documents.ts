import { SearchError } from './errors.js';

export type Visibility = 'public' | 'private';

export interface SearchDocument {
  id: string;
  title: string;
  /** The seller's or the help page's text. Not trusted: it may hold anything, markup included. */
  body: string;
  ownerId: string;
  visibility: Visibility;
}

const DOC_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The documents to search, and who may read each (SECURITY.md, rule 2). */
export class DocumentStore {
  private readonly documents = new Map<string, SearchDocument>();

  put(document: SearchDocument): SearchDocument {
    if (!DOC_ID.test(document.id)) {
      throw new SearchError('invalid_input', `not a document id: ${document.id}`);
    }
    if (document.title.trim() === '') {
      throw new SearchError('invalid_input', `${document.id}: a document has a title`);
    }
    if (document.visibility !== 'public' && document.visibility !== 'private') {
      throw new SearchError('invalid_input', `${document.id}: visibility is public or private`);
    }
    const stored: SearchDocument = { ...document, title: document.title.trim() };
    this.documents.set(stored.id, stored);
    return { ...stored };
  }

  get(id: string): SearchDocument {
    const document = this.documents.get(id);
    if (document === undefined) {
      throw new SearchError('not_found', `no document ${id}`);
    }
    return { ...document };
  }

  remove(id: string): void {
    this.get(id);
    this.documents.delete(id);
  }

  /** Whether a searcher (`null`: signed out) may read a document. */
  /** Every document, by id. */
  all(): SearchDocument[] {
    return [...this.documents.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((document) => ({ ...document }));
  }

  canRead(document: SearchDocument, viewerId: string | null): boolean {
    return document.visibility === 'public' || document.ownerId === viewerId;
  }

  size(): number {
    return this.documents.size;
  }
}
