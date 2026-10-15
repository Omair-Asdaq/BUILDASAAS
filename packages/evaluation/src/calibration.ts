/**
 * Cohen's kappa: agreement between a judge and human labels, corrected for chance.
 * The calibration metric that keeps judge-based evals honest.
 */
export function cohenKappa(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length) {
    throw new Error('label arrays must have equal length');
  }
  const n = a.length;
  if (n === 0) {
    return 0;
  }

  let agree = 0;
  for (let i = 0; i < n; i += 1) {
    if (a[i] === b[i]) {
      agree += 1;
    }
  }
  const observed = agree / n;

  const labels = new Set([...a, ...b]);
  let expected = 0;
  for (const label of labels) {
    const rateA = a.filter((value) => value === label).length / n;
    const rateB = b.filter((value) => value === label).length / n;
    expected += rateA * rateB;
  }

  // Divide-by-zero guard: `expected` is 1 only when both raters used a single, identical label, and
  // then observed agreement is necessarily 1 as well (every pair matches) — so the degenerate case
  // is perfect agreement, not an unreachable branch.
  if (expected === 1) {
    return 1;
  }
  return (observed - expected) / (1 - expected);
}

export interface CalibrationReport {
  kappa: number;
  agreement: number;
  sample: number;
}

export function calibrate(
  judges: readonly string[],
  humans: readonly string[],
): CalibrationReport {
  const agreements = judges.filter((label, index) => label === humans[index]).length;
  return {
    kappa: cohenKappa(judges, humans),
    agreement: judges.length === 0 ? 0 : agreements / judges.length,
    sample: judges.length,
  };
}
