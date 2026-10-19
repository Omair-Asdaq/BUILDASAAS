// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { parseVersion, satisfies } from '../snapshot/src/semver.js';

describe('versions', () => {
  it('reads exactly MAJOR.MINOR.PATCH', () => {
    expect(parseVersion('10.20.30')).toEqual({ major: 10, minor: 20, patch: 30 });
    expect(parseVersion('0.0.0')).toEqual({ major: 0, minor: 0, patch: 0 });
    for (const bad of ['1.2', '1.2.3.4', 'v1.2.3', '01.2.3', '1.02.3', '1.2.3-beta', ' 1.2.3', '1.2.x']) {
      expect(parseVersion(bad)).toBeNull();
    }
  });
});

describe('ranges', () => {
  it('caret stops below the next breaking version, by the major, the minor or the patch', () => {
    expect(satisfies('1.2.3', '^1.0.0')).toBe(true);
    expect(satisfies('1.9.9', '^1.2.3')).toBe(true);
    expect(satisfies('1.2.2', '^1.2.3')).toBe(false);
    expect(satisfies('2.0.0', '^1.0.0')).toBe(false);
    expect(satisfies('0.2.5', '^0.2.3')).toBe(true);
    expect(satisfies('0.3.0', '^0.2.3')).toBe(false);
    expect(satisfies('0.0.3', '^0.0.3')).toBe(true);
    expect(satisfies('0.0.4', '^0.0.3')).toBe(false);
  });

  it('tilde stops below the next minor', () => {
    expect(satisfies('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.3')).toBe(false);
    expect(satisfies('1.2.2', '~1.2.3')).toBe(false);
    expect(satisfies('0.1.7', '~0.1.0')).toBe(true);
  });

  it('comparators combine, and every one must hold', () => {
    expect(satisfies('1.5.0', '>=1.2.0 <2.0.0')).toBe(true);
    expect(satisfies('2.0.0', '>=1.2.0 <2.0.0')).toBe(false);
    expect(satisfies('1.2.3', '  >=1.0.0   <2.0.0 ')).toBe(true);
    expect(satisfies('1.0.0', '>1.0.0')).toBe(false);
    expect(satisfies('1.0.0', '<=1.0.0')).toBe(true);
    expect(satisfies('1.0.0', '1.0.0')).toBe(true);
    expect(satisfies('1.0.0', '=1.0.1')).toBe(false);
    expect(satisfies('1.10.0', '>1.9.0')).toBe(true);
  });

  it('star matches any version, and only a version', () => {
    expect(satisfies('3.4.5', '*')).toBe(true);
    expect(satisfies('v1.0.0', '*')).toBe(false);
    expect(satisfies('01.2.3', '*')).toBe(false);
  });

  it('refuses what it cannot read, without throwing', () => {
    expect(satisfies('1.2', '>=1.0.0')).toBe(false);
    expect(satisfies('1.2.3', '')).toBe(false);
    expect(satisfies('1.2.3', '   ')).toBe(false);
    expect(satisfies('1.2.3', '>> 1.0.0')).toBe(false);
    expect(satisfies('1.2.3', '>= 1.0.0')).toBe(false);
    expect(satisfies('1.2.3', '^1.x')).toBe(false);
    expect(satisfies('1.2.3', '!1.0.0')).toBe(false);
  });
});
