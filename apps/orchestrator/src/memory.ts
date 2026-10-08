import { ApprovalGate } from '@buildasaas/approvals';
import { InMemoryKnowledgeStore, MemoryGovernor, PostgresKnowledgeStore } from '@buildasaas/memory';
import type { MemoryGovernorStore } from '@buildasaas/memory';

/** The pool type `PostgresKnowledgeStore` accepts, without importing `pg` into the app. */
export type KnowledgePool = ConstructorParameters<typeof PostgresKnowledgeStore>[0];

export interface MemoryWiringOptions {
  /** Persist knowledge in Postgres; without a pool the governor runs in-memory (tests, dry runs). */
  pool?: KnowledgePool;
  approvals?: ApprovalGate;
  now?: () => number;
}

/** Builds the governor: the single writer for layered memory (`docs/MEMORY.md` §8). */
export function buildMemoryGovernor(options: MemoryWiringOptions = {}): MemoryGovernor {
  const store: MemoryGovernorStore =
    options.pool === undefined ? new InMemoryKnowledgeStore() : new PostgresKnowledgeStore(options.pool);
  return new MemoryGovernor({
    store,
    ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

/**
 * The approval gate that makes global promotion reachable. Without a gate the governor denies
 * promotion to global knowledge **by design**, so every deployment must inject one.
 */
export function buildApprovalGate(now?: () => number): ApprovalGate {
  return now === undefined ? new ApprovalGate() : new ApprovalGate(now);
}
