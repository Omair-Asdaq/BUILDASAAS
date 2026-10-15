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

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
        // Force-remove the container; --rm only fires if the process exits cleanly. This spawn is
        // fire-and-forget: without an `error` listener (e.g. docker missing) it would emit an
        // unhandled 'error' event and crash the process that is already tearing down a runaway.
        spawn(binary, ['rm', '-f', name], { stdio: 'ignore' }).on('error', () => {});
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
        resolve({ exitCode: code ?? -1, stdout, stderr, timedOut, durationMs: Date.now() - started });
      });
    });
  }
}

export function toRunRecord(request: SandboxRunRequest, result: SandboxRunResult): SandboxRunRecord {
  return { ...result, image: request.image, command: request.command, egressAllowlist: request.egressAllowlist ?? [] };
}
