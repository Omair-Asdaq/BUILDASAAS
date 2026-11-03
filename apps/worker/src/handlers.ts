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
 * **A module has to say what it does.** Every handler a module registers must declare the operation it
 * performs (`requiredAuthorization`, a fixed binding or a resolver over the stage context) **or** state
 * `readOnly: true` because it performs no effect at all. An unbound handler runs on whatever action and
 * resource the stage request carries — the caller's words — so the loader refuses one at boot, naming
 * the handler and the reason, rather than letting it be discovered one forged label at a time (FA-013).
 * This is a **fail-closed compatibility break**: a module written before this rule and left unannotated
 * no longer loads. The fix is one line per handler — declare the binding, or declare it read-only.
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
      const handler = value as StageHandler;
      // The declaration is checked here, at boot, because this loader is the only place that knows the
      // handler arrived from a module rather than from the worker's own reviewed registrations.
      if (!declaresBinding(handler) && handler.readOnly !== true) {
        throw new Error(
          `handler '${key}' from '${module}' declares neither an authorization binding nor readOnly: true: ` +
            'a module handler must name the action and resource it performs ' +
            "(requiredAuthorization: { action, resource } or a resolver over the stage context), or be " +
            'marked readOnly: true if it performs no effect — an unbound handler runs on whatever ' +
            "action/resource the caller's stage label carries",
        );
      }
      handlers[key] = handler;
    }
  }

  if (Object.keys(handlers).length === 0) {
    throw new Error('WORKER_HANDLERS named module(s) that registered no stage handlers');
  }

  return handlers;
}

/**
 * Whether a module handler declares the operation it performs.
 *
 * A resolver counts: the registration states how to derive the operation from the stage context, and the
 * executor enforces the derived value. An object counts only when it actually names both halves — an
 * empty or half-written declaration says nothing, so it is treated as none and refused.
 */
function declaresBinding(handler: StageHandler): boolean {
  const binding = handler.requiredAuthorization;
  if (typeof binding === 'function') {
    return true;
  }
  return (
    typeof binding === 'object' &&
    binding !== null &&
    typeof binding.action === 'string' &&
    binding.action !== '' &&
    typeof binding.resource === 'string' &&
    binding.resource !== ''
  );
}
