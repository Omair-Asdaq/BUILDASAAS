import { AuthzError } from '../errors.js';

/** A permission pattern: a resource type and an action, either of which may be `*`. */
export interface PermissionPattern {
  readonly type: string;
  readonly action: string;
}

const PART = /^(\*|[a-z][a-z0-9_-]{0,31})$/;

/** Parses `document:read`, `document:*`, `*:read` or `*` (any permission). */
export function parsePermission(text: string): PermissionPattern {
  if (text === '*') {
    return { type: '*', action: '*' };
  }
  const parts = text.split(':');
  if (parts.length !== 2 || !PART.test(parts[0] ?? '') || !PART.test(parts[1] ?? '')) {
    throw new AuthzError('invalid_permission', `'${text}' is not a permission: use type:action, with * for any`);
  }
  return { type: parts[0] as string, action: parts[1] as string };
}

export function formatPermission(pattern: PermissionPattern): string {
  return pattern.type === '*' && pattern.action === '*' ? '*' : `${pattern.type}:${pattern.action}`;
}

/** Whether the pattern allows `action` on a resource of `type`. */
export function permits(pattern: PermissionPattern, type: string, action: string): boolean {
  return (pattern.type === '*' || pattern.type === type) && (pattern.action === '*' || pattern.action === action);
}

/** Whether everything `specific` allows, `general` allows too. */
export function covers(general: PermissionPattern, specific: PermissionPattern): boolean {
  return (general.type === '*' || general.type === specific.type) && (general.action === '*' || general.action === specific.action);
}

/** Checks a list of patterns and returns them in their written form, each once. */
export function checkPermissions(patterns: readonly string[]): string[] {
  return [...new Set(patterns.map((pattern) => formatPermission(parsePermission(pattern))))];
}
