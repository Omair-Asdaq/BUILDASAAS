import { setBounds } from './describe.js';
import type { Bound } from './describe.js';
import { parseRange, satisfies } from './range.js';
import { compareVersions } from './version.js';

function empty(lower: Bound | null, upper: Bound | null): boolean {
  if (lower === null || upper === null) {
    return false;
  }
  const order = compareVersions(lower.version, upper.version);
  return order > 0 || (order === 0 && !(lower.inclusive && upper.inclusive));
}

/** Whether the lower bound `inner` is at least as tight as `outer`. */
function lowerWithin(inner: Bound | null, outer: Bound | null): boolean {
  if (outer === null) {
    return true;
  }
  if (inner === null) {
    return false;
  }
  const order = compareVersions(inner.version, outer.version);
  return order > 0 || (order === 0 && (outer.inclusive || !inner.inclusive));
}

function upperWithin(inner: Bound | null, outer: Bound | null): boolean {
  if (outer === null) {
    return true;
  }
  if (inner === null) {
    return false;
  }
  const order = compareVersions(inner.version, outer.version);
  return order < 0 || (order === 0 && (outer.inclusive || !inner.inclusive));
}

/**
 * Whether every version `sub` allows, `dom` allows too: each set of `sub` must lie inside one set of `dom`,
 * judged on bounds (the prerelease rule aside).
 */
export function subset(sub: string, dom: string): boolean {
  const outer = parseRange(dom).sets.map((set) => setBounds(set));
  return parseRange(sub).sets.every((set) => {
    const { lower, upper } = setBounds(set);
    if (empty(lower, upper)) {
      return true;
    }
    return outer.some((bounds) => lowerWithin(lower, bounds.lower) && upperWithin(upper, bounds.upper));
  });
}

/**
 * A shorter range that allows the same of the given versions: each run of consecutive allowed versions
 * becomes `a - b`, `>=a`, `<=b`, `a` or `*`. The original is kept when it is not longer.
 */
export function simplifyRange(versions: readonly string[], range: string): string {
  const sorted = [...versions].sort(compareVersions);
  const runs: [string, string | null][] = [];
  let first: string | null = null;
  let previous: string | null = null;
  for (const version of sorted) {
    if (satisfies(version, range)) {
      first ??= version;
      previous = version;
    } else if (first !== null) {
      runs.push([first, previous]);
      first = null;
    }
  }
  if (first !== null) {
    runs.push([first, null]);
  }
  const parts = runs.map(([from, to]) => {
    if (from === to) {
      return from;
    }
    if (to === null) {
      return from === sorted[0] ? '*' : `>=${from}`;
    }
    return from === sorted[0] ? `<=${to}` : `${from} - ${to}`;
  });
  const simplified = parts.length === 0 ? range : parts.join(' || ');
  return simplified.length < range.length ? simplified : range;
}
