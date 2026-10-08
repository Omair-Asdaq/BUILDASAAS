import type { PolicyDecision } from '@buildasaas/shared-types';

import { PolicyEngine } from './engine.js';
import type { AuthorizeRequest } from './types.js';

export * from './types.js';
export * from './sink.js';
export * from './engine.js';
export * from './config.js';

/** Deny-everything authority: the safe default when no policy has been configured. */
export function authorize(request: AuthorizeRequest): PolicyDecision {
  return new PolicyEngine().authorize(request);
}
