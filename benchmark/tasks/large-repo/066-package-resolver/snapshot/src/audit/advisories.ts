import { PkgError } from '../errors.js';
import { checkName } from '../registry/names.js';
import { parseRange, satisfies } from '../semver/range.js';
import { compareVersions } from '../semver/version.js';

export type Severity = 'low' | 'moderate' | 'high' | 'critical';

export const SEVERITIES: readonly Severity[] = ['low', 'moderate', 'high', 'critical'];

export interface Advisory {
  readonly id: string;
  readonly package: string;
  /** The vulnerable versions. */
  readonly range: string;
  readonly severity: Severity;
  readonly title: string;
}

export function checkAdvisory(input: { id?: unknown; package?: unknown; range?: unknown; severity?: unknown; title?: unknown }): Advisory {
  if (typeof input.id !== 'string' || input.id.trim() === '') {
    throw new PkgError('invalid_args', 'an advisory needs an id');
  }
  const name = checkName(input.package);
  if (typeof input.range !== 'string') {
    throw new PkgError('invalid_range', `advisory ${input.id} has no range`);
  }
  parseRange(input.range);
  if (!SEVERITIES.includes(input.severity as Severity)) {
    throw new PkgError('invalid_args', `advisory ${input.id} has an unknown severity`);
  }
  return { id: input.id, package: name, range: input.range, severity: input.severity as Severity, title: typeof input.title === 'string' ? input.title : '' };
}

export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

export function atLeast(severity: Severity, level: Severity): boolean {
  return severityRank(severity) >= severityRank(level);
}

/** Whether an advisory names this version; prereleases inside the range count. */
export function affects(advisory: Advisory, name: string, version: string): boolean {
  return advisory.package === name && satisfies(version, advisory.range, true);
}

/** The advisories naming a version, most severe first, then by id. */
export function advisoriesFor(advisories: readonly Advisory[], name: string, version: string): Advisory[] {
  return advisories
    .filter((advisory) => affects(advisory, name, version))
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The given versions of a package that some advisory names, oldest first. */
export function vulnerableVersions(advisories: readonly Advisory[], name: string, versions: readonly string[]): string[] {
  return versions.filter((version) => advisories.some((advisory) => affects(advisory, name, version))).sort(compareVersions);
}

export function parseAdvisories(text: string): Advisory[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PkgError('invalid_args', 'advisories are not JSON');
  }
  if (!Array.isArray(data)) {
    throw new PkgError('invalid_args', 'advisories are a list');
  }
  const out = data.map((item) => checkAdvisory((item ?? {}) as Record<string, unknown>));
  const ids = new Set<string>();
  for (const advisory of out) {
    if (ids.has(advisory.id)) {
      throw new PkgError('invalid_args', `advisory ${advisory.id} is listed twice`);
    }
    ids.add(advisory.id);
  }
  return out;
}
