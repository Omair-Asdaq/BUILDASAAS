import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { buildDockerRunArgs } from './docker-args.js';
import type { DockerRunnerConfig } from './docker-args.js';
import { assertNoHardLinks } from './paths.js';
import { sandboxAbortError } from './types.js';
import type { SandboxRunRecord, SandboxRunRequest, SandboxRunResult, SandboxRunner } from './types.js';

/**
 * The most output retained per stream. An untrusted workload can write without bound (`yes`), and an
 * uncapped accumulator would grow the host process's memory until the runner is OOM-killed — the
 * sandbox would take the orchestrator down with it.
 */
const MAX_OUTPUT_BYTES = 1024 * 1024;

/** Append `chunk` to `current`, retaining at most {@link MAX_OUTPUT_BYTES} (a character proxy for bytes). */
function appendCapped(current: string, chunk: string): string {
  if (current.length >= MAX_OUTPUT_BYTES) {
    return current;
  }
  const next = current + chunk;
  return next.length <= MAX_OUTPUT_BYTES ? next : next.slice(0, MAX_OUTPUT_BYTES);
}

/** Validate the complete request before any caller performs preparation with side effects. */
export function prepareDockerRun(
  request: SandboxRunRequest,
  config: DockerRunnerConfig = {},
): { args: string[]; timeoutMs: number } {
  const args = buildDockerRunArgs(request, config);
  const timeoutMs = request.timeoutMs ?? 60_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`sandbox timeoutMs must be a positive finite number (got ${String(request.timeoutMs)})`);
  }
  if (request.signal?.aborted === true) throw sandboxAbortError(request.signal);
  return { args, timeoutMs };
}

/** Runs untrusted code in an ephemeral, hardened container (ADR 0005). */
export class DockerSandboxRunner implements SandboxRunner {
  constructor(private readonly config: DockerRunnerConfig = {}) {}

  /**
   * `async` is load-bearing, not decoration. `buildDockerRunArgs` validates the request synchronously
   * — the workspace guard that refuses a path outside the root lives there — and a synchronous throw
   * from a method that declares `Promise<SandboxRunResult>` escapes the promise contract: a caller
   * writing `.catch(...)` gets an uncaught exception instead of a rejection. It also failed the
   * sandbox job's own test, which asserts a rejection, so the CI job could not pass.
   */
  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    const binary = this.config.dockerBinary ?? 'docker';
    const name = this.config.name ?? `buildasaas-sandbox-${randomUUID()}`;
    const { args, timeoutMs } = prepareDockerRun(request, { ...this.config, name });
    const signal = request.signal;
    if (request.workspace !== undefined) {
      assertNoHardLinks(request.workspace);
      if (signal?.aborted === true) throw sandboxAbortError(signal);
    }
    const started = Date.now();

    return await new Promise<SandboxRunResult>((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let aborted = false;
      let cleanup: Promise<void> | undefined;
      let clientStopTimer: ReturnType<typeof setTimeout> | undefined;
      let killError: Error | undefined;

      /**
       * Ends the command and removes its container. One path for both causes: killing the `docker run`
       * client does not stop the workload, so Docker is asked to remove the container by name and the
       * caller's promise settles only once that has replied. The two causes differ only in the verdict:
       * a timeout resolves with `timedOut`, a caller's abort rejects with an `AbortError`.
       */
      const stop = (cause: 'timeout' | 'abort'): void => {
        if (cleanup !== undefined) {
          return;
        }
        if (cause === 'timeout') {
          timedOut = true;
        } else {
          aborted = true;
        }
        const wording = cause === 'timeout' ? 'sandbox timed out' : 'sandbox was aborted';
        try {
          child.kill('SIGKILL');
        } catch (error) {
          // A failed client kill must not prevent the separate container-removal attempt.
          killError = error instanceof Error ? error : new Error('Docker client could not be stopped');
        }
        // Wait for Docker to remove the container: killing the CLI does not stop the workload, and
        // returning while `docker rm -f` is still running falsely reports that the stop is over.
        cleanup = new Promise<void>((done, fail) => {
          const removal = spawn(binary, ['rm', '-f', name], { stdio: ['ignore', 'ignore', 'pipe'] });
          let errorText = '';
          const cleanupTimer = setTimeout(() => {
            try { removal.kill('SIGKILL'); } catch { /* cleanup remains unconfirmed */ }
            fail(new Error(`${wording} and Docker cleanup did not finish`));
          }, 15_000);
          removal.stderr?.on('data', (chunk: Buffer) => { errorText = appendCapped(errorText, chunk.toString('utf8')); });
          removal.on('error', () => {
            clearTimeout(cleanupTimer);
            fail(new Error(`${wording} and Docker cleanup could not be started`));
          });
          removal.on('close', (code) => {
            clearTimeout(cleanupTimer);
            if (code === 0 || /no such (container|object)/i.test(errorText)) done();
            else fail(new Error(`${wording} and Docker cleanup failed`));
          });
        });
        // A Docker client that never emits close/error must not hide a cleanup failure forever.
        // The container's state remains unknown when this rejection reaches the caller.
        cleanup.catch((error: unknown) => {
          release();
          reject(error instanceof Error ? error : new Error('Docker cleanup failed'));
        });
        clientStopTimer = setTimeout(() => {
          release();
          reject(new Error(`${wording} and Docker client did not exit; container state is unknown`));
        }, 15_000);
      };

      const timer = setTimeout(() => stop('timeout'), timeoutMs);
      const onAbort = (): void => stop('abort');
      signal?.addEventListener('abort', onAbort, { once: true });
      /** Removes both ways into `stop`: a settled run leaves no timer and no listener behind. */
      const release = (): void => {
        clearTimeout(timer);
        if (clientStopTimer !== undefined) clearTimeout(clientStopTimer);
        signal?.removeEventListener('abort', onAbort);
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = appendCapped(stdout, chunk.toString('utf8'));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = appendCapped(stderr, chunk.toString('utf8'));
      });
      child.on('error', (error) => {
        release();
        // A kill error may arrive after timeout/abort has already started container removal. Do not
        // report the client error before that cleanup settles or hide a failure to remove the container.
        if (cleanup === undefined) reject(error);
        else cleanup.then(() => reject(error), reject);
      });
      child.on('close', (code) => {
        release();
        const finish = (): void => {
          if (killError !== undefined) {
            reject(killError);
            return;
          }
          if (aborted) {
            // Nothing is reported about an interrupted command: its exit code says nothing about what it
            // did before it was stopped, and the caller is the reason it stopped.
            reject(sandboxAbortError(signal));
            return;
          }
          resolve({ exitCode: code ?? -1, stdout, stderr, timedOut, durationMs: Date.now() - started });
        };
        if (cleanup === undefined) finish();
        else cleanup.then(finish, reject);
      });
    });
  }
}

export function toRunRecord(request: SandboxRunRequest, result: SandboxRunResult): SandboxRunRecord {
  return { ...result, image: request.image, command: request.command, egressAllowlist: request.egressAllowlist ?? [] };
}
