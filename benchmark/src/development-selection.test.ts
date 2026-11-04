import { describe, expect, it } from 'vitest';
import { assertCalibrationIsSeparate, selectDevelopmentTasks } from './development-selection.js';

describe('safe development corpus selection', () => {
  const tasks = [{ manifest: { id: 'dev' } }, { manifest: { id: 'heldout' } }];
  it('selects only recorded development tasks', () => {
    expect(selectDevelopmentTasks(tasks, { dev: ['dev'], test: ['heldout'] })).toEqual([tasks[0]]);
  });
  it('refuses overlapping, missing, duplicate and empty splits', () => {
    for (const split of [
      { dev: ['dev'], test: ['dev', 'heldout'] }, { dev: ['dev'], test: [] },
      { dev: ['dev', 'dev'], test: ['heldout'] }, { dev: [], test: ['dev', 'heldout'] },
      { dev: ['dev'], test: ['unknown'] },
    ]) expect(() => selectDevelopmentTasks(tasks, split)).toThrow(/selection refused/);
  });
  it('rejects a calibration task that collides with a scored task', () => {
    expect(() => assertCalibrationIsSeparate([{ manifest: { id: 'heldout' } }],
      { dev: ['dev'], test: ['heldout'] })).toThrow(/collides/);
    expect(() => assertCalibrationIsSeparate([{ manifest: { id: 'calibration' } }],
      { dev: ['dev'], test: ['heldout'] })).not.toThrow();
  });
});
