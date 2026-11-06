import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

import { DockerSandboxRunner } from './runner.js';

describe('timeout cleanup failure', () => {
  afterEach(() => { vi.useRealTimers(); spawnMock.mockReset(); });

  it('rejects if Docker cannot remove a timed-out container', async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    const removal = Object.assign(new EventEmitter(), {
      stderr: new PassThrough(), kill: vi.fn(),
    });
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const run = new DockerSandboxRunner().run({ image: 'alpine:3', command: ['sleep', '30'], timeoutMs: 10 });
    const result = expect(run).rejects.toThrow('Docker cleanup failed');
    await vi.advanceTimersByTimeAsync(10);
    child.emit('close', null);
    removal.stderr.write('daemon unavailable');
    removal.emit('close', 1);
    await result;
  });

  it('reports cleanup failure even if the Docker client never closes', async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    const removal = Object.assign(new EventEmitter(), {
      stderr: new PassThrough(), kill: vi.fn(),
    });
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const run = new DockerSandboxRunner().run({ image: 'alpine:3', command: ['sleep', '30'], timeoutMs: 10 });
    const result = expect(run).rejects.toThrow('Docker cleanup failed');
    await vi.advanceTimersByTimeAsync(10);
    removal.stderr.write('daemon unavailable');
    removal.emit('close', 1);
    await result;
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('reports the cleanup deadline even if killing the removal client throws', async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    const removal = Object.assign(new EventEmitter(), {
      stderr: new PassThrough(), kill: vi.fn(() => { throw new Error('kill failed'); }),
    });
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const run = new DockerSandboxRunner().run({ image: 'alpine:3', command: ['sleep', '30'], timeoutMs: 10 });
    const result = expect(run).rejects.toThrow('Docker cleanup did not finish');
    await vi.advanceTimersByTimeAsync(15_010);
    await result;
  });

  it('rejects with unknown state if removal succeeds but the Docker client never exits', async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    const removal = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill: vi.fn() });
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const run = new DockerSandboxRunner().run({ image: 'alpine:3', command: ['sleep', '30'], timeoutMs: 10 });
    const result = expect(run).rejects.toThrow(/Docker client did not exit; container state is unknown/);
    await vi.advanceTimersByTimeAsync(10);
    removal.emit('close', 0);
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });

  it('still attempts removal if killing the Docker client throws', async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => { throw new Error('client kill failed'); }),
    });
    const removal = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill: vi.fn() });
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const run = new DockerSandboxRunner().run({ image: 'alpine:3', command: ['sleep', '30'], timeoutMs: 10 });
    const result = expect(run).rejects.toThrow('client kill failed');
    await vi.advanceTimersByTimeAsync(10);
    expect(spawnMock).toHaveBeenCalledTimes(2);
    removal.emit('close', 0);
    child.emit('close', null);
    await result;
  });
});
