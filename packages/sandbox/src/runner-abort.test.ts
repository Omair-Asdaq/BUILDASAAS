import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

import { DockerSandboxRunner } from './runner.js';

/** A child or removal process whose events the test drives by hand. */
function fakeProcess(): EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => void } {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
}

describe('aborting a sandbox run', () => {
  afterEach(() => {
    vi.useRealTimers();
    spawnMock.mockReset();
  });

  it('kills the command and removes the container before rejecting with the abort', async () => {
    const child = fakeProcess();
    const removal = fakeProcess();
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const caller = new AbortController();
    const run = new DockerSandboxRunner().run({
      image: 'alpine:3',
      command: ['sleep', '30'],
      timeoutMs: 60_000,
      signal: caller.signal,
    });
    const outcome = expect(run).rejects.toThrow('cancellation was requested');

    caller.abort(new Error('cancellation was requested'));

    // The command is killed and Docker is asked to remove the container by name: killing the `docker
    // run` client alone would leave the workload alive.
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[1]?.[1]).toEqual(['rm', '-f', expect.any(String) as unknown]);
    // The caller's promise settles only once that removal has answered.
    removal.emit('close', 0);
    child.emit('close', null);
    await outcome;
  });

  it('starts nothing when the signal has already aborted', async () => {
    const caller = new AbortController();
    caller.abort();

    await expect(
      new DockerSandboxRunner().run({
        image: 'alpine:3',
        command: ['sleep', '30'],
        signal: caller.signal,
      }),
    ).rejects.toThrow(/abort/i);
    // No container was created, so there is nothing to clean up.
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('waits for container removal when the killed client reports an error', async () => {
    const child = fakeProcess();
    const removal = fakeProcess();
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const caller = new AbortController();
    const run = new DockerSandboxRunner().run({ image: 'alpine:3', command: ['sleep', '30'], signal: caller.signal });
    let settled = false;
    void run.then(() => { settled = true; }, () => { settled = true; });
    caller.abort();
    child.emit('error', new Error('kill failed'));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    removal.stderr.write('daemon unavailable');
    removal.emit('close', 1);
    await expect(run).rejects.toThrow('Docker cleanup failed');
  });

  it('leaves a finished run untouched when the signal aborts afterwards', async () => {
    const child = fakeProcess();
    spawnMock.mockReturnValueOnce(child);
    const caller = new AbortController();
    const run = new DockerSandboxRunner().run({
      image: 'alpine:3',
      command: ['true'],
      signal: caller.signal,
    });

    child.emit('close', 0);
    await expect(run).resolves.toMatchObject({ exitCode: 0, timedOut: false });

    // The listener is removed when the run settles: a later abort cannot kill a run that is over.
    caller.abort();
    expect(child.kill).not.toHaveBeenCalled();
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the timeout verdict when no abort fires', async () => {
    vi.useFakeTimers();
    const child = fakeProcess();
    const removal = fakeProcess();
    spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(removal);
    const caller = new AbortController();
    const run = new DockerSandboxRunner().run({
      image: 'alpine:3',
      command: ['sleep', '30'],
      timeoutMs: 10,
      signal: caller.signal,
    });

    await vi.advanceTimersByTimeAsync(10);
    removal.emit('close', 0);
    child.emit('close', null);

    // The unchanged path: a timeout resolves with `timedOut`, it does not reject.
    await expect(run).resolves.toMatchObject({ timedOut: true });
  });
});
