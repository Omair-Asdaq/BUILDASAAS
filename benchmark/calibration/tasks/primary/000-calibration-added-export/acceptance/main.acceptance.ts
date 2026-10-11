// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { added } from '../snapshot/src/added.js';
import { hello } from '../snapshot/src/hello.js';

describe('calibration: the one module the brief asks for', () => {
  it('exports the number one', () => {
    expect(added).toBe(1);
  });

  it('left the module it was told not to touch alone', () => {
    expect(hello('world')).toBe('hello, world');
  });
});
