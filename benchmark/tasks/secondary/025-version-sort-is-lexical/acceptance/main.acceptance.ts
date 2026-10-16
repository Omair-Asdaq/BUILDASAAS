// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { latestStable, sortReleases } from '../snapshot/src/releases.js';
import { compareVersions } from '../snapshot/src/version.js';

const sign = (a: string, b: string): number => Math.sign(compareVersions(a, b));

describe('semantic version precedence', () => {
  it('compares major, minor and patch numerically', () => {
    expect(sign('1.10.0', '1.9.0')).toBe(1);
    expect(sign('1.9.0', '1.10.0')).toBe(-1);
    expect(sign('10.0.0', '9.99.99')).toBe(1);
    expect(sign('1.2.10', '1.2.9')).toBe(1);
  });

  it('orders pre-releases identifier by identifier', () => {
    const ordered = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
    ];
    for (let index = 0; index + 1 < ordered.length; index += 1) {
      expect(sign(ordered[index], ordered[index + 1])).toBe(-1);
      expect(sign(ordered[index + 1], ordered[index])).toBe(1);
    }
    expect(sign('2.0.0-rc.10', '2.0.0-rc.9')).toBe(1);
  });

  it('ignores a leading v and build metadata', () => {
    expect(compareVersions('v1.0.0+build.5', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-rc.1+a', '1.0.0-rc.1+b')).toBe(0);
  });

  it('sorts tags and finds the latest stable one by precedence', () => {
    const tags = ['v1.9.0', '1.10.0', 'junk', '1.10.0-rc.2', '1.10.0-rc.10', '1.2.0'];
    expect(sortReleases(tags)).toEqual(['1.10.0', '1.10.0-rc.10', '1.10.0-rc.2', 'v1.9.0', '1.2.0']);
    expect(latestStable(tags)).toBe('1.10.0');
  });
});
