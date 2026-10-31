import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { join } from 'node:path';

const run = promisify(execFile);
const root = process.cwd();
const redisPort = 56419;
const apiPort = 18938;
const container = 'buildasaas-dispatch-outage-' + randomUUID().slice(0, 8);
const token = 'audit-local-fixture-token-not-a-real-secret';
const env = {
  ...process.env,
  DATABASE_URL: 'postgres://audit:audit-only@127.0.0.1:55432/audit_recovery_20261031_v2',
  REDIS_URL: `redis://127.0.0.1:${redisPort}`,
  API_TOKEN: token,
  API_HOST: '127.0.0.1',
  API_PORT: String(apiPort),
  WORKER_HANDLERS: join(root, 'scripts', 'smoke-handlers.mjs'),
  POLICY_ALLOWED_ACTIONS: 'read',
};
const children = [];
const logs = [];
let containerStarted = false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function portBusy(port) {
  return await new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.setTimeout(500);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}
function child(name, entry) {
  const process = spawn(globalThis.process.execPath, [entry], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(process);
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('data', (data) => { if (logs.length < 40) logs.push(name + ': ' + data.toString().slice(0, 600)); });
  }
  return process;
}
async function get(path, options = {}) {
  return await fetch(`http://127.0.0.1:${apiPort}${path}`, { ...options, signal: AbortSignal.timeout(2500) });
}
try {
  if (await portBusy(redisPort) || await portBusy(apiPort)) throw new Error('isolated test ports already occupied');
  const api = child('api', join(root, 'apps', 'api', 'dist', 'main.js'));
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    if (api.exitCode !== null) throw new Error('API exited while Redis was unavailable');
    try { ready = (await get('/api/health')).ok; } catch {}
    if (!ready) await sleep(250);
  }
  if (!ready) throw new Error('API did not become healthy with Redis unavailable');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const accepted = await get('/api/runs', { method: 'POST', headers, body: JSON.stringify({
    kind: 'build', stages: [{ key: 'smoke', action: 'read', resource: 'smoke:service', retrySafe: true }],
  }) });
  if (accepted.status !== 202) throw new Error('submission returned HTTP ' + accepted.status);
  const { runId } = await accepted.json();
  const pending = await get('/api/runs/' + encodeURIComponent(runId), { headers });
  if (!pending.ok || (await pending.json()).status !== 'pending') throw new Error('accepted run was not pending');
  console.log('API accepted and persisted pending run with Redis unavailable:', runId);
  await run('docker', ['run', '-d', '--rm', '--pull=never', '--name', container, '-p', `127.0.0.1:${redisPort}:6379`, 'redis:7'], { timeout: 25000 });
  containerStarted = true;
  for (let i = 0; i < 60 && !(await portBusy(redisPort)); i++) await sleep(250);
  if (!(await portBusy(redisPort))) throw new Error('isolated Redis did not start');
  const worker = child('worker', join(root, 'apps', 'worker', 'dist', 'main.js'));
  let status = 'pending';
  for (let i = 0; i < 120; i++) {
    if (worker.exitCode !== null) throw new Error('worker exited before dispatch');
    const response = await get('/api/runs/' + encodeURIComponent(runId), { headers });
    if (!response.ok) throw new Error('status request returned HTTP ' + response.status);
    status = (await response.json()).status;
    if (['succeeded', 'failed', 'unresolved'].includes(status)) break;
    await sleep(250);
  }
  if (status !== 'succeeded') throw new Error('run ended or timed out as ' + status);
  const eventResponse = await get('/api/runs/' + encodeURIComponent(runId) + '/events', { headers });
  const events = await eventResponse.json();
  if (!eventResponse.ok || !Array.isArray(events.events) || events.events.length === 0) throw new Error('run events unavailable');
  console.log('After Redis and worker started:', status, 'with', events.events.length, 'recorded events');
} catch (error) {
  console.error('Outage check failed:', error.message);
  for (const line of logs) console.error(line.trim());
  process.exitCode = 1;
} finally {
  for (const process of children) if (process.exitCode === null) process.kill();
  if (containerStarted) {
    try { await run('docker', ['stop', container], { timeout: 25000 }); console.log('Stopped only isolated Redis container:', container); }
    catch (error) { console.error('Could not stop isolated Redis container:', container, error.message); process.exitCode = 1; }
  }
}
