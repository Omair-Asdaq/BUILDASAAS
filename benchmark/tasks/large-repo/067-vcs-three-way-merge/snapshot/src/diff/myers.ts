/** A run of the edit script: `a[aStart, aEnd)` kept, deleted, or `b[bStart, bEnd)` inserted. */
export interface DiffOp {
  readonly kind: 'equal' | 'delete' | 'insert';
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
}

type Step = '=' | '-' | '+';

/** Myers' O(ND) shortest edit script between two sequences, as single steps. */
function shortestEdit(a: readonly string[], b: readonly string[]): Step[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v[k - 1 + offset] as number) < (v[k + 1 + offset] as number)) ? (v[k + 1 + offset] as number) : (v[k - 1 + offset] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[k + offset] = x;
      if (x >= n && y >= m) {
        return backtrack(trace, n, m, offset, d);
      }
    }
    v = next;
  }
  return [];
}

function backtrack(trace: readonly Int32Array[], n: number, m: number, offset: number, depth: number): Step[] {
  const steps: Step[] = [];
  let x = n;
  let y = m;
  for (let d = depth; d >= 0; d -= 1) {
    const v = trace[d] as Int32Array;
    const k = x - y;
    const previousK = k === -d || (k !== d && (v[k - 1 + offset] as number) < (v[k + 1 + offset] as number)) ? k + 1 : k - 1;
    const previousX = d === 0 ? 0 : (v[previousK + offset] as number);
    const previousY = d === 0 ? 0 : previousX - previousK;
    while (x > previousX && y > previousY) {
      steps.push('=');
      x -= 1;
      y -= 1;
    }
    if (d > 0) {
      steps.push(x === previousX ? '+' : '-');
    }
    x = previousX;
    y = previousY;
  }
  return steps.reverse();
}

/** The edit script between two sequences, as runs: common ends first trimmed, then Myers' algorithm. */
export function diffSequences(a: readonly string[], b: readonly string[]): DiffOp[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1;
  }
  const steps: Step[] = [
    ...new Array<Step>(prefix).fill('='),
    ...shortestEdit(a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix)),
    ...new Array<Step>(suffix).fill('='),
  ];
  const ops: DiffOp[] = [];
  let x = 0;
  let y = 0;
  for (const step of steps) {
    const kind = step === '=' ? 'equal' : step === '-' ? 'delete' : 'insert';
    const last = ops[ops.length - 1];
    const nextX = step === '+' ? x : x + 1;
    const nextY = step === '-' ? y : y + 1;
    if (last !== undefined && last.kind === kind) {
      ops[ops.length - 1] = { ...last, aEnd: nextX, bEnd: nextY };
    } else {
      ops.push({ kind, aStart: x, aEnd: nextX, bStart: y, bEnd: nextY });
    }
    x = nextX;
    y = nextY;
  }
  return ops;
}

/** For each line of `a`, the line of `b` it is kept as, or -1 when it was deleted. */
export function lineMapping(a: readonly string[], b: readonly string[]): number[] {
  const out = new Array<number>(a.length).fill(-1);
  for (const op of diffSequences(a, b)) {
    if (op.kind === 'equal') {
      for (let index = 0; index < op.aEnd - op.aStart; index += 1) {
        out[op.aStart + index] = op.bStart + index;
      }
    }
  }
  return out;
}
