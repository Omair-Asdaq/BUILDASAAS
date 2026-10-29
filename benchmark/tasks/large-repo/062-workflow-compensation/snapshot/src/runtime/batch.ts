import { messageOf } from '../errors.js';
import type { JsonValue } from '../json.js';
import { isFinished } from './instance.js';
import type { Engine } from './engine.js';

export interface BatchItem {
  /** Identifies the item within the batch; the instance's idempotency key is `<batch>:<key>`. */
  readonly key: string;
  readonly input: JsonValue;
}

export interface BatchResult {
  readonly started: readonly { key: string; instanceId: string }[];
  readonly refused: readonly { key: string; error: string }[];
}

/**
 * Starts one instance per item. Starting the same batch again starts nothing twice: every item's instance
 * carries the idempotency key `<batch>:<key>`. An item that is refused does not stop the others.
 */
export function startBatch(engine: Engine, workflow: string, batch: string, items: readonly BatchItem[]): BatchResult {
  const started: { key: string; instanceId: string }[] = [];
  const refused: { key: string; error: string }[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.key)) {
      refused.push({ key: item.key, error: `key ${item.key} appears twice in the batch` });
      continue;
    }
    seen.add(item.key);
    try {
      const instance = engine.start(workflow, item.input, { idempotencyKey: `${batch}:${item.key}` });
      started.push({ key: item.key, instanceId: instance.id });
    } catch (error) {
      refused.push({ key: item.key, error: messageOf(error) });
    }
  }
  return { started, refused };
}

export interface BatchProgress {
  readonly total: number;
  readonly finished: number;
  readonly byStatus: Readonly<Record<string, number>>;
}

/** How far a batch has got, from its instances' statuses. */
export function batchProgress(engine: Engine, result: BatchResult): BatchProgress {
  const byStatus: Record<string, number> = {};
  let finished = 0;
  for (const { instanceId } of result.started) {
    const status = engine.get(instanceId).status;
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    if (isFinished(status)) {
      finished += 1;
    }
  }
  return { total: result.started.length, finished, byStatus };
}
