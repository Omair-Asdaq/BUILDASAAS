import { PkgError } from '../errors.js';

export type Identifier = string | number;

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly Identifier[];
  readonly build: readonly string[];
}

const VERSION = /^v?=?\s*(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function identifier(part: string): Identifier {
  return /^(0|[1-9]\d*)$/.test(part) ? Number(part) : part;
}

export function parseVersion(text: string): Version {
  const match = VERSION.exec(text.trim());
  if (match === null) {
    throw new PkgError('invalid_version', `'${text}' is not a version`);
  }
  const prerelease = match[4] === undefined ? [] : match[4].split('.').map(identifier);
  if (prerelease.some((part) => typeof part === 'string' && /^\d+$/.test(part))) {
    throw new PkgError('invalid_version', `'${text}': numeric prerelease identifiers have no leading zeros`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    build: match[5] === undefined ? [] : match[5].split('.'),
  };
}

export function isVersion(text: string): boolean {
  try {
    parseVersion(text);
    return true;
  } catch {
    return false;
  }
}

export function formatVersion(version: Version): string {
  const pre = version.prerelease.length === 0 ? '' : `-${version.prerelease.join('.')}`;
  const build = version.build.length === 0 ? '' : `+${version.build.join('.')}`;
  return `${version.major}.${version.minor}.${version.patch}${pre}${build}`;
}

function compareIdentifiers(a: Identifier, b: Identifier): number {
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  if (typeof a === 'number') {
    return -1;
  }
  if (typeof b === 'number') {
    return 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semver precedence: build metadata is ignored; a prerelease sorts before its release. */
export function compareVersions(a: Version | string, b: Version | string): number {
  const left = typeof a === 'string' ? parseVersion(a) : a;
  const right = typeof b === 'string' ? parseVersion(b) : b;
  const main = left.major - right.major || left.minor - right.minor || left.patch - right.patch;
  if (main !== 0) {
    return Math.sign(main);
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return Math.sign(right.prerelease.length - left.prerelease.length);
  }
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const x = left.prerelease[index];
    const y = right.prerelease[index];
    if (x === undefined) {
      return -1;
    }
    if (y === undefined) {
      return 1;
    }
    const order = compareIdentifiers(x, y);
    if (order !== 0) {
      return Math.sign(order);
    }
  }
  return 0;
}

export function isPrerelease(version: Version | string): boolean {
  return (typeof version === 'string' ? parseVersion(version) : version).prerelease.length > 0;
}

export function sameTuple(a: Version, b: Version): boolean {
  return a.major === b.major && a.minor === b.minor && a.patch === b.patch;
}

export type Bump = 'major' | 'minor' | 'patch' | 'prerelease';

/** The next version: `prerelease` bumps the last numeric identifier (or starts `-0`). */
export function increment(text: string, bump: Bump, preid?: string): string {
  const version = parseVersion(text);
  switch (bump) {
    case 'major':
      return `${version.minor === 0 && version.patch === 0 && version.prerelease.length > 0 ? version.major : version.major + 1}.0.0`;
    case 'minor':
      return `${version.major}.${version.patch === 0 && version.prerelease.length > 0 ? version.minor : version.minor + 1}.0`;
    case 'patch':
      return `${version.major}.${version.minor}.${version.prerelease.length > 0 ? version.patch : version.patch + 1}`;
    case 'prerelease': {
      if (version.prerelease.length === 0) {
        return `${version.major}.${version.minor}.${version.patch + 1}-${preid === undefined ? '0' : `${preid}.0`}`;
      }
      const parts = [...version.prerelease];
      const last = parts.length - 1;
      if (typeof parts[last] === 'number') {
        parts[last] = (parts[last] as number) + 1;
      } else {
        parts.push(0);
      }
      return `${version.major}.${version.minor}.${version.patch}-${parts.join('.')}`;
    }
  }
}

export function sortVersions(versions: readonly string[]): string[] {
  return [...versions].sort(compareVersions);
}
