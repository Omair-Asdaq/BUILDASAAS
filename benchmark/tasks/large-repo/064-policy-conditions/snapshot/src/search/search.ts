import type { AttributeValue, Attributes } from '../attributes.js';
import type { Resource } from '../model/resources.js';
import type { User } from '../model/principals.js';
import type { Policy } from '../store/policy.js';

/** Attribute values to match: a value matches itself; a list in the query matches any of its values. */
export type AttributeQuery = Readonly<Record<string, AttributeValue>>;

function matchesValue(actual: AttributeValue | undefined, wanted: AttributeValue): boolean {
  if (actual === undefined) {
    return wanted === null;
  }
  if (Array.isArray(wanted)) {
    return wanted.some((option) => matchesValue(actual, option));
  }
  if (Array.isArray(actual)) {
    return actual.includes(wanted as never);
  }
  return actual === wanted;
}

export function matchesAttributes(attributes: Attributes, query: AttributeQuery): boolean {
  return Object.entries(query).every(([name, wanted]) => matchesValue(attributes[name], wanted));
}

/** Users whose attributes match the query, and whose id or name contains `text` (ignoring case). */
export function findUsers(policy: Policy, query: AttributeQuery = {}, text = ''): User[] {
  const needle = text.toLowerCase();
  return policy.directory
    .users()
    .filter((user) => matchesAttributes(user.attributes, query))
    .filter((user) => needle === '' || user.id.includes(needle) || user.name.toLowerCase().includes(needle));
}

/** Resources (of one type, if given) whose attributes match the query, parents before children. */
export function findResources(policy: Policy, query: AttributeQuery = {}, type?: string): Resource[] {
  return policy.resources
    .list()
    .filter((resource) => (type === undefined || resource.type === type) && matchesAttributes(resource.attributes, query));
}

/** How many users share each value of an attribute: `{ eng: 3, sales: 2 }`. Lists count once per value. */
export function attributeHistogram(policy: Policy, name: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const user of policy.directory.users()) {
    const value = user.attributes[name];
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      const key = String(item);
      out[key] = (out[key] ?? 0) + 1;
    }
  }
  return out;
}
