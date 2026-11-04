import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { test } from 'node:test';
import { waitForChildReadiness } from './serve.mjs';

test('requires readiness from both actual child processes', async () => {
  const api = new EventEmitter();
  const worker = new EventEmitter();
  let ready = false;
  const waiting = waitForChildReadiness(new Map([['api', api], ['worker', worker]]), 1000)
    .then(() => { ready = true; });
  api.emit('message', { type: 'buildasaas.ready', service: 'api' });
  worker.emit('message', { type: 'buildasaas.ready', service: 'api' });
  await Promise.resolve();
  assert.equal(ready, false);
  worker.emit('message', { type: 'buildasaas.ready', service: 'worker' });
  await waiting;
  assert.equal(ready, true);
});

test('times out if a child never reports readiness', async () => {
  const waiting = waitForChildReadiness(new Map([['worker', new EventEmitter()]]), 10);
  await assert.rejects(waiting, /did not finish booting/i);
});

test('refuses a child exit before its readiness message', async () => {
  const api = new EventEmitter();
  const waiting = waitForChildReadiness(new Map([['api', api]]), 1000);
  api.emit('exit', 1, null);
  await assert.rejects(waiting, /api.*exited/i);
});

test('receives readiness over real child-process IPC', { timeout: 5000 }, async (t) => {
  const children = new Map();
  for (const name of ['api', 'worker']) {
    const child = spawn(process.execPath, ['-e',
      `process.send({type:'buildasaas.ready',service:'${name}'}); setInterval(() => {}, 1000);`,
    ], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    children.set(name, child);
    t.after(() => { if (child.exitCode === null) child.kill(); });
  }
  await waitForChildReadiness(children, 3000);
});

test('does not send a smoke token to an unrelated server occupying the API port', { timeout: 15000 }, async (t) => {
  assert.ok(existsSync('apps/api/dist/main.js') && existsSync('apps/worker/dist/main.js'), 'build API and worker before this test');
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ path: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const child = spawn(process.execPath, ['scripts/serve.mjs', '--smoke'], {
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      DATABASE_URL: 'postgres://fixture@127.0.0.1:1/fixture',
      REDIS_URL: 'redis://127.0.0.1:1', API_TOKEN: 'fixture-token-at-least-24-characters',
      API_HOST: '127.0.0.1', API_PORT: String(address.port),
    },
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
  assert.equal(requests.length, 0, `unexpected HTTP request; authorization present: ${String(requests.some((item) => item.authorization !== undefined))}`);
});
