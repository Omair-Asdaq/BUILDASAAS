/**
 * The **scope attribution** of a shared live pass ledger.
 *
 * `benchmark/.out/live-pass.json` is one file that accumulates every live run this checkout has made:
 * the three live capstone attempts, the semester development campaign, and any earlier pass. A gate that
 * reconciles it must say *which* scope each dollar belongs to, must not count a run twice, and must be
 * honest when some of the ledger cannot be explained by the evidence on disk.
 *
 * This module is pure: it takes the ledger and the per-scope evidence a caller enumerated from disk, and
 * decides whether the ledger is consistent with them. It never reads a file and never spends anything, so
 * the rule can be proved deterministically rather than only in the one checkout that happens to hold the
 * real ledger.
 *
 * The rules, each of which can fail:
 *   - **No double count.** A run key may appear in exactly one scope. A key seen in two scopes (or twice
 *     inside one) is a problem: the same run charged twice would overstate spend.
 *   - **A scope counts what it lists.** `runs` must equal the number of `runKeys` for that scope, so a
 *     scope cannot claim a run count its own evidence does not carry.
 *   - **A claim never exceeds the ledger.** Attributed spend or runs greater than what the ledger records
 *     is a contradiction: evidence claims more than was spent. That refuses.
 *   - **Unattributed spend is reported, not hidden.** When the ledger records more than the enumerated
 *     scopes explain, the residual is emitted as `unattributed` with a named reason. Reporting it is the
 *     honest outcome; refusing it would pretend the money did not exist.
 */

/** One scope of spending: the evidence a caller found for it, and the ledger rows it accounts for. */
export interface SpendScope {
  /** A stable id: `capstone`, `development-campaign`, … */
  id: string;
  /** How many runs this scope's evidence covers. Must equal `runKeys.length`. */
  runs: number;
  /** Measured USD for those runs. */
  costUsd: number;
  /** Where the numbers came from, in one sentence a reader can reject. */
  basis: string;
  /** Provenance paths, for a reader who wants to re-derive each number. */
  sources: string[];
  /** One stable key per run; a key in two scopes is a double count. */
  runKeys: string[];
}

/** The two numbers a pass ledger records. */
export interface LedgerRecord {
  spentUsd: number;
  runs: number;
}

export interface AttributeInput {
  /** The shared ledger, or `null` when there is none on disk. */
  ledger: LedgerRecord | null;
  scopes: SpendScope[];
  /** Floating-point slack, default 1e-6 USD. */
  toleranceUsd?: number;
}

export interface AttributedTotals {
  spentUsd: number;
  runs: number;
}

export interface Unattributed {
  spentUsd: number;
  runs: number;
  explanation: string;
}

export interface AttributeResult {
  /** True when every integrity rule holds (an absent ledger is not, by itself, a failure). */
  ok: boolean;
  problems: string[];
  /** Whether a ledger was supplied. */
  present: boolean;
  /** The scopes as supplied, echoed so the artifact names its own basis. */
  scopes: SpendScope[];
  /** The sum over the scopes: money and runs the evidence explains. */
  attributed: AttributedTotals;
  /** The ledger as supplied, echoed for the artifact. */
  ledger: LedgerRecord | null;
  /** What the ledger records beyond the attributed scopes, named honestly. */
  unattributed: Unattributed;
  /** Run keys that appear in more than one place — the double counts, if any. */
  doubleCountedRunKeys: string[];
}

const round = (value: number, places = 8): number => Number(value.toFixed(places));

export function attributeLedger(input: AttributeInput): AttributeResult {
  const tolerance = input.toleranceUsd ?? 1e-6;
  const problems: string[] = [];
  const scopes = input.scopes;

  // Every run key may appear exactly once across every scope.
  const seen = new Map<string, number>();
  for (const scope of scopes) {
    for (const key of scope.runKeys) {
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  const doubleCountedRunKeys = [...seen.entries()].filter(([, count]) => count > 1).map(([key]) => key);
  if (doubleCountedRunKeys.length > 0) {
    const sample = doubleCountedRunKeys.slice(0, 5).join(', ');
    problems.push(
      `${String(doubleCountedRunKeys.length)} run key(s) are counted in more than one scope (e.g. ${sample}); ` +
        'a run charged twice would overstate spend',
    );
  }

  // A scope must count exactly the runs it lists.
  for (const scope of scopes) {
    if (scope.runs !== scope.runKeys.length) {
      problems.push(
        `scope ${scope.id} says ${String(scope.runs)} run(s) but lists ${String(scope.runKeys.length)} run key(s)`,
      );
    }
    if (!Number.isFinite(scope.costUsd) || scope.costUsd < 0) {
      problems.push(`scope ${scope.id} has a non-finite or negative cost (${String(scope.costUsd)})`);
    }
  }

  const attributed: AttributedTotals = {
    spentUsd: round(scopes.reduce((sum, scope) => sum + (Number.isFinite(scope.costUsd) ? scope.costUsd : 0), 0)),
    runs: scopes.reduce((sum, scope) => sum + (Number.isInteger(scope.runs) ? scope.runs : 0), 0),
  };

  // No ledger: there is nothing to reconcile against. That is not a failure — it is an absence, and the
  // caller reports it as such. The rules above still hold on their own.
  if (input.ledger === null) {
    return {
      ok: problems.length === 0,
      problems,
      present: false,
      scopes,
      attributed,
      ledger: null,
      unattributed: {
        spentUsd: 0,
        runs: 0,
        explanation: 'no live pass ledger is present on disk, so nothing was reconciled against it',
      },
      doubleCountedRunKeys,
    };
  }

  const ledger = input.ledger;
  if (!Number.isFinite(ledger.spentUsd) || ledger.spentUsd < 0) {
    problems.push(`the ledger spend is not a finite non-negative number (${String(ledger.spentUsd)})`);
  }
  if (!Number.isInteger(ledger.runs) || ledger.runs < 0) {
    problems.push(`the ledger run count is not a non-negative integer (${String(ledger.runs)})`);
  }

  const residualCost = round(ledger.spentUsd - attributed.spentUsd);
  const residualRuns = ledger.runs - attributed.runs;

  // A claim may never exceed the ledger: that is evidence asserting more than was spent.
  if (residualCost < -tolerance) {
    problems.push(
      `the attributed spend $${attributed.spentUsd.toFixed(8)} exceeds the ledger $${ledger.spentUsd.toFixed(8)} ` +
        'by more than the tolerance; a scope claims money the ledger never recorded',
    );
  }
  if (residualRuns < 0) {
    problems.push(
      `the attributed runs (${String(attributed.runs)}) exceed the ledger run count (${String(ledger.runs)})`,
    );
  }

  const unattributedUsd = residualCost > tolerance ? residualCost : 0;
  const unattributedRuns = residualRuns > 0 ? residualRuns : 0;
  let explanation: string;
  if (unattributedUsd === 0 && unattributedRuns === 0) {
    explanation = 'every recorded dollar and run is attributed to one of the named scopes';
  } else {
    const parts: string[] = [];
    if (unattributedUsd > 0) {
      parts.push(`$${unattributedUsd.toFixed(8)}`);
    }
    if (unattributedRuns > 0) {
      parts.push(`${String(unattributedRuns)} run(s)`);
    }
    explanation =
      `the ledger records ${parts.join(' and ')} beyond the named scopes; this is reported, not hidden, and ` +
      'is spend the evidence on disk does not (yet) account for';
  }

  return {
    ok: problems.length === 0,
    problems,
    present: true,
    scopes,
    attributed,
    ledger: { spentUsd: ledger.spentUsd, runs: ledger.runs },
    unattributed: { spentUsd: round(unattributedUsd), runs: unattributedRuns, explanation },
    doubleCountedRunKeys,
  };
}
