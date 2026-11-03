import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { loadStageHandlers } from './handlers.js';

const dirs: string[] = [];

/** A real module on disk: the loader uses dynamic import, so a fixture file is the honest test. */
function moduleFile(name: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-handlers-'));
  dirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, contents);
  return file;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const oneHandler = `export const handlers = { charge: { requiredAuthorization: { action: 'charge', resource: 'card:customer' }, run: async () => ({ detail: 'charged' }) } };\n`;

describe('worker stage handler registry', () => {
  it('refuses an empty registry: a worker that can execute nothing is misconfigured (F8)', async () => {
    await expect(loadStageHandlers(undefined)).rejects.toThrow(/WORKER_HANDLERS is required/);
    await expect(loadStageHandlers('   ,  ')).rejects.toThrow(/WORKER_HANDLERS is required/);
  });

  it('loads a handler from a module', async () => {
    const handlers = await loadStageHandlers(moduleFile('handlers.mjs', oneHandler));

    expect(Object.keys(handlers)).toEqual(['charge']);
    expect(typeof handlers.charge?.run).toBe('function');
    // The declaration travels with the handler: the executor enforces it, the loader only required it.
    expect(handlers.charge?.requiredAuthorization).toEqual({
      action: 'charge',
      resource: 'card:customer',
    });
  });

  it('resolves a relative specifier against the given working directory', async () => {
    const file = moduleFile('relative-handlers.mjs', oneHandler);

    const handlers = await loadStageHandlers('relative-handlers.mjs', dirname(file));

    expect(Object.keys(handlers)).toEqual(['charge']);
  });

  it('accepts a default export as well as a named handlers export', async () => {
    const handlers = await loadStageHandlers(
      moduleFile('default.mjs', `export default { ship: { readOnly: true, run: async () => ({ detail: 'shipped' }) } };\n`),
    );

    expect(Object.keys(handlers)).toEqual(['ship']);
  });

  /**
   * A module handler must say what it does: bind the operation it performs, or state that it performs
   * none. An unbound handler would run on whatever action and resource the caller's stage carried, which
   * is the gap this loader now closes — at boot, naming the handler, instead of one forged label at a time.
   */
  it('loads a read-only handler that declares it performs no effect', async () => {
    const file = moduleFile(
      'read-only.mjs',
      `export const handlers = { ping: { readOnly: true, run: async () => ({ detail: 'pong' }) } };\n`,
    );

    const handlers = await loadStageHandlers(file);

    expect(Object.keys(handlers)).toEqual(['ping']);
    expect(handlers.ping?.readOnly).toBe(true);
  });

  it('loads a handler whose binding is a resolver over the stage context', async () => {
    const file = moduleFile(
      'resolver.mjs',
      `export const handlers = { deploy: { requiredAuthorization: (context) => context.params.target === undefined ? undefined : { action: 'request_deploy', resource: String(context.params.target) }, run: async () => ({ detail: 'requested' }) } };\n`,
    );

    const handlers = await loadStageHandlers(file);

    expect(typeof handlers.deploy?.requiredAuthorization).toBe('function');
  });

  it('refuses an unbound handler that is not marked read-only, naming it and the reason', async () => {
    const file = moduleFile('unbound.mjs', `export const handlers = { charge: { run: async () => ({ detail: 'charged' }) } };\n`);

    const rejected = loadStageHandlers(file);
    await expect(rejected).rejects.toThrow(/'charge'/);
    await expect(rejected).rejects.toThrow(/neither an authorization binding nor readOnly: true/);
    await expect(rejected).rejects.toThrow(/unbound\.mjs/);
  });

  it('refuses a half-written binding: an empty declaration says nothing', async () => {
    const file = moduleFile(
      'empty-binding.mjs',
      `export const handlers = { charge: { requiredAuthorization: {}, run: async () => ({ detail: 'charged' }) } };\n`,
    );

    await expect(loadStageHandlers(file)).rejects.toThrow(/neither an authorization binding nor readOnly/);
  });

  it('merges several modules and refuses a stage defined twice', async () => {
    const first = moduleFile('a.mjs', oneHandler);
    const second = moduleFile('b.mjs', `export const handlers = { ship: { readOnly: true, run: async () => ({ detail: 'x' }) } };\n`);

    const merged = await loadStageHandlers(`${first},${second}`);
    expect(Object.keys(merged).sort()).toEqual(['charge', 'ship']);

    const duplicate = moduleFile('c.mjs', oneHandler);
    await expect(loadStageHandlers(`${first},${duplicate}`)).rejects.toThrow(/defined by more than one/);
  });

  it('refuses a module whose export is not a handler map', async () => {
    const file = moduleFile('bad.mjs', `export const handlers = 'not handlers';\n`);

    await expect(loadStageHandlers(file)).rejects.toThrow(/must export a 'handlers' object/);
  });

  it('refuses a handler that has no run function', async () => {
    const file = moduleFile('shapeless.mjs', `export const handlers = { charge: { detail: 'x' } };\n`);

    await expect(loadStageHandlers(file)).rejects.toThrow(/needs a run function/);
  });

  it('refuses a module that registers nothing', async () => {
    const file = moduleFile('empty.mjs', `export const handlers = {};\n`);

    await expect(loadStageHandlers(file)).rejects.toThrow(/registered no stage handlers/);
  });
});
