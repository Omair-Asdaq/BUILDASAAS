/**
 * The stage handler of `pnpm serve:smoke`: one stage that answers and does nothing else, so the smoke run
 * proves the running path (API → queue → worker → run record and event log) and spends nothing on a model.
 * Loaded by the worker through `WORKER_HANDLERS`, beside whatever handlers the operator configured.
 *
 * `readOnly: true` is the declaration `loadStageHandlers` requires of a module handler that binds no
 * operation: this one performs no effect, so there is no action/resource to bind.
 */
export const SMOKE_STAGE = 'smoke';

export const handlers = {
  [SMOKE_STAGE]: {
    readOnly: true,
    run: () => Promise.resolve({ detail: 'served by the running worker' }),
  },
};
