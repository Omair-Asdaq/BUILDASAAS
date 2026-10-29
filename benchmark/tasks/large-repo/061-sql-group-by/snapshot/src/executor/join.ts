import type { Frame } from '../eval/scope.js';
import type { Value } from '../values.js';

/**
 * A nested-loop join of the frames so far with one more table. `matches` decides the ON condition for a
 * candidate frame; a LEFT join keeps a frame with no match, extended with `null` for the new table.
 */
export function nestedLoopJoin(
  frames: readonly Frame[],
  rows: readonly (readonly Value[])[],
  kind: 'inner' | 'left',
  matches: (frame: Frame) => boolean,
): Frame[] {
  const out: Frame[] = [];
  for (const frame of frames) {
    let matched = false;
    for (const row of rows) {
      const candidate: Frame = [...frame, row];
      if (matches(candidate)) {
        out.push(candidate);
        matched = true;
      }
    }
    if (!matched && kind === 'left') {
      out.push([...frame, null]);
    }
  }
  return out;
}
