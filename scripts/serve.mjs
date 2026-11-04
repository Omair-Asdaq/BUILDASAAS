#!/usr/bin/env node
/**
 * serve — boots the producer (`apps/api`) and the consumer (`apps/worker`) together, so a request travels
 * API → queue → worker → run record in one running system. Until this existed, each process could boot on
 * its own but nothing ran them together (docs/ROADMAP.md, "a running service").
 *
 * The processes are the compiled entry points, run as children with this process's environment; their
 * output is prefixed `[api]` and `[worker]`. Either one exiting stops the other: a half-running system that
 * accepts requests nobody consumes is worse than a stopped one.
 *
 * Usage (services up and built first: `docker compose up -d && pnpm build`):
 *   pnpm serve           run both until Ctrl-C
 *   pnpm serve:smoke     boot both, run one request end to end (a stage that calls no model), shut down;
 *                        exits 0 only when the run succeeded and its events were recorded
 *
 * Needs `DATABASE_URL`, `REDIS_URL` and `API_TOKEN` (never printed), plus whatever the configured worker
 * paths need. `API_HOST`/`API_PORT` say where the API listens (127.0.0.1:8787 by default).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SMOKE_STAGE } from './smoke-handlers.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRIES = {
  api: join(ROOT, 'apps', 'api', 'dist', 'main.js'),
  worker: join(ROOT, 'apps', 'worker', 'dist', 'main.js'),
};
const SMOKE_HANDLERS = join(ROOT, 'scripts', 'smoke-handlers.mjs');
const HEALTH_TIMEOUT_MS = 60_000;
const RUN_TIMEOUT_MS = 120_000;
const POLL_MS = 500;
const TERMINAL = new Set(['succeeded', 'failed', 'unresolved']);

const smokeMode = process.argv.includes('--smoke');

/** Writes a child's output line by line, each line under its name. */
function relay(name, stream, out) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      out.write(`[${name}] ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (pending !== '') {
      out.write(`[${name}] ${pending}\n`);
    }
  });
}

/** The environment of the smoke run: the smoke stage's handler added, and its action allowed. */
export function smokeEnvironment(env) {
  const handlers = [env.WORKER_HANDLERS, SMOKE_HANDLERS].filter((entry) => (entry ?? '').trim() !== '');
  const allowed = new Set(
    (env.POLICY_ALLOWED_ACTIONS ?? '')
      .split(',')
      .map((action) => action.trim())
      .filter((action) => action !== ''),
  );
  allowed.add('read');
  return { ...env, WORKER_HANDLERS: handlers.join(','), POLICY_ALLOWED_ACTIONS: [...allowed].join(',') };
}

function missing(env) {
  return ['DATABASE_URL', 'REDIS_URL', 'API_TOKEN'].filter((name) => (env[name] ?? '').trim() === '');
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Wait for the specific children we spawned to finish bootstrap, not an unrelated HTTP server. */
export function waitForChildReadiness(children, timeoutMs = HEALTH_TIMEOUT_MS) {
  return new Promise((resolveReady, reject) => {
    const pending = new Set(children.keys());
    const listeners = [];
    const cleanup = () => {
      clearTimeout(timer);
      for (const [child, event, listener] of listeners) child.removeListener(event, listener);
    };
    const fail = (error) => { cleanup(); reject(error); };
    const timer = setTimeout(() => fail(new Error(`services did not finish booting within ${timeoutMs / 1000} s`)), timeoutMs);
    for (const [name, child] of children) {
      const message = (value) => {
        if (value?.type !== 'buildasaas.ready' || value.service !== name) return;
        pending.delete(name);
        if (pending.size === 0) { cleanup(); resolveReady(); }
      };
      const exited = () => fail(new Error(`${name} exited before all services were ready`));
      const error = () => fail(new Error(`${name} could not be started`));
      for (const [event, listener] of [['message', message], ['exit', exited], ['error', error]]) {
        child.on(event, listener);
        listeners.push([child, event, listener]);
      }
    }
    if (pending.size === 0) { cleanup(); resolveReady(); }
  });
}

async function waitForHealth(base) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok && (await response.json()).ok === true) {
        return;
      }
    } catch {
      // Not listening yet.
    }
    await sleep(POLL_MS);
  }
  throw new Error(`the API did not report healthy within ${HEALTH_TIMEOUT_MS / 1000} s`);
}

/** One request end to end: submitted to the API, consumed by the worker, read back with its events. */
async function smoke(base, token) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const created = await fetch(`${base}/api/runs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      kind: 'build',
      stages: [{ key: SMOKE_STAGE, action: 'read', resource: 'smoke:service', retrySafe: true }],
    }),
  });
  if (created.status !== 202) {
    throw new Error(`POST /api/runs answered ${created.status}: ${(await created.text()).slice(0, 300)}`);
  }
  const { runId } = await created.json();
  console.log(`serve: smoke run ${runId} accepted`);
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  let status = 'pending';
  while (Date.now() < deadline) {
    const run = await fetch(`${base}/api/runs/${encodeURIComponent(runId)}`, { headers });
    if (run.ok) {
      status = (await run.json()).status;
      if (TERMINAL.has(status)) {
        break;
      }
    }
    await sleep(POLL_MS);
  }
  const events = await fetch(`${base}/api/runs/${encodeURIComponent(runId)}/events`, { headers });
  const recorded = events.ok ? ((await events.json()).events ?? []).length : 0;
  console.log(`serve: smoke run ${runId} ${status}, ${recorded} event(s) recorded`);
  return status === 'succeeded' && recorded > 0;
}

async function main() {
  const env = smokeMode ? smokeEnvironment(process.env) : { ...process.env };
  const absent = missing(env);
  if (absent.length > 0) {
    console.error(`serve: ${absent.join(', ')} must be set (see docker-compose.yml for the local services)`);
    return 2;
  }
  for (const [name, entry] of Object.entries(ENTRIES)) {
    if (!existsSync(entry)) {
      console.error(`serve: ${name} is not built (${entry}); run pnpm build first`);
      return 2;
    }
  }

  const children = new Map();
  let stopping = false;
  let exitCode = 0;
  let settle = () => undefined;
  const stopped = new Promise((done) => {
    settle = done;
  });
  const stopAll = (code) => {
    if (stopping) {
      return;
    }
    stopping = true;
    exitCode = code;
    for (const child of children.values()) {
      child.kill('SIGTERM');
    }
    settle();
  };
  for (const [name, entry] of Object.entries(ENTRIES)) {
    const child = spawn(process.execPath, [entry], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    relay(name, child.stdout, process.stdout);
    relay(name, child.stderr, process.stderr);
    child.on('exit', (code, signal) => {
      children.delete(name);
      if (!stopping) {
        console.error(`serve: ${name} exited (${signal ?? code}); stopping the other`);
        stopAll(1);
      }
    });
    children.set(name, child);
  }
  process.on('SIGINT', () => stopAll(0));
  process.on('SIGTERM', () => stopAll(0));

  const base = `http://${(env.API_HOST ?? '').trim() || '127.0.0.1'}:${(env.API_PORT ?? '').trim() || '8787'}`;
  try {
    await Promise.race([waitForChildReadiness(children), stopped]);
    if (!stopping) await Promise.race([waitForHealth(base), stopped]);
    if (!stopping) {
      console.log(`serve: API healthy at ${base}; worker started`);
    }
    if (smokeMode && !stopping) {
      const passed = await smoke(base, env.API_TOKEN.trim());
      stopAll(passed ? 0 : 1);
    }
  } catch (error) {
    console.error(`serve: ${error instanceof Error ? error.message : String(error)}`);
    stopAll(1);
  }
  await stopped;
  // The children have been asked to stop; give them a moment to close their connections.
  const deadline = Date.now() + 10_000;
  while (children.size > 0 && Date.now() < deadline) {
    await sleep(100);
  }
  return exitCode;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
