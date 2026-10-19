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

const oneHandler = `export const handlers = { charge: { run: async () => ({ detail: 'charged' }) } };\n`;

describe('worker stage handler registry', () => {
  it('contributes nothing when unset: the subsystems register their own stages', async () => {
    await expect(loadStageHandlers(undefined)).resolves.toEqual({});
    await expect(loadStageHandlers('   ,  ')).resolves.toEqual({});
  });

  it('loads a handler from a module', async () => {
    const handlers = await loadStageHandlers(moduleFile('handlers.mjs', oneHandler));

    expect(Object.keys(handlers)).toEqual(['charge']);
    expect(typeof handlers.charge?.run).toBe('function');
  });

  it('resolves a relative specifier against the given working directory', async () => {
    const file = moduleFile('relative-handlers.mjs', oneHandler);

    const handlers = await loadStageHandlers('relative-handlers.mjs', dirname(file));

    expect(Object.keys(handlers)).toEqual(['charge']);
  });

  it('accepts a default export as well as a named handlers export', async () => {
    const handlers = await loadStageHandlers(
      moduleFile(
        'default.mjs',
        `export default { ship: { run: async () => ({ detail: 'shipped' }) } };\n`,
      ),
    );

    expect(Object.keys(handlers)).toEqual(['ship']);
  });

  it('merges several modules and refuses a stage defined twice', async () => {
    const first = moduleFile('a.mjs', oneHandler);
    const second = moduleFile(
      'b.mjs',
      `export const handlers = { ship: { run: async () => ({ detail: 'x' }) } };\n`,
    );

    const merged = await loadStageHandlers(`${first},${second}`);
    expect(Object.keys(merged).sort()).toEqual(['charge', 'ship']);

    const duplicate = moduleFile('c.mjs', oneHandler);
    await expect(loadStageHandlers(`${first},${duplicate}`)).rejects.toThrow(
      /defined by more than one/,
    );
  });

  it('refuses a module whose export is not a handler map', async () => {
    const file = moduleFile('bad.mjs', `export const handlers = 'not handlers';\n`);

    await expect(loadStageHandlers(file)).rejects.toThrow(/must export a 'handlers' object/);
  });

  it('refuses a handler that has no run function', async () => {
    const file = moduleFile(
      'shapeless.mjs',
      `export const handlers = { charge: { detail: 'x' } };\n`,
    );

    await expect(loadStageHandlers(file)).rejects.toThrow(/needs a run function/);
  });

  it('refuses a module that registers nothing', async () => {
    const file = moduleFile('empty.mjs', `export const handlers = {};\n`);

    await expect(loadStageHandlers(file)).rejects.toThrow(/registered no stage handlers/);
  });
});
