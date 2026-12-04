#!/usr/bin/env node
/**
 * Start the whole app in one command: Docker Postgres + Redis, the API, the worker and the console.
 *
 * The API serves the built console itself (`apps/control-ui/dist`) on the same origin and port, so one
 * URL opens the app and no CORS applies. This script boots the services, waits until they answer,
 * starts the two Node processes with the same environment, prefixes their output and stops them on
 * Ctrl+C. Container data is kept unless `--down` is passed.
 *
 * Usage:
 *   pnpm start                 start the stack (builds the console if it is missing)
 *   pnpm stack --dry-run       print the plan and the environment; start nothing
 *   pnpm stack --build         force `pnpm build` before starting
 *   pnpm stack --no-build      refuse to build; fail if a dist entry point is missing
 *   pnpm stack --down          `docker compose down` when the stack stops
 *   pnpm stack --no-ui         API + worker only; serve no console
 *   pnpm stack --ui-only       the console build and nothing else (no containers, no processes)
 *
 * If `.env` exists it is read first; a value already in the environment wins. With no subsystem
 * configured the worker uses `PHASE_PATH=1` (the deterministic phase pipeline, no model key required),
 * so the stack boots without a provider. Set `AGENT_PATH_ROOT`, `AGENT_MESH=1`, `RESEARCH_PATH=1`,
 * `IMAGE_BUILD_ROOT` or `DEPLOYMENT_PROVIDER` to register a different path. `API_TOKEN` is generated
 * and printed when absent; the token is local, never committed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const argv = new Set(process.argv.slice(2));
const help = argv.has('--help') || argv.has('-h');
const dryRun = argv.has('--dry-run');
const noBuild = argv.has('--no-build');
const forceBuild = argv.has('--build');
const down = argv.has('--down');
const noUi = argv.has('--no-ui');
const uiOnly = argv.has('--ui-only');

if (help) {
  console.log(`usage: pnpm stack [--dry-run] [--build|--no-build] [--down] [--no-ui|--ui-only]`);
  console.log('');
  console.log('  --dry-run    print the plan and the resolved environment; start nothing');
  console.log('  --build      run `pnpm build` before starting');
  console.log('  --no-build   never build; fail if apps/api/dist/main.js or apps/worker/dist/main.js is missing');
  console.log('  --down       run `docker compose down` when the stack stops');
  console.log('  --no-ui      serve no console; the API answers on /api only');
  console.log('  --ui-only    build the console and exit; no containers, no processes');
  process.exit(0);
}

const env = { ...process.env };
const envPath = join(root, '.env');
if (existsSync(envPath)) {
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/u, '');
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}

const setDefault = (key, value) => {
  if ((env[key] ?? '').trim() === '') env[key] = value;
};
// The API decides what it serves; `--no-ui` is expressed in the environment it reads, so the plan and
// the running API cannot disagree about whether a console exists.
if (noUi) env.CONTROL_UI = '0';
setDefault('DATABASE_URL', 'postgres://buildasaas:buildasaas@localhost:5432/buildasaas');
setDefault('REDIS_URL', 'redis://localhost:6379');
setDefault('API_HOST', '127.0.0.1');
setDefault('API_PORT', '8787');
setDefault('API_OPERATOR', 'operator');
const generatedToken = (env.API_TOKEN ?? '').trim() === '';
if (generatedToken) env.API_TOKEN = randomBytes(24).toString('base64url');

// A worker with no registered subsystem refuses to boot. The phase pipeline is deterministic, needs no
// model key, and is the least surprising default for a smoke stack; an explicit subsystem wins.
const configured =
  (env.AGENT_PATH_ROOT ?? '').trim() !== '' ||
  env.AGENT_MESH === '1' ||
  env.RESEARCH_PATH === '1' ||
  env.PHASE_PATH === '1' ||
  (env.IMAGE_BUILD_ROOT ?? '').trim() !== '' ||
  (env.DEPLOYMENT_PROVIDER ?? '').trim() !== '' ||
  (env.WORKER_HANDLERS ?? '').trim() !== '';
if (!configured) env.PHASE_PATH = '1';
if (env.PHASE_PATH === '1') setDefault('PHASE_ARTIFACT_ROOT', join(root, '.buildasaas', 'phases'));

const apiEntry = join(root, 'apps', 'api', 'dist', 'main.js');
const workerEntry = join(root, 'apps', 'worker', 'dist', 'main.js');
const uiEntry = join(root, 'apps', 'control-ui', 'dist', 'index.html');
const stateDir = join(root, '.buildasaas');
const apiUrl = `http://${env.API_HOST}:${env.API_PORT}`;

/**
 * The console directory the API will serve, or null when there is no build. The API applies the same
 * rule (a configured root with no `index.html` in it is not a console), so this is the plan's view of
 * what will actually be served rather than what was asked for.
 */
function resolveUiDist() {
  if (noUi || (env.CONTROL_UI ?? '').trim() === '0') return null;
  const configured = (env.CONTROL_UI_DIST ?? '').trim();
  const directory = configured === '' ? join(root, 'apps', 'control-ui', 'dist') : resolve(configured);
  return existsSync(join(directory, 'index.html')) ? directory : null;
}

function buildConsole() {
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const built = spawnSync(pnpm, ['--filter', '@buildasaas/control-ui', 'build'], {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  return built.status === 0;
}

// `--ui-only` is a build step, not a service: the console is a static bundle the API serves.
if (uiOnly) {
  mkdirSync(stateDir, { recursive: true });
  console.log('building the console...');
  if (!buildConsole()) {
    console.error('the console build failed');
    process.exit(1);
  }
  console.log(`console built: ${uiEntry}`);
  process.exit(0);
}

const workerPath =
  env.AGENT_PATH_ROOT !== undefined && env.AGENT_PATH_ROOT !== ''
    ? 'agent path'
    : env.AGENT_MESH === '1'
      ? 'agentic mesh'
      : env.RESEARCH_PATH === '1'
        ? 'research path'
        : env.PHASE_PATH === '1'
          ? 'phase pipeline'
          : env.IMAGE_BUILD_ROOT !== undefined && env.IMAGE_BUILD_ROOT !== ''
            ? 'image build'
            : env.DEPLOYMENT_PROVIDER !== undefined && env.DEPLOYMENT_PROVIDER !== ''
              ? 'deployment'
              : 'handler module';

function plan() {
  const ui = noUi ? null : resolveUiDist();
  console.log('stack plan');
  console.log(`  database        ${env.DATABASE_URL}`);
  console.log(`  redis           ${env.REDIS_URL}`);
  console.log(`  api             ${apiUrl}`);
  console.log(
    `  console         ${
      noUi
        ? 'not served (--no-ui)'
        : ui === null
          ? `not built — will build ${join(root, 'apps', 'control-ui', 'dist')}`
          : `${apiUrl}/ (served by the api from ${ui})`
    }`,
  );
  console.log(`  worker          ${workerPath}`);
  if (env.PHASE_PATH === '1') console.log(`  phase artifacts ${env.PHASE_ARTIFACT_ROOT}`);
  console.log(`  api token       ${generatedToken ? '<generated, printed on start>' : '<configured>'}`);
  console.log('  docker          docker compose up -d postgres redis');
  console.log(`  build           ${forceBuild ? 'pnpm build (forced)' : noBuild ? 'never' : 'pnpm build if a dist is missing'}`);
  console.log('  processes       node apps/api/dist/main.js');
  console.log('                  node apps/worker/dist/main.js');
  console.log(`  on stop         ${down ? 'docker compose down' : 'leave postgres/redis running'}`);
}

function runDocker(args, inherit = false) {
  return spawnSync('docker', ['compose', ...args], {
    cwd: root,
    env,
    stdio: inherit ? 'inherit' : 'pipe',
    encoding: 'utf8',
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServices() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const postgres = runDocker(['exec', '-T', 'postgres', 'pg_isready', '-U', 'buildasaas']);
    const redis = runDocker(['exec', '-T', 'redis', 'redis-cli', 'ping']);
    if (postgres.status === 0 && (redis.stdout ?? '').includes('PONG')) return;
    await sleep(500);
  }
  throw new Error('postgres/redis did not become ready within 30s (docker compose logs postgres redis)');
}

/** The child processes and log handles; used by the one shutdown path. */
const children = [];
let stopping = false;

function pipe(name, entry) {
  const logPath = join(stateDir, `stack-${name}.log`);
  const child = spawn(process.execPath, [entry], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    process.stdout.write(`[${name}] ${String(chunk)}`);
    appendFileSync(logPath, String(chunk));
  });
  child.stderr.on('data', (chunk) => {
    process.stderr.write(`[${name}] ${String(chunk)}`);
    appendFileSync(logPath, String(chunk));
  });
  child.on('error', (error) => {
    console.error(`[${name}] ${error.message}`);
    void shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`[${name}] exited (code ${String(code)}, signal ${String(signal)}); stopping the stack`);
    void shutdown(code ?? 1);
  });
  children.push({ name, child });
  return child;
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  if (down) {
    runDocker(['down'], true);
  }
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

if (dryRun) {
  plan();
  process.exit(0);
}

mkdirSync(stateDir, { recursive: true });
if (env.PHASE_PATH === '1') mkdirSync(env.PHASE_ARTIFACT_ROOT, { recursive: true });
plan();
console.log('starting postgres/redis...');
const up = runDocker(['up', '-d', 'postgres', 'redis'], true);
if (up.status !== 0) {
  console.error('docker compose up failed');
  process.exit(up.status ?? 1);
}
await waitForServices();
console.log('postgres/redis ready');

const missingDist = !existsSync(apiEntry) || !existsSync(workerEntry);
if (noBuild && missingDist) {
  console.error('apps/api/dist/main.js and apps/worker/dist/main.js are required; run `pnpm build` first');
  process.exit(1);
}
if (!noBuild && (forceBuild || missingDist)) {
  console.log('building...');
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const built = spawnSync(pnpm, ['build'], {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (built.status !== 0) {
    console.error('pnpm build failed; not starting the stack');
    process.exit(built.status ?? 1);
  }
}
if (!existsSync(apiEntry) || !existsSync(workerEntry)) {
  console.error('a dist entry point is missing after the build; not starting the stack');
  process.exit(1);
}

// The console is served by the API, so it is built here rather than started as a third process. A
// missing build is built unless `--no-build` was asked for; `--no-ui` skips it entirely.
if (!noUi) {
  const built = resolveUiDist();
  if (built === null && noBuild) {
    console.error(
      `apps/control-ui/dist/index.html is missing and --no-build was passed; run \`pnpm --filter @buildasaas/control-ui build\` or drop --no-build`,
    );
    process.exit(1);
  }
  if (built === null) {
    console.log('building the console...');
    if (!buildConsole()) {
      console.error('the console build failed; not starting the stack');
      process.exit(1);
    }
  }
  const uiDir = resolveUiDist();
  if (uiDir === null) {
    console.error('the console is still not built after the build; not starting the stack');
    process.exit(1);
  }
  env.CONTROL_UI_DIST = uiDir;
}

pipe('api', apiEntry);
pipe('worker', workerEntry);
console.log('stack ready');
const ui = resolveUiDist();
console.log(`  app    ${apiUrl}${ui === null ? ' (api only — no console)' : '/'}`);
console.log(`  api    ${apiUrl}/api/health`);
console.log(`  token  ${env.API_TOKEN}${generatedToken ? ' (generated)' : ''}`);
console.log(`  worker ${workerPath}`);
console.log('Ctrl+C stops the API and worker.');
