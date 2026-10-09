import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** `sha256` over a string, hex. */
export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * JSON with object keys sorted, so a hash does not depend on the order a generator happened to write
 * keys in. Arrays keep their order: a list's order is part of what it says.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

/** Every file under a directory, relative to it, forward-slashed and sorted. */
export function filesUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        found.push(relative(dir, full).split('\\').join('/'));
      }
    }
  };
  walk(dir);
  return found.sort();
}

/**
 * The hash of a directory's contents.
 *
 * Line endings are normalised to LF before hashing: git checks out CRLF on Windows and LF elsewhere,
 * and a benchmark whose checksum depends on `core.autocrlf` would reject a legitimate clone.
 */
export function hashDirectory(dir: string): string {
  const hash = createHash('sha256');
  for (const file of filesUnder(dir)) {
    const bytes = readFileSync(join(dir, file));
    const text = bytes.includes(0) ? bytes.toString('base64') : bytes.toString('utf8').replace(/\r\n/g, '\n');
    hash.update(file, 'utf8');
    hash.update('\0', 'utf8');
    hash.update(text, 'utf8');
    hash.update('\0', 'utf8');
  }
  return hash.digest('hex');
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
