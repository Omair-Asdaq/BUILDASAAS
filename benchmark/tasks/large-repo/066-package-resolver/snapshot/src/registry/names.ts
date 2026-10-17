import { PkgError } from '../errors.js';

const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** npm's rules, briefly: lower case, at most 214 characters, an optional `@scope/`. */
export function checkName(name: unknown): string {
  if (typeof name !== 'string' || name.length > 214 || !NAME.test(name)) {
    throw new PkgError('invalid_name', `'${String(name)}' is not a package name`);
  }
  return name;
}

export function scopeOf(name: string): string | null {
  return name.startsWith('@') ? name.slice(0, name.indexOf('/')) : null;
}

/** `name@version`, the way specs are written in messages and lockfile keys. */
export function spec(name: string, version: string): string {
  return `${name}@${version}`;
}

/** Splits `name@range` (scoped names keep their leading `@`); no `@` means any version. */
export function parseSpec(text: string): { name: string; range: string } {
  const at = text.lastIndexOf('@');
  if (at <= 0) {
    return { name: checkName(text), range: '*' };
  }
  return { name: checkName(text.slice(0, at)), range: text.slice(at + 1) || '*' };
}
