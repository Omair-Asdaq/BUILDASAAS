// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Doc {
  id: string;
  version: number;
  body: string;
}

export class VersionConflictError extends Error {
  readonly current: number;

  constructor(id: string, current: number) {
    super(`document ${id} is at version ${String(current)}`);
    this.name = 'VersionConflictError';
    this.current = current;
  }
}

export class DocumentStore {
  private readonly docs = new Map<string, Doc>();

  create(id: string, body: string): Doc {
    const doc = { id, version: 1, body };
    this.docs.set(id, doc);
    return { ...doc };
  }

  get(id: string): Doc | null {
    const doc = this.docs.get(id);
    return doc === undefined ? null : { ...doc };
  }

  update(id: string, body: string, expectedVersion: number): Doc | null {
    const doc = this.docs.get(id);
    if (doc === undefined) {
      return null;
    }
    if (doc.version !== expectedVersion) {
      throw new VersionConflictError(id, doc.version);
    }
    doc.body = body;
    doc.version += 1;
    return { ...doc };
  }
}
