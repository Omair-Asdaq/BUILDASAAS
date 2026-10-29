/**
 * The stage handler of `pnpm serve:smoke`: one stage that answers and does nothing else, so the smoke run
 * proves the running path (API → queue → worker → run record and event log) and spends nothing on a model.
 * Loaded by the worker through `WORKER_HANDLERS`, beside whatever handlers the operator configured.
 */
export const SMOKE_STAGE = 'smoke';

export const handlers = {
  [SMOKE_STAGE]: {
    run: () => Promise.resolve({ detail: 'served by the running worker' }),
  },
};
