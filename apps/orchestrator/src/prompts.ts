/**
 * The role prompts moved into `@buildasaas/agent-runtime` so the worker can build the same
 * model-backed role executors without depending on this app. Re-exported here for existing callers.
 */
export { ROLE_PROMPTS } from '@buildasaas/agent-runtime';
export type { RolePrompt } from '@buildasaas/agent-runtime';
