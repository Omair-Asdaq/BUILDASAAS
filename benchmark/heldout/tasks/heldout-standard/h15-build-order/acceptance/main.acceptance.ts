// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { CycleError, buildOrder } from '../snapshot/src/order.js';

function cycleOf(deps: Record<string, string[]>): string[] {
  try {
    buildOrder(deps);
  } catch (error) {
    if (error instanceof CycleError) {
      return error.cycle;
    }
    throw error;
  }
  throw new Error('expected a CycleError');
}

describe('buildOrder', () => {
  it('puts every package after its dependencies', () => {
    expect(buildOrder({ app: ['lib', 'util'], lib: ['util'], util: [] })).toEqual(['util', 'lib', 'app']);
  });

  it('takes the smallest ready package first', () => {
    expect(buildOrder({ c: [], b: [], a: ['c'] })).toEqual(['b', 'c', 'a']);
    expect(buildOrder({ web: ['react', 'lodash'] })).toEqual(['lodash', 'react', 'web']);
    expect(buildOrder({ z: [], y: ['z'], x: [] })).toEqual(['x', 'z', 'y']);
  });

  it('reports a cycle as a path from its smallest package back to it', () => {
    expect(cycleOf({ a: ['b'], b: ['c'], c: ['a'], d: [] })).toEqual(['a', 'b', 'c', 'a']);
    expect(cycleOf({ m: ['n'], n: ['k'], k: ['m'] })).toEqual(['k', 'm', 'n', 'k']);
    expect(cycleOf({ x: ['y'], y: ['x'], a: [], b: ['x'] })).toEqual(['x', 'y', 'x']);
    expect(cycleOf({ a: ['a'] })).toEqual(['a', 'a']);
  });

  it('never modifies its input', () => {
    const deps = { app: ['lib'], lib: [] as string[] };
    buildOrder(deps);
    expect(deps).toEqual({ app: ['lib'], lib: [] });
  });
});
