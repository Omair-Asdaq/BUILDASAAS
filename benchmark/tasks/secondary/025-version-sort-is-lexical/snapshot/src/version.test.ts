import { describe, expect, it } from 'vitest';

import { latestStable, sortReleases } from './releases.js';
import { compareVersions, parseVersion } from './version.js';

describe('versions', () => {
  it('parses a version with a pre-release and build metadata', () => {
    expect(parseVersion('v1.2.3-rc.1+build.5')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: ['rc', '1'] });
    expect(() => parseVersion('1.2')).toThrow(RangeError);
  });

  it('orders simple versions', () => {
    expect(Math.sign(compareVersions('1.2.3', '1.2.4'))).toBe(-1);
    expect(Math.sign(compareVersions('2.0.0', '1.9.9'))).toBe(1);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('puts a pre-release before its release', () => {
    expect(Math.sign(compareVersions('1.0.0-rc.1', '1.0.0'))).toBe(-1);
  });

  it('sorts tags newest first and finds the latest stable one', () => {
    expect(sortReleases(['1.0.0', 'junk', '1.2.0', '1.1.0'])).toEqual(['1.2.0', '1.1.0', '1.0.0']);
    expect(latestStable(['1.0.0', '1.1.0-rc.1'])).toBe('1.0.0');
    expect(latestStable(['junk'])).toBeNull();
  });
});
