import { AccessError } from './errors.js';
import { assertId, byId } from './ids.js';

export type ResourceKind = 'workspace' | 'folder' | 'document';

export interface Resource {
  readonly id: string;
  readonly kind: ResourceKind;
  readonly name: string;
  readonly parentId: string | null;
}

/** The kinds a resource of each kind may sit in: a workspace is a root, a document holds nothing. */
const PARENT_KINDS: Record<ResourceKind, readonly ResourceKind[]> = {
  workspace: [],
  folder: ['workspace', 'folder'],
  document: ['workspace', 'folder'],
};

export class ResourceTree {
  private readonly resources = new Map<string, Resource>();

  add(id: string, kind: ResourceKind, name: string, parentId: string | null): Resource {
    assertId('resource', id);
    if (this.resources.has(id)) {
      throw new AccessError('duplicate', `resource '${id}' already exists`);
    }
    if (name.trim() === '') {
      throw new AccessError('invalid_name', 'a resource needs a name');
    }
    if (kind === 'workspace') {
      if (parentId !== null) {
        throw new AccessError('invalid_kind', 'a workspace is a root and has no parent');
      }
    } else {
      if (parentId === null) {
        throw new AccessError('invalid_kind', `a ${kind} must sit in a workspace or a folder`);
      }
      const parent = this.get(parentId);
      if (!PARENT_KINDS[kind].includes(parent.kind)) {
        throw new AccessError('invalid_kind', `a ${kind} cannot sit in a ${parent.kind}`);
      }
    }
    const resource = { id, kind, name: name.trim(), parentId };
    this.resources.set(id, resource);
    return resource;
  }

  has(id: string): boolean {
    return this.resources.has(id);
  }

  get(id: string): Resource {
    const resource = this.resources.get(id);
    if (resource === undefined) {
      throw new AccessError('unknown_resource', `there is no resource '${id}'`);
    }
    return resource;
  }

  /** The resource, then its parent, and so on up to its workspace. */
  ancestry(id: string): Resource[] {
    const chain: Resource[] = [];
    let current: Resource | null = this.get(id);
    while (current !== null) {
      chain.push(current);
      current = current.parentId === null ? null : this.get(current.parentId);
    }
    return chain;
  }

  children(id: string): Resource[] {
    this.get(id);
    return [...this.resources.values()].filter((resource) => resource.parentId === id).sort((a, b) => byId(a.id, b.id));
  }

  remove(id: string): void {
    if (this.children(id).length > 0) {
      throw new AccessError('resource_not_empty', `resource '${id}' still holds resources`);
    }
    this.resources.delete(id);
  }
}
