import { PkgError } from '../errors.js';
import { checkName } from '../registry/names.js';
import type { PackageVersion, PublishInput, Registry } from '../registry/registry.js';
import { isRange, satisfies } from '../semver/range.js';
import { compareVersions, formatVersion, isPrerelease, parseVersion } from '../semver/version.js';

export interface PublishCheck {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * What would stop a publish: a bad name or version, a version already published, a release below `latest`
 * without a tag, a prerelease tagged `latest`, a dependency that does not exist or that no published version
 * satisfies. Warnings: unpinned ranges, unknown peers, no license.
 */
export function checkPublish(registry: Registry, input: PublishInput, tag: string | null = null): PublishCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    checkName(input.name);
  } catch (error) {
    return { errors: [(error as Error).message], warnings };
  }
  let version: string;
  try {
    version = formatVersion(parseVersion(input.version));
  } catch (error) {
    return { errors: [(error as Error).message], warnings };
  }
  if (registry.has(input.name)) {
    const published = registry.versions(input.name);
    if (published.some((candidate) => candidate.version === version)) {
      errors.push(`${input.name}@${version} is already published`);
    }
    const latest = registry.distTags(input.name).latest;
    if (!isPrerelease(version) && latest !== undefined && compareVersions(version, latest) < 0 && tag === null) {
      errors.push(`${version} is below latest (${latest}); publish it with a tag`);
    }
  }
  if (isPrerelease(version) && (tag === null || tag === 'latest')) {
    errors.push('a prerelease needs a tag other than latest');
  }
  for (const kind of ['dependencies', 'optionalDependencies'] as const) {
    for (const [name, range] of Object.entries(input[kind] ?? {})) {
      if (name === input.name) {
        errors.push(`${name} lists itself`);
        continue;
      }
      if (!isRange(range)) {
        errors.push(`${name}@${range} is not a range`);
        continue;
      }
      if (!registry.has(name)) {
        (kind === 'optionalDependencies' ? warnings : errors).push(`${name} is not in the registry`);
        continue;
      }
      if (!registry.versions(name).some((candidate) => !candidate.yanked && satisfies(candidate.version, range))) {
        (kind === 'optionalDependencies' ? warnings : errors).push(`no published version of ${name} matches ${range}`);
      }
      if (range.trim() === '*' || range.trim() === '' || range.trim() === 'x') {
        warnings.push(`${name} is unpinned`);
      }
    }
  }
  for (const name of Object.keys(input.peerDependencies ?? {})) {
    if (!registry.has(name)) {
      warnings.push(`peer ${name} is not in the registry`);
    }
  }
  if (input.license === undefined) {
    warnings.push('no license');
  }
  return { errors, warnings };
}

/** Publishes after `checkPublish`, refusing on any error; a tag other than `latest` is set as well. */
export function publishChecked(registry: Registry, input: PublishInput, tag: string | null = null): PackageVersion {
  const check = checkPublish(registry, input, tag);
  if (check.errors.length > 0) {
    throw new PkgError('publish_refused', check.errors.join('; '));
  }
  const published = registry.publish(input);
  if (tag !== null && tag !== 'latest') {
    registry.tag(published.name, tag, published.version);
  }
  return published;
}
