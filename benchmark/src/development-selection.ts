/** Select only explicitly recorded development tasks, refusing ambiguous or incomplete splits. */
export function selectDevelopmentTasks<T extends { manifest: { id: string } }>(
  tasks: readonly T[], split: { dev: readonly string[]; test: readonly string[] },
): T[] {
  const ids = tasks.map((task) => task.manifest.id);
  const assigned = [...split.dev, ...split.test];
  if (split.dev.length === 0 || new Set(ids).size !== ids.length ||
      new Set(assigned).size !== assigned.length || assigned.length !== ids.length ||
      assigned.some((id) => !ids.includes(id))) {
    throw new Error('development selection refused: split is empty, ambiguous or does not cover the corpus');
  }
  const dev = new Set(split.dev);
  return tasks.filter((task) => dev.has(task.manifest.id));
}

/** Calibration is outside the scored corpus, including the held-out split. */
export function assertCalibrationIsSeparate<T extends { manifest: { id: string } }>(
  calibration: readonly T[], split: { dev: readonly string[]; test: readonly string[] },
): void {
  const scored = new Set([...split.dev, ...split.test]);
  if (calibration.some((task) => scored.has(task.manifest.id))) {
    throw new Error('calibration task collides with the scored corpus');
  }
}
