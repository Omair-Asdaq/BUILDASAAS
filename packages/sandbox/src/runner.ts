import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { buildDockerRunArgs } from './docker-args.js';
import type { DockerRunnerConfig } from './docker-args.js';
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
    const args = buildDockerRunArgs(request, { ...this.config, name });
    const timeoutMs = request.timeoutMs ?? 60_000;
    // A `setTimeout` on a non-finite or non-positive delay is a bug: NaN fires immediately, Infinity
    // never fires. Reject it before building the promise so it surfaces as a rejection, not a hang.
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`sandbox timeoutMs must be a positive finite number (got ${String(request.timeoutMs)})`);
    }
    const started = Date.now();

    return await new Promise<SandboxRunResult>((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let cleanup: Promise<void> | undefined;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
        // Wait for Docker to remove the container: killing the CLI does not stop the workload, and
        // returning while `docker rm -f` is still running falsely reports that the timeout is over.
        cleanup = new Promise<void>((done, fail) => {
          const removal = spawn(binary, ['rm', '-f', name], { stdio: ['ignore', 'ignore', 'pipe'] });
          let errorText = '';
          const cleanupTimer = setTimeout(() => {
            removal.kill('SIGKILL');
            fail(new Error('sandbox timed out and Docker cleanup did not finish'));
          }, 15_000);
          removal.stderr?.on('data', (chunk: Buffer) => { errorText = appendCapped(errorText, chunk.toString('utf8')); });
          removal.on('error', () => {
            clearTimeout(cleanupTimer);
            fail(new Error('sandbox timed out and Docker cleanup could not be started'));
          });
          removal.on('close', (code) => {
            clearTimeout(cleanupTimer);
            if (code === 0 || /no such (container|object)/i.test(errorText)) done();
            else fail(new Error('sandbox timed out and Docker cleanup failed'));
          });
        });
        // Attach a rejection handler immediately, including when the Docker CLI has not yet closed.
        cleanup.catch(() => {});
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = appendCapped(stdout, chunk.toString('utf8'));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = appendCapped(stderr, chunk.toString('utf8'));
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const finish = (): void => resolve({ exitCode: code ?? -1, stdout, stderr, timedOut, durationMs: Date.now() - started });
        if (cleanup === undefined) finish();
        else cleanup.then(finish, reject);
      });
    });
  }
}

export function toRunRecord(request: SandboxRunRequest, result: SandboxRunResult): SandboxRunRecord {
  return { ...result, image: request.image, command: request.command, egressAllowlist: request.egressAllowlist ?? [] };
}
