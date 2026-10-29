import type { Attributes } from '../attributes.js';
import { AuthzError } from '../errors.js';
import type { Policy } from '../store/policy.js';

/** A resource and what is below it, for creating a whole subtree at once. */
export interface ResourceSpec {
  readonly id: string;
  readonly type: string;
  readonly attributes?: Attributes;
  readonly owner?: string;
  readonly children?: readonly ResourceSpec[];
}

/**
 * Creates a subtree under `parent` (or at the root). Every id is checked to be new before anything is added,
 * so a clash adds nothing. Returns the ids added, parents before children.
 */
export function addTree(policy: Policy, parent: string | null, spec: ResourceSpec): string[] {
  const ids: string[] = [];
  const collect = (node: ResourceSpec) => {
    ids.push(node.id);
    (node.children ?? []).forEach(collect);
  };
  collect(spec);
  const clash = ids.find((id, index) => policy.resources.has(id) || ids.indexOf(id) !== index);
  if (clash !== undefined) {
    throw new AuthzError('duplicate', `resource ${clash} already exists or appears twice`);
  }
  const add = (node: ResourceSpec, under: string | null) => {
    policy.addResource({ id: node.id, type: node.type, parent: under, ...(node.attributes === undefined ? {} : { attributes: node.attributes }), ...(node.owner === undefined ? {} : { owner: node.owner }) });
    for (const child of node.children ?? []) {
      add(child, node.id);
    }
  };
  add(spec, parent);
  return ids;
}

/** A subtree as a spec, for copying it elsewhere (with new ids from `rename`). */
export function treeSpec(policy: Policy, id: string, rename: (id: string) => string = (same) => same): ResourceSpec {
  const resource = policy.resources.get(id);
  return {
    id: rename(resource.id),
    type: resource.type,
    attributes: resource.attributes,
    ...(resource.owner === null ? {} : { owner: resource.owner }),
    children: policy.resources.children(id).map((child) => treeSpec(policy, child.id, rename)),
  };
}
