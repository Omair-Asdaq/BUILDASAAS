/**
 * The role worker moved into `@buildasaas/agent-runtime` so the worker can use it in production.
 * Re-exported here so the orchestrator app and its tests keep the same import surface.
 */
export { buildRoleWorker } from '@buildasaas/agent-runtime';
export type {
  RoleWorker,
  RoleWorkerOptions,
  RoleWorkerResult,
} from '@buildasaas/agent-runtime';
