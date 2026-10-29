import type { Registry } from '../registry/registry.js';
import { spec } from '../registry/names.js';
import { why } from '../query/why.js';
import type { Resolution } from '../resolve/types.js';
import { isPrerelease } from '../semver/version.js';
import { advisoriesFor, affects, atLeast, SEVERITIES } from './advisories.js';
import type { Advisory, Severity } from './advisories.js';

export interface Finding {
  readonly advisory: Advisory;
  readonly package: string;
  readonly version: string;
  /** Whether the root requires the package itself. */
  readonly direct: boolean;
  /** The shortest way the root reaches it. */
  readonly path: readonly string[];
  /** The newest release no advisory names and that is not yanked, or null. */
  readonly safeVersion: string | null;
}

export interface AuditReport {
  readonly findings: readonly Finding[];
  readonly counts: Readonly<Record<Severity, number>>;
  /** The installed packages with at least one finding, sorted. */
  readonly vulnerablePackages: readonly string[];
}

export function safeVersion(registry: Registry, advisories: readonly Advisory[], name: string): string | null {
  const candidates = registry
    .versions(name)
    .filter((candidate) => !candidate.yanked && !isPrerelease(candidate.version))
    .filter((candidate) => !advisories.some((advisory) => affects(advisory, name, candidate.version)));
  return candidates[candidates.length - 1]?.version ?? null;
}

/** Every advisory naming an installed version, at `level` or above; findings sorted by package, then severity. */
export function audit(resolution: Resolution, registry: Registry, advisories: readonly Advisory[], level: Severity = 'low'): AuditReport {
  const findings: Finding[] = [];
  const direct = new Set(resolution.edges.filter((edge) => edge.from === 'root').map((edge) => edge.to));
  for (const [name, version] of Object.entries(resolution.packages)) {
    const matching = advisoriesFor(advisories, name, version).filter((advisory) => atLeast(advisory.severity, level));
    if (matching.length === 0) {
      continue;
    }
    const path = why(resolution, name, 1)[0] ?? ['root', spec(name, version)];
    const safe = registry.has(name) ? safeVersion(registry, advisories, name) : null;
    for (const advisory of matching) {
      findings.push({ advisory, package: name, version, direct: direct.has(name), path, safeVersion: safe });
    }
  }
  findings.sort((a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : 0));
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, findings.filter((finding) => finding.advisory.severity === severity).length])) as Record<Severity, number>;
  return { findings, counts, vulnerablePackages: [...new Set(findings.map((finding) => finding.package))].sort() };
}

export function formatAudit(report: AuditReport): string {
  if (report.findings.length === 0) {
    return 'found 0 vulnerabilities';
  }
  const lines = report.findings.map((finding) => {
    const fix = finding.safeVersion === null ? 'no fix available' : `fixed in ${finding.safeVersion}`;
    return `${finding.advisory.severity.padEnd(8)} ${finding.package}@${finding.version}  ${finding.advisory.id} ${finding.advisory.title} (${fix}; via ${finding.path.join(' > ')})`;
  });
  const total = report.findings.length;
  const parts = [...SEVERITIES].reverse().filter((severity) => report.counts[severity] > 0).map((severity) => `${report.counts[severity]} ${severity}`);
  return `${lines.join('\n')}\nfound ${total} ${total === 1 ? 'vulnerability' : 'vulnerabilities'} (${parts.join(', ')})`;
}

/** 1 when a finding is at `level` or above, else 0. */
export function auditExitCode(report: AuditReport, level: Severity): number {
  return report.findings.some((finding) => atLeast(finding.advisory.severity, level)) ? 1 : 0;
}
