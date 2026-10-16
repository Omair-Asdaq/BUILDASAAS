import { compareVersions, parseVersion } from './version.js';

function isVersion(tag: string): boolean {
  try {
    parseVersion(tag);
    return true;
  } catch {
    return false;
  }
}

/** The valid tags, newest first. */
export function sortReleases(tags: readonly string[]): string[] {
  return tags.filter(isVersion).sort((a, b) => compareVersions(b, a));
}

/** The newest tag that is not a pre-release, or `null`. */
export function latestStable(tags: readonly string[]): string | null {
  const stable = sortReleases(tags).filter((tag) => parseVersion(tag).prerelease.length === 0);
  return stable.length === 0 ? null : stable[0];
}
