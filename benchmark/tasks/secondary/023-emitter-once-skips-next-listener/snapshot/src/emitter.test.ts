import { describe, expect, it } from 'vitest';

import { Emitter } from './emitter.js';

type Events = { saved: number; closed: string };

describe('Emitter', () => {
  it('calls listeners in the order they were added', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    emitter.on('saved', (id) => calls.push(`first ${String(id)}`));
    emitter.on('saved', (id) => calls.push(`second ${String(id)}`));
    emitter.emit('saved', 7);
    expect(calls).toEqual(['first 7', 'second 7']);
  });

  it('removes a listener with the function on returns', () => {
    const emitter = new Emitter<Events>();
    const calls: string[] = [];
    const stop = emitter.on('closed', (reason) => calls.push(reason));
    stop();
    emitter.emit('closed', 'done');
    expect(calls).toEqual([]);
    expect(emitter.listenerCount('closed')).toBe(0);
  });

  it('runs a lone once listener a single time', () => {
    const emitter = new Emitter<Events>();
    let calls = 0;
    emitter.once('saved', () => {
      calls += 1;
    });
    emitter.emit('saved', 1);
    emitter.emit('saved', 2);
    expect(calls).toBe(1);
  });
});
