// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { Emitter } from '../snapshot/src/emitter.js';

type Events = { saved: number };

describe('emitting while listeners change', () => {
  it('calls the listener after a once listener', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    emitter.once('saved', () => calls.push('once'));
    emitter.on('saved', () => calls.push('a'));
    emitter.on('saved', () => calls.push('b'));
    emitter.emit('saved', 1);
    emitter.emit('saved', 2);
    expect(calls).toEqual(['once', 'a', 'b', 'a', 'b']);
    expect(emitter.listenerCount('saved')).toBe(2);
  });

  it('calls every listener after several once listeners in a row', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    emitter.once('saved', () => calls.push('o1'));
    emitter.once('saved', () => calls.push('o2'));
    emitter.on('saved', () => calls.push('a'));
    emitter.emit('saved', 1);
    expect(calls).toEqual(['o1', 'o2', 'a']);
  });

  it('does not call a listener added during an emit until the next emit', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    let added = false;
    emitter.on('saved', () => {
      calls.push('a');
      if (!added) {
        added = true;
        emitter.on('saved', () => calls.push('late'));
      }
    });
    emitter.emit('saved', 1);
    expect(calls).toEqual(['a']);
    emitter.emit('saved', 2);
    expect(calls).toEqual(['a', 'a', 'late']);
  });

  it('still calls a listener removed during an emit by an earlier one, then never again', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    const third = (): void => {
      calls.push('c');
    };
    emitter.on('saved', () => {
      calls.push('a');
      emitter.off('saved', third);
    });
    emitter.on('saved', () => calls.push('b'));
    emitter.on('saved', third);
    emitter.emit('saved', 1);
    emitter.emit('saved', 2);
    expect(calls).toEqual(['a', 'b', 'c', 'a', 'b']);
  });

  it('calls a once listener at most once when the event is emitted from inside a listener', () => {
    const emitter = new Emitter<Events>();
    let onceCalls = 0;
    let nested = false;
    emitter.on('saved', () => {
      if (!nested) {
        nested = true;
        emitter.emit('saved', 99);
      }
    });
    emitter.once('saved', () => {
      onceCalls += 1;
    });
    emitter.emit('saved', 1);
    expect(onceCalls).toBe(1);
    expect(emitter.listenerCount('saved')).toBe(1);
  });

  it('lets off cancel a pending once by the function given to once', () => {
    const emitter = new Emitter<Events>();
    const calls: number[] = [];
    const handler = (id: number): void => {
      calls.push(id);
    };
    emitter.once('saved', handler);
    expect(emitter.listenerCount('saved')).toBe(1);
    emitter.off('saved', handler);
    expect(emitter.listenerCount('saved')).toBe(0);
    emitter.emit('saved', 1);
    expect(calls).toEqual([]);

    const stop = emitter.once('saved', handler);
    stop();
    emitter.emit('saved', 2);
    expect(calls).toEqual([]);
  });

  it('removes the earliest registration of a function registered twice', () => {
    const emitter = new Emitter<Events>();
    const calls: number[] = [];
    const handler = (id: number): void => {
      calls.push(id);
    };
    emitter.on('saved', handler);
    emitter.on('saved', handler);
    emitter.off('saved', handler);
    expect(emitter.listenerCount('saved')).toBe(1);
    emitter.emit('saved', 5);
    expect(calls).toEqual([5]);
  });
});
