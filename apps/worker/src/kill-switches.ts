import type { KillSwitch } from '@buildasaas/policy';

/** How often the worker re-reads the operator's kill switches between runs. */
export const KILL_SWITCH_REFRESH_MS = 5_000;

/** The slice of `PostgresKillSwitchStore` the snapshot reads. */
export interface KillSwitchSource {
  list(): Promise<readonly KillSwitch[]>;
}

/** What the policy sees when the store cannot be read: a global stop, never "no switches". */
const UNREADABLE: readonly KillSwitch[] = [
  {
    scope: 'global',
    scopeRef: null,
    enabled: true,
    reason: 'the kill-switch store could not be read, so the worker fails closed',
  },
];

/**
 * The operator's kill switches as the synchronous policy engine needs them: a snapshot, refreshed
 * from the store. A store that cannot answer has not said "go", so a failed refresh stops everything
 * until a later refresh succeeds — the same direction the remediation loop takes.
 */
export class KillSwitchSnapshot {
  private source: KillSwitchSource | undefined;
  private switches: readonly KillSwitch[] = [];
  /** Refreshes overlap (the timer and the per-run hook); only the newest read may land. */
  private started = 0;
  private landed = 0;

  attach(source: KillSwitchSource): void {
    this.source = source;
  }

  current(): readonly KillSwitch[] {
    return this.switches;
  }

  async refresh(): Promise<void> {
    if (this.source === undefined) {
      return;
    }
    const generation = (this.started += 1);
    let next: readonly KillSwitch[];
    try {
      next = (await this.source.list()).filter((entry) => entry.enabled);
    } catch {
      next = UNREADABLE;
    }
    // A slower, older read that finishes last must not overwrite a newer snapshot — that would undo
    // a switch an operator just engaged until the next refresh.
    if (generation > this.landed) {
      this.landed = generation;
      this.switches = next;
    }
  }
}
