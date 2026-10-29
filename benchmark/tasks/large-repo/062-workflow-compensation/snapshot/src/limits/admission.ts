import { WorkflowError } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { StartOptions } from '../runtime/engine.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import type { WorkflowService } from '../service.js';
import type { RateLimiter } from './rate-limit.js';

export interface AdmissionPolicy {
  /** The most unfinished instances one workflow may have; a start beyond it is refused. */
  readonly maxActive?: number;
  /** Starts per workflow are also limited by this bucket, when given. */
  readonly limiter?: RateLimiter;
}

/**
 * Starts a workflow only if its limits allow: the number of its instances still running or waiting, and its
 * start rate. A refusal says which limit, and starts nothing.
 */
export function admitAndStart(
  service: WorkflowService,
  policy: AdmissionPolicy,
  name: string,
  input: JsonValue,
  options: StartOptions = {},
): WorkflowInstance {
  if (policy.maxActive !== undefined) {
    const active = service.store
      .list()
      .filter((instance) => instance.definition.name === name && (instance.status === 'running' || instance.status === 'waiting')).length;
    if (active >= policy.maxActive) {
      throw new WorkflowError('not_admitted', `${name} already has ${active} active instance(s), the most it may have`);
    }
  }
  if (policy.limiter !== undefined && !policy.limiter.take(name)) {
    throw new WorkflowError('not_admitted', `${name} is starting faster than its rate limit allows`);
  }
  return service.start(name, input, options);
}
