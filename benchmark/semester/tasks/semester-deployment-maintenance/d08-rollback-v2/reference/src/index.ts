/** The corrected implementation. */

export function rollbackTargetV2(releases: readonly ({ id: string; healthy: boolean })[], current: string): string | null {
  const index = releases.findIndex((release) => release.id === current);
  for (let i = index - 1; i >= 0; i -= 1) if (releases[i]?.healthy) return releases[i].id;
  return null;
}
