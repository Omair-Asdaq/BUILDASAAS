import { checkAttributes, mergeAttributes } from '../attributes.js';
import type { Attributes } from '../attributes.js';
import { AuthzError } from '../errors.js';
import { checkId, checkWord } from './ids.js';

export interface Resource {
  readonly id: string;
  readonly type: string;
  parent: string | null;
  attributes: Attributes;
  /** The user who owns it, if anyone does; shown in reports, not used by decisions. */
  owner: string | null;
}

export interface ResourceInput {
  id: string;
  type: string;
  parent?: string | null;
  attributes?: Attributes;
  owner?: string | null;
}

/** Resources form a tree: each has at most one parent, and none is its own ancestor. */
export class ResourceTree {
  private readonly resources = new Map<string, Resource>();
  private readonly childIds = new Map<string, string[]>();

  add(input: ResourceInput): Resource {
    const id = checkId('resource', input.id);
    if (this.resources.has(id)) {
      throw new AuthzError('duplicate', `resource ${id} already exists`);
    }
    const parent = input.parent ?? null;
    if (parent !== null) {
      this.get(parent);
    }
    const resource: Resource = {
      id,
      type: checkWord('resource type', input.type),
      parent,
      attributes: checkAttributes(input.attributes, `resource ${id}`),
      owner: input.owner ?? null,
    };
    this.resources.set(id, resource);
    if (parent !== null) {
      this.childIds.set(parent, [...(this.childIds.get(parent) ?? []), id]);
    }
    return resource;
  }

  get(id: string): Resource {
    const resource = this.resources.get(id);
    if (resource === undefined) {
      throw new AuthzError('not_found', `no resource ${id}`);
    }
    return resource;
  }

  has(id: string): boolean {
    return this.resources.has(id);
  }

  /** Every resource, parents before children, siblings in the order they were added. */
  list(): Resource[] {
    const out: Resource[] = [];
    const visit = (resource: Resource) => {
      out.push(resource);
      for (const child of this.children(resource.id)) {
        visit(child);
      }
    };
    for (const resource of this.resources.values()) {
      if (resource.parent === null) {
        visit(resource);
      }
    }
    return out;
  }

  children(id: string): Resource[] {
    return (this.childIds.get(id) ?? []).map((child) => this.get(child));
  }

  /** The resource and its ancestors, nearest first: the scopes whose bindings reach it. */
  ancestors(id: string): Resource[] {
    const out: Resource[] = [];
    let current: Resource | undefined = this.get(id);
    while (current !== undefined) {
      out.push(current);
      current = current.parent === null ? undefined : this.resources.get(current.parent);
    }
    return out;
  }

  /** Everything below a resource, parents before children; the resource itself is not included. */
  descendants(id: string): Resource[] {
    const out: Resource[] = [];
    const queue = [...this.children(id)];
    while (queue.length > 0) {
      const resource = queue.shift() as Resource;
      out.push(resource);
      queue.push(...this.children(resource.id));
    }
    return out;
  }

  /** Whether `ancestor` is `id` or above it. */
  isWithin(id: string, ancestor: string): boolean {
    return this.ancestors(id).some((resource) => resource.id === ancestor);
  }

  move(id: string, parent: string | null): Resource {
    const resource = this.get(id);
    if (parent !== null && this.isWithin(parent, id)) {
      throw new AuthzError('cycle', `resource ${parent} is inside ${id}, so ${id} cannot move under it`);
    }
    if (resource.parent !== null) {
      this.childIds.set(resource.parent, (this.childIds.get(resource.parent) ?? []).filter((child) => child !== id));
    }
    resource.parent = parent;
    if (parent !== null) {
      this.childIds.set(parent, [...(this.childIds.get(parent) ?? []), id]);
    }
    return resource;
  }

  updateAttributes(id: string, patch: Attributes): Resource {
    const resource = this.get(id);
    resource.attributes = mergeAttributes(resource.attributes, checkAttributes(patch, `resource ${id}`));
    return resource;
  }

  setOwner(id: string, owner: string | null): Resource {
    const resource = this.get(id);
    resource.owner = owner;
    return resource;
  }

  /** Removes a resource with nothing below it. */
  remove(id: string): void {
    const resource = this.get(id);
    if (this.children(id).length > 0) {
      throw new AuthzError('in_use', `resource ${id} has resources below it`);
    }
    this.resources.delete(id);
    if (resource.parent !== null) {
      this.childIds.set(resource.parent, (this.childIds.get(resource.parent) ?? []).filter((child) => child !== id));
    }
  }

  get size(): number {
    return this.resources.size;
  }
}
