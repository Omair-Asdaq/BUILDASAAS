import type { Registry } from '../registry/registry.js';
import { spec } from '../registry/names.js';
import type { Resolution } from '../resolve/types.js';
import { licenseIds, parseLicense, permits } from './spdx.js';

export interface LicensePolicy {
  /** When given, an expression must be satisfiable with these ids alone. */
  readonly allow?: readonly string[];
  /** Ids that may not be relied on: an expression must be satisfiable without them. */
  readonly deny?: readonly string[];
}

export interface LicenseViolation {
  readonly package: string;
  readonly license: string;
  readonly reason: string;
}

/** Installed packages by license text, licenses sorted, packages sorted. */
export function licenseReport(resolution: Resolution, registry: Registry): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, version] of Object.entries(resolution.packages)) {
    const license = registry.get(name, version).license;
    (out[license] ??= []).push(spec(name, version));
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([license, packages]) => [license, packages.sort()]));
}

export function checkLicenses(resolution: Resolution, registry: Registry, policy: LicensePolicy): LicenseViolation[] {
  const violations: LicenseViolation[] = [];
  const denied = new Set(policy.deny ?? []);
  for (const [name, version] of Object.entries(resolution.packages)) {
    const license = registry.get(name, version).license;
    const pkg = spec(name, version);
    if (license === 'UNLICENSED' || license.startsWith('SEE LICENSE IN')) {
      if (policy.allow !== undefined && !policy.allow.includes(license)) {
        violations.push({ package: pkg, license, reason: 'not an open license' });
      }
      continue;
    }
    let expression;
    try {
      expression = parseLicense(license);
    } catch {
      violations.push({ package: pkg, license, reason: 'not a license expression' });
      continue;
    }
    const ids = licenseIds(expression);
    if (policy.allow !== undefined && !permits(expression, new Set(policy.allow.filter((id) => !denied.has(id))))) {
      violations.push({ package: pkg, license, reason: 'not allowed' });
      continue;
    }
    if (denied.size > 0 && !permits(expression, new Set(ids.filter((id) => !denied.has(id))))) {
      violations.push({ package: pkg, license, reason: 'denied' });
    }
  }
  return violations.sort((a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : 0));
}
