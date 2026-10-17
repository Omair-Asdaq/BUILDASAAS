import { describe, expect, it } from 'vitest';
import { compareVersions, increment, isVersion, sortVersions } from './version.js';
import { formatRange, maxSatisfying, minSatisfying, satisfies } from './range.js';
import { clean, coerce, describeRange, intersects, versionDiff } from './describe.js';
import { simplifyRange, subset } from './subset.js';

describe('versions', () => {
  it('orders versions by semver precedence, prereleases before their release', () => {
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareVersions('1.0.0-alpha.beta', '1.0.0-beta')).toBe(-1);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0+build.5', '1.0.0')).toBe(0);
    expect(sortVersions(['1.10.0', '1.2.0', '1.2.0-beta.10', '1.2.0-beta.2'])).toEqual(['1.2.0-beta.2', '1.2.0-beta.10', '1.2.0', '1.10.0']);
    expect(isVersion('01.2.3')).toBe(false);
    expect(isVersion('v1.2.3')).toBe(true);
  });

  it('increments, compares and cleans versions', () => {
    expect(increment('1.2.3', 'minor')).toBe('1.3.0');
    expect(increment('1.2.3', 'prerelease', 'beta')).toBe('1.2.4-beta.0');
    expect(increment('1.2.4-beta.0', 'prerelease')).toBe('1.2.4-beta.1');
    expect(increment('2.0.0-rc.1', 'major')).toBe('2.0.0');
    expect(versionDiff('1.2.3', '2.0.0')).toBe('major');
    expect(versionDiff('1.2.3', '1.2.3+build.1')).toBeNull();
    expect(versionDiff('1.2.3-beta.1', '1.2.3')).toBe('prerelease');
    expect(coerce('release v2')).toBe('2.0.0');
    expect(clean(' =1.2.3 ')).toBe('1.2.3');
  });
});

describe('ranges', () => {
  it('reads carets, tildes, hyphens, x-ranges and unions', () => {
    expect(satisfies('1.9.0', '^1.2.0')).toBe(true);
    expect(satisfies('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfies('0.2.5', '^0.2.3')).toBe(true);
    expect(satisfies('0.3.0', '^0.2.3')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.3')).toBe(false);
    expect(satisfies('1.5.9', '1.2.3 - 1.5')).toBe(true);
    expect(satisfies('1.6.0', '1.2.3 - 1.5')).toBe(false);
    expect(satisfies('1.7.0', '>=1.0.0 <1.5.0 || >=2.0.0')).toBe(false);
    expect(satisfies('2.1.0', '>=1.0.0 <1.5.0 || >=2.0.0')).toBe(true);
    expect(formatRange('^1.2.3')).toBe('>=1.2.3 <2.0.0');
    expect(formatRange('~0.2')).toBe('>=0.2.0 <0.3.0');
    expect(formatRange('1.x || >=3')).toBe('>=1.0.0 <2.0.0 || >=3.0.0');
  });

  it('admits prereleases only on the same version tuple', () => {
    expect(satisfies('1.2.3-beta.2', '^1.2.3-beta.1')).toBe(true);
    expect(satisfies('1.3.0-beta.1', '^1.2.3-beta.1')).toBe(false);
    expect(satisfies('1.3.0-beta.1', '^1.2.3-beta.1', true)).toBe(true);
    expect(maxSatisfying(['1.2.0', '1.3.0-rc.1', '1.2.5', '2.0.0'], '^1.2.0')).toBe('1.2.5');
    expect(minSatisfying(['1.2.0', '1.3.0-rc.1', '1.2.5', '2.0.0'], '>1.2.0')).toBe('1.2.5');
  });

  it('compares ranges with each other', () => {
    expect(intersects('^1.2.0', '~1.5.0')).toBe(true);
    expect(intersects('^1.0.0', '^2.0.0')).toBe(false);
    expect(intersects('<1.0.0', '>=1.0.0')).toBe(false);
    expect(describeRange('^1.2.3')).toBe('at least 1.2.3 and below 2.0.0');
    expect(describeRange('1.2.3 || >2')).toBe('exactly 1.2.3 or at least 3.0.0');
    expect(subset('~1.2.3', '^1.0.0')).toBe(true);
    expect(subset('^1.0.0', '~1.2.3')).toBe(false);
    expect(simplifyRange(['1.0.0', '1.1.0', '1.2.0', '2.0.0'], '1.1.0 || 1.2.0 || ^2.0.0')).toBe('>=1.1.0');
  });
});
