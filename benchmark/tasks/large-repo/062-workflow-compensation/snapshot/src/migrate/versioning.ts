import type { WorkflowDefinition } from '../definition/types.js';
import { WorkflowError } from '../errors.js';
import type { DefinitionRegistry } from '../registry/definitions.js';
import { isFinished } from '../runtime/instance.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

export interface MigrationCheck {
  readonly compatible: boolean;
  readonly reason: string | null;
}

/**
 * Whether an instance can move to another version of its workflow: every step it has started must exist in
 * the new version, at the same position and of the same kind. Steps after them may change freely.
 */
export function checkMigration(instance: WorkflowInstance, target: WorkflowDefinition): MigrationCheck {
  if (target.name !== instance.definition.name) {
    return { compatible: false, reason: `${target.name} is not ${instance.definition.name}` };
  }
  if (isFinished(instance.status)) {
    return { compatible: false, reason: `instance ${instance.id} has finished` };
  }
  const started = instance.steps.filter((step) => step.status !== 'pending' || step.attempts > 0);
  for (const [index, step] of started.entries()) {
    const candidate = target.steps[index];
    if (candidate === undefined || candidate.name !== step.name) {
      return { compatible: false, reason: `step ${step.name} is not step ${index + 1} of v${target.version}` };
    }
  }
  return { compatible: true, reason: null };
}

/** Moves an unfinished instance to another version, keeping every step it has already run. */
export function migrate(store: WorkflowStore, definitions: DefinitionRegistry, id: string, version: number): WorkflowInstance {
  const instance = store.load(id);
  const target = definitions.get(instance.definition.name, version);
  const check = checkMigration(instance, target);
  if (!check.compatible) {
    throw new WorkflowError('invalid_definition', `cannot migrate ${id}: ${check.reason ?? 'incompatible'}`);
  }
  const steps = target.steps.map(
    (step, index) =>
      instance.steps[index] ?? { name: step.name, status: 'pending' as const, attempts: 0, input: null, output: null, error: null, completedAt: null },
  );
  const migrated: WorkflowInstance = { ...instance, definition: { name: target.name, version: target.version }, steps };
  store.save(migrated);
  return store.load(id);
}
