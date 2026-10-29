import { messageOf } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { WorkflowDefinition } from '../definition/types.js';
import type { Engine } from './engine.js';

/**
 * Delivers a signal to every instance of `workflow` waiting for it. One that refuses it does not stop the
 * others; what each said is returned.
 */
export function broadcast(
  engine: Engine,
  definitions: (name: string, version: number) => WorkflowDefinition,
  ids: readonly string[],
  signal: string,
  payload: JsonValue = null,
): { delivered: string[]; refused: { id: string; error: string }[] } {
  const delivered: string[] = [];
  const refused: { id: string; error: string }[] = [];
  for (const id of ids) {
    const instance = engine.get(id);
    if (instance.status !== 'waiting') {
      continue;
    }
    const step = definitions(instance.definition.name, instance.definition.version).steps[instance.cursor];
    if (step?.kind !== 'wait' || step.signal !== signal) {
      continue;
    }
    try {
      engine.signal(id, signal, payload);
      delivered.push(id);
    } catch (error) {
      refused.push({ id, error: messageOf(error) });
    }
  }
  return { delivered, refused };
}
