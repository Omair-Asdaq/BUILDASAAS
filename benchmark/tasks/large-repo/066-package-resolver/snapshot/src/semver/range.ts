import { PkgError } from '../errors.js';
import { compareVersions, formatVersion, parseVersion, sameTuple } from './version.js';
import type { Version } from './version.js';

export type Operator = '<' | '<=' | '>' | '>=' | '=';

export interface Comparator {
  readonly op: Operator;
  readonly version: Version;
}

/** A range: any of its sets, each set all of its comparators. An empty set matches every release. */
export interface Range {
  readonly raw: string;
  readonly sets: readonly (readonly Comparator[])[];
}

const PARTIAL = /^v?=?\s*(\*|x|X|0|[1-9]\d*)(?:\.(\*|x|X|0|[1-9]\d*))?(?:\.(\*|x|X|0|[1-9]\d*))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-.]+)?$/;

interface Partial {
  readonly major: number | null;
  readonly minor: number | null;
  readonly patch: number | null;
  readonly prerelease: string | null;
}

function fail(text: string, message: string): never {
  throw new PkgError('invalid_range', `'${text}' is not a range: ${message}`);
}

function partial(text: string, raw: string): Partial {
  const match = PARTIAL.exec(text);
  if (match === null) {
    fail(raw, `'${text}' is not a version`);
  }
  const part = (value: string | undefined) => (value === undefined || value === '*' || value === 'x' || value === 'X' ? null : Number(value));
  const major = part(match[1]);
  const minor = major === null ? null : part(match[2]);
  const patch = minor === null ? null : part(match[3]);
  return { major, minor, patch, prerelease: patch === null ? null : (match[4] ?? null) };
}

function version(major: number, minor: number, patch: number, prerelease: string | null = null): Version {
  return parseVersion(`${major}.${minor}.${patch}${prerelease === null ? '' : `-${prerelease}`}`);
}

function comparator(op: Operator, value: Version): Comparator {
  return { op, version: value };
}

/** `>=1.2.3 <2.0.0` for an X-range like `1` or `1.2`; nothing for `*`. */
function xRange(p: Partial): Comparator[] {
  if (p.major === null) {
    return [];
  }
  if (p.minor === null) {
    return [comparator('>=', version(p.major, 0, 0)), comparator('<', version(p.major + 1, 0, 0))];
  }
  if (p.patch === null) {
    return [comparator('>=', version(p.major, p.minor, 0)), comparator('<', version(p.major, p.minor + 1, 0))];
  }
  return [comparator('=', version(p.major, p.minor, p.patch, p.prerelease))];
}

function caret(p: Partial): Comparator[] {
  if (p.major === null) {
    return [];
  }
  const minor = p.minor ?? 0;
  const patch = p.patch ?? 0;
  const lower = comparator('>=', version(p.major, minor, patch, p.prerelease));
  if (p.major > 0 || p.minor === null) {
    return [lower, comparator('<', version(p.major + 1, 0, 0))];
  }
  if (minor > 0 || p.patch === null) {
    return [lower, comparator('<', version(0, minor + 1, 0))];
  }
  return [lower, comparator('<', version(0, 0, patch + 1))];
}

function tilde(p: Partial): Comparator[] {
  if (p.major === null) {
    return [];
  }
  const lower = comparator('>=', version(p.major, p.minor ?? 0, p.patch ?? 0, p.prerelease));
  if (p.minor === null) {
    return [lower, comparator('<', version(p.major + 1, 0, 0))];
  }
  return [lower, comparator('<', version(p.major, p.minor + 1, 0))];
}

function primitive(op: Operator, p: Partial): Comparator[] {
  if (p.major === null) {
    return op === '<' || op === '>' ? [comparator('<', version(0, 0, 0, '0'))] : [];
  }
  const minor = p.minor ?? 0;
  const patch = p.patch ?? 0;
  if (p.patch !== null) {
    return [comparator(op, version(p.major, minor, patch, p.prerelease))];
  }
  // Partial versions: >1.2 means >=1.3.0, <=1.2 means <1.3.0, >=1.2 means >=1.2.0, <1.2 means <1.2.0.
  const next = p.minor === null ? version(p.major + 1, 0, 0) : version(p.major, minor + 1, 0);
  switch (op) {
    case '>':
      return [comparator('>=', next)];
    case '<=':
      return [comparator('<', next)];
    case '=':
      return xRange(p);
    default:
      return [comparator(op, version(p.major, minor, patch))];
  }
}

function parseSet(text: string, raw: string): Comparator[] {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === 'x' || trimmed === 'X') {
    return [];
  }
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (hyphen !== null) {
    const from = partial(hyphen[1] as string, raw);
    const to = partial(hyphen[2] as string, raw);
    const lower = from.major === null ? [] : [comparator('>=', version(from.major, from.minor ?? 0, from.patch ?? 0, from.prerelease))];
    const upper =
      to.major === null
        ? []
        : to.minor === null
          ? [comparator('<', version(to.major + 1, 0, 0))]
          : to.patch === null
            ? [comparator('<', version(to.major, to.minor + 1, 0))]
            : [comparator('<=', version(to.major, to.minor, to.patch, to.prerelease))];
    return [...lower, ...upper];
  }
  const out: Comparator[] = [];
  for (const token of trimmed.replace(/(<=|>=|<|>|=|\^|~)\s+/g, '$1').split(/\s+/)) {
    const match = /^(<=|>=|<|>|=|\^|~>?)?(.*)$/.exec(token);
    const op = match?.[1] ?? '';
    const p = partial(match?.[2] ?? '', raw);
    if (op === '^') {
      out.push(...caret(p));
    } else if (op === '~' || op === '~>') {
      out.push(...tilde(p));
    } else if (op === '') {
      out.push(...xRange(p));
    } else {
      out.push(...primitive(op as Operator, p));
    }
  }
  return out;
}

export function parseRange(text: string): Range {
  if (typeof text !== 'string') {
    fail(String(text), 'a range is text');
  }
  return { raw: text, sets: text.split('||').map((set) => parseSet(set, text)) };
}

export function isRange(text: string): boolean {
  try {
    parseRange(text);
    return true;
  } catch {
    return false;
  }
}

function test(c: Comparator, v: Version): boolean {
  const order = compareVersions(v, c.version);
  switch (c.op) {
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '>=':
      return order >= 0;
    case '=':
      return order === 0;
  }
}

/**
 * Whether a version satisfies a range. A prerelease satisfies a set only when one of the set's comparators
 * names a prerelease of the same MAJOR.MINOR.PATCH (so `^1.2.3-beta.1` admits `1.2.3-beta.2`, not
 * `1.3.0-beta.1`), unless `includePrerelease` says otherwise.
 */
export function satisfies(versionText: string | Version, range: string | Range, includePrerelease = false): boolean {
  const v = typeof versionText === 'string' ? parseVersion(versionText) : versionText;
  const r = typeof range === 'string' ? parseRange(range) : range;
  return r.sets.some((set) => {
    if (!set.every((c) => test(c, v))) {
      return false;
    }
    if (v.prerelease.length === 0 || includePrerelease) {
      return true;
    }
    return set.some((c) => c.version.prerelease.length > 0 && sameTuple(c.version, v));
  });
}

export function maxSatisfying(versions: readonly string[], range: string | Range): string | null {
  const r = typeof range === 'string' ? parseRange(range) : range;
  let best: string | null = null;
  for (const candidate of versions) {
    if (satisfies(candidate, r) && (best === null || compareVersions(candidate, best) > 0)) {
      best = candidate;
    }
  }
  return best;
}

export function minSatisfying(versions: readonly string[], range: string | Range): string | null {
  const r = typeof range === 'string' ? parseRange(range) : range;
  let best: string | null = null;
  for (const candidate of versions) {
    if (satisfies(candidate, r) && (best === null || compareVersions(candidate, best) < 0)) {
      best = candidate;
    }
  }
  return best;
}

/** The range in its plain comparator form: `>=1.2.3 <2.0.0 || >=3.0.0`. */
export function formatRange(range: string | Range): string {
  const r = typeof range === 'string' ? parseRange(range) : range;
  return r.sets.map((set) => (set.length === 0 ? '*' : set.map((c) => `${c.op === '=' ? '' : c.op}${formatVersion(c.version)}`).join(' '))).join(' || ');
}

/** Whether every version `b` allows, `a` allows too, judged on the versions given. */
export function coversOn(a: string, b: string, versions: readonly string[]): boolean {
  return versions.filter((v) => satisfies(v, b)).every((v) => satisfies(v, a));
}
