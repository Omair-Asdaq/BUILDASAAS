import { GitError } from '../errors.js';
import { hash40, isObjectId } from '../util/hash.js';
import { formatObject, parseObject } from './serialize.js';
import type { Blob, Commit, GitObject, Tree } from './types.js';

/** The id a blob with this content has, without storing it. */
export function blobId(content: string): string {
  return hash40(formatObject({ type: 'blob', content }));
}

/** Objects by id. Stored as their canonical text, so what comes out is what the id names. */
export class ObjectStore {
  private readonly objects = new Map<string, string>();

  put(object: GitObject): string {
    const text = formatObject(object);
    const id = hash40(text);
    this.objects.set(id, text);
    return id;
  }

  putBlob(content: string): string {
    return this.put({ type: 'blob', content });
  }

  has(id: string): boolean {
    return this.objects.has(id);
  }

  get(id: string): GitObject {
    const text = this.objects.get(id);
    if (text === undefined) {
      throw new GitError('unknown_object', `no object ${id}`);
    }
    return parseObject(text);
  }

  private typed<T extends GitObject>(id: string, type: T['type']): T {
    const object = this.get(id);
    if (object.type !== type) {
      throw new GitError('wrong_object_type', `${id} is a ${object.type}, not a ${type}`);
    }
    return object as T;
  }

  blob(id: string): Blob {
    return this.typed<Blob>(id, 'blob');
  }

  tree(id: string): Tree {
    return this.typed<Tree>(id, 'tree');
  }

  commit(id: string): Commit {
    return this.typed<Commit>(id, 'commit');
  }

  /** The full id an abbreviation (at least 4 hex digits) names. */
  expand(prefix: string): string {
    if (isObjectId(prefix)) {
      if (!this.has(prefix)) {
        throw new GitError('unknown_object', `no object ${prefix}`);
      }
      return prefix;
    }
    if (!/^[0-9a-f]{4,39}$/.test(prefix)) {
      throw new GitError('unknown_revision', `'${prefix}' is not an object id`);
    }
    const matches = [...this.objects.keys()].filter((id) => id.startsWith(prefix));
    if (matches.length === 0) {
      throw new GitError('unknown_object', `no object starts with ${prefix}`);
    }
    if (matches.length > 1) {
      throw new GitError('ambiguous_revision', `${prefix} is ambiguous: ${matches.slice(0, 5).join(', ')}`);
    }
    return matches[0] as string;
  }

  size(): number {
    return this.objects.size;
  }

  /** Every id, sorted. */
  ids(): string[] {
    return [...this.objects.keys()].sort();
  }

  delete(id: string): boolean {
    return this.objects.delete(id);
  }
}
