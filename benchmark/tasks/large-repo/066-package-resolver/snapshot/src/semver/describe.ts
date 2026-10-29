import { compareVersions, formatVersion, parseVersion } from './version.js';
import type { Version } from './version.js';
import { parseRange } from './range.js';
import type { Comparator } from './range.js';

export type VersionDiff = 'major' | 'minor' | 'patch' | 'prerelease';

/** The most significant part in which two versions differ (build metadata aside), or null when they are equal. */
export function versionDiff(a: string, b: string): VersionDiff | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left.major !== right.major) {
    return 'major';
  }
  if (left.minor !== right.minor) {
    return 'minor';
  }
  if (left.patch !== right.patch) {
    return 'patch';
  }
  return compareVersions(left, right) === 0 ? null : 'prerelease';
}

export interface Bound {
  readonly version: Version;
  readonly inclusive: boolean;
}

/** The tightest lower and upper bounds of a set of comparators. */
export function setBounds(set: readonly Comparator[]): { lower: Bound | null; upper: Bound | null } {
  let lower: Bound | null = null;
  let upper: Bound | null = null;
  for (const c of set) {
    if (c.op === '>' || c.op === '>=' || c.op === '=') {
      const inclusive = c.op !== '>';
      const order = lower === null ? 1 : compareVersions(c.version, lower.version);
      if (order > 0 || (order === 0 && !inclusive)) {
        lower = { version: c.version, inclusive };
      }
    }
    if (c.op === '<' || c.op === '<=' || c.op === '=') {
      const inclusive = c.op !== '<';
      const order = upper === null ? -1 : compareVersions(c.version, upper.version);
      if (order < 0 || (order === 0 && !inclusive)) {
        upper = { version: c.version, inclusive };
      }
    }
  }
  return { lower, upper };
}

function satisfiable(set: readonly Comparator[]): boolean {
  const { lower, upper } = setBounds(set);
  if (lower === null || upper === null) {
    return true;
  }
  const order = compareVersions(lower.version, upper.version);
  return order < 0 || (order === 0 && lower.inclusive && upper.inclusive);
}

/** Whether some version could satisfy both ranges, judged on version order (the prerelease rule aside). */
export function intersects(a: string, b: string): boolean {
  const left = parseRange(a);
  const right = parseRange(b);
  return left.sets.some((x) => right.sets.some((y) => satisfiable([...x, ...y])));
}

/** Whether a range can be satisfied at all. */
export function isSatisfiable(range: string): boolean {
  return parseRange(range).sets.some((set) => satisfiable(set));
}

/** A range in words: `at least 1.2.3 and below 2.0.0`, `exactly 1.0.0`, `any version`; sets joined by `or`. */
export function describeRange(range: string): string {
  return parseRange(range)
    .sets.map((set) => {
      const { lower, upper } = setBounds(set);
      if (lower === null && upper === null) {
        return 'any version';
      }
      if (lower !== null && upper !== null && lower.inclusive && upper.inclusive && compareVersions(lower.version, upper.version) === 0) {
        return `exactly ${formatVersion(lower.version)}`;
      }
      const parts: string[] = [];
      if (lower !== null) {
        parts.push(`${lower.inclusive ? 'at least' : 'above'} ${formatVersion(lower.version)}`);
      }
      if (upper !== null) {
        parts.push(`${upper.inclusive ? 'at most' : 'below'} ${formatVersion(upper.version)}`);
      }
      return parts.join(' and ');
    })
    .join(' or ');
}

/** The first version-looking part of a text, as a full version: `v2` is 2.0.0, `release 1.4` is 1.4.0. */
export function coerce(text: string): string | null {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text);
  if (match === null) {
    return null;
  }
  return `${Number(match[1])}.${Number(match[2] ?? 0)}.${Number(match[3] ?? 0)}`;
}

/** A version written loosely (`v1.2.3`, ` =1.2.3 `) in its plain form, or null. */
export function clean(text: string): string | null {
  try {
    return formatVersion(parseVersion(text.trim()));
  } catch {
    return null;
  }
}
