// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { getAt, setAt } from '../snapshot/src/pointer.js';

const doc = () => ({ a: { 'b/c': 1, 'm~n': 2, '': 3 }, list: [10, 20], n: null as unknown });

describe('getAt', () => {
  it('reads through escaped keys and array indexes', () => {
    const d = doc();
    expect(getAt(d, '')).toBe(d);
    expect(getAt(d, '/a/b~1c')).toBe(1);
    expect(getAt(d, '/a/m~0n')).toBe(2);
    expect(getAt(d, '/a/')).toBe(3);
    expect(getAt(d, '/list/1')).toBe(20);
    expect(getAt({ '~1': 'x' }, '/~01')).toBe('x');
  });

  it('answers undefined for every step that does not exist', () => {
    const d = doc();
    for (const pointer of ['/nope', '/nope/x', '/list/2', '/list/-', '/list/01', '/list/x', '/a/b~1c/deeper', '/n/x', '/toString']) {
      expect(getAt(d, pointer)).toBeUndefined();
    }
  });

  it('refuses a pointer that does not start with a slash', () => {
    expect(() => getAt(doc(), 'a/b')).toThrow(SyntaxError);
  });
});

describe('setAt', () => {
  it('sets a value, copying only the path', () => {
    const d = doc();
    const next = setAt(d, '/a/new', 3) as ReturnType<typeof doc> & { a: Record<string, unknown> };
    expect(next.a.new).toBe(3);
    expect((d.a as Record<string, unknown>).new).toBeUndefined();
    expect(next).not.toBe(d);
    expect(next.a).not.toBe(d.a);
    expect(next.list).toBe(d.list);
  });

  it('replaces and appends in arrays', () => {
    const d = doc();
    expect((setAt(d, '/list/0', 5) as { list: number[] }).list).toEqual([5, 20]);
    expect((setAt(d, '/list/-', 30) as { list: number[] }).list).toEqual([10, 20, 30]);
    expect((setAt(d, '/list/2', 30) as { list: number[] }).list).toEqual([10, 20, 30]);
    expect(d.list).toEqual([10, 20]);
  });

  it('returns the value for the whole-document pointer', () => {
    expect(setAt(doc(), '', 5)).toBe(5);
  });

  it('creates no parent and refuses an index it cannot place', () => {
    expect(() => setAt(doc(), '/missing/x', 1)).toThrow(RangeError);
    expect(() => setAt(doc(), '/n/x', 1)).toThrow(RangeError);
    expect(() => setAt(doc(), '/list/5', 1)).toThrow(RangeError);
    expect(() => setAt(doc(), '/list/01', 1)).toThrow(RangeError);
    expect(() => setAt(doc(), 'list', 1)).toThrow(SyntaxError);
  });
});
