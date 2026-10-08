import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { StageHandler } from '@buildasaas/runtime';

/**
 * Builds the worker's stage-handler registry from `WORKER_HANDLERS` — a comma-separated list of
 * module specifiers, resolved against the process working directory.
 *
 * The worker previously assembled with `handlers: {}`, so every stage failed with "no handler for
 * stage '…'" and the deployed process could not do the work it claims (audit F8). A worker that can
 * execute nothing is misconfigured, so an empty registry is refused at boot rather than discovered
 * one failed stage at a time (M40).
 *
 * Trust note: this executes a module named by the environment. That is the same trust level as the
 * rest of the process configuration, but it is a real capability and is documented as one.
 */
export async function loadStageHandlers(
  spec: string | undefined,
  cwd: string = process.cwd(),
): Promise<Record<string, StageHandler>> {
  const modules = (spec ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

  if (modules.length === 0) {
    throw new Error(
      'WORKER_HANDLERS is required: a worker with no stage handlers can execute nothing ' +
        '(comma-separated module paths, e.g. WORKER_HANDLERS=./dist/handlers.js)',
    );
  }

  const handlers: Record<string, StageHandler> = {};
  for (const module of modules) {
    const path = isAbsolute(module) ? module : resolve(cwd, module);
    const imported = (await import(pathToFileURL(path).href)) as {
      handlers?: unknown;
      default?: unknown;
    };
    const exported = imported.handlers ?? imported.default;

    if (typeof exported !== 'object' || exported === null) {
      throw new Error(
        `module '${module}' must export a 'handlers' object (or a default object) of stage handlers`,
      );
    }

    for (const [key, value] of Object.entries(exported)) {
      if (handlers[key] !== undefined) {
        throw new Error(`stage '${key}' is defined by more than one handler module`);
      }
      if (typeof value !== 'object' || value === null || typeof (value as StageHandler).run !== 'function') {
        throw new Error(`handler '${key}' from '${module}' is not a stage handler (it needs a run function)`);
      }
      handlers[key] = value as StageHandler;
    }
  }

  if (Object.keys(handlers).length === 0) {
    throw new Error('WORKER_HANDLERS named module(s) that registered no stage handlers');
  }

  return handlers;
}
