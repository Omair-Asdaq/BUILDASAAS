export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** The pre-release identifiers, split on `.`; empty for a release. */
  prerelease: string[];
}

const PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text: string): Version {
  const match = PATTERN.exec(text.trim());
  if (match === null) {
    throw new RangeError(`not a version: ${text}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
}

/** Negative when `a` is older than `b`, positive when newer, 0 when they are the same release. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const leftCore = [left.major, left.minor, left.patch].join('.');
  const rightCore = [right.major, right.minor, right.patch].join('.');
  if (leftCore !== rightCore) {
    return leftCore < rightCore ? -1 : 1;
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    // A pre-release is older than its release.
    return right.prerelease.length - left.prerelease.length;
  }
  const leftPre = left.prerelease.join('.');
  const rightPre = right.prerelease.join('.');
  return leftPre === rightPre ? 0 : leftPre < rightPre ? -1 : 1;
}
