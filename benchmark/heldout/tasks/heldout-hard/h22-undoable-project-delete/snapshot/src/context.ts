import { AuditLog } from './audit.js';
import { BlobStore } from './blobs.js';
import { systemClock } from './clock.js';
import type { Clock } from './clock.js';
import { Ids } from './ids.js';
import { Store } from './store.js';

/** Everything a service works on. One per tracker; each test makes its own. */
export interface Context {
  store: Store;
  audit: AuditLog;
  blobs: BlobStore;
  ids: Ids;
  clock: Clock;
}

export function createContext(clock: Clock = systemClock): Context {
  return {
    store: new Store(),
    audit: new AuditLog(),
    blobs: new BlobStore(),
    ids: new Ids(),
    clock,
  };
}
