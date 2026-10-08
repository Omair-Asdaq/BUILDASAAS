/**
 * A stage body may **declare** the outcome of the failure it is reporting, instead of leaving the
 * executor to infer it from `retrySafe`.
 *
 * The inference is sound for a generic body — it threw, so either the effect was applied or it was
 * not, and nobody can say which — but it cannot express the difference between a *confirmed* failure
 * and an *unknown* outcome. For an external-effect subsystem like deployment that difference is the
 * whole point: a provider that answered "no" failed, while a provider that never answered leaves the
 * effect unknown. Collapsing either into the other is a claim the executor has no evidence for.
 *
 * The effect-ledger rule is unchanged: a claim is released only when the outcome is `failed` **and**
 * the stage declared itself retry-safe, because releasing is what permits a re-attempt.
 *
 * Without a declared outcome the previous behaviour applies exactly: `retrySafe` decides.
 */
export class StageOutcome extends Error {
  constructor(
    readonly outcome: 'failed' | 'unresolved',
    message: string,
  ) {
    super(message);
    this.name = 'StageOutcome';
  }
}
