import type { ProviderCostCaps, ReservationStore } from '@buildasaas/model-gateway';

/**
 * What a boot recovery read and what it did with it.
 *
 * `holds` is how many rows the store reported open; `recovered` is how many of them carried a USD
 * reservation and were re-applied to the caps; `skipped` is the rest — holds opened with no configured
 * cost cap, which reserved no money and therefore have nothing to restore.
 */
export interface OpenHoldRecovery {
  holds: number;
  recovered: number;
  skipped: number;
  /** The sum of the re-applied holds, in USD. A reservation, not a spend. */
  recoveredUsd: number;
}

/**
 * Re-applies a previous process's open reservation holds to this process's per-route cost caps.
 *
 * The gateway takes its token and cost reservations before every attempt and leaves them held when the
 * outcome is unknown. Those holds used to die with the process, so a restart handed back headroom that
 * may already have been spent. Reading the durable holds at boot and re-applying them closes that: the
 * route starts with less headroom instead of restored headroom.
 *
 * The holds are applied **without** the cap check (`ProviderCostCaps.recover`): the attempt already
 * happened, so a hold larger than the cap must leave the route at zero headroom rather than be refused
 * and leave it free. Nothing here settles or releases a hold — a stale open hold keeps its headroom
 * reserved until a human resolves it, which is the conservative direction.
 *
 * A store that cannot be read throws: the boot fails rather than start consuming with headroom this
 * process cannot account for.
 */
export async function recoverOpenHolds(
  reservations: ReservationStore,
  providerCaps: ProviderCostCaps | undefined,
): Promise<OpenHoldRecovery> {
  const holds = await reservations.listOpen();
  if (providerCaps === undefined) {
    // No `MODEL_COST_CAP_USD`, so no route is bounded: the holds are read (and counted) but there is
    // no ceiling to re-apply them to.
    return { holds: holds.length, recovered: 0, skipped: holds.length, recoveredUsd: 0 };
  }
  let recovered = 0;
  let skipped = 0;
  let recoveredUsd = 0;
  for (const hold of holds) {
    if (hold.estimatedUsd === null) {
      skipped += 1;
      continue;
    }
    providerCaps.recover(hold.route, hold.estimatedUsd);
    recovered += 1;
    recoveredUsd += hold.estimatedUsd;
  }
  return { holds: holds.length, recovered, skipped, recoveredUsd };
}
