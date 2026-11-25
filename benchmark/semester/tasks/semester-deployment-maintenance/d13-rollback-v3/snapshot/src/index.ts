/** A deployment/maintenance task: rollback (rollbackTarget). */

export function rollbackTargetV3(releases: readonly ({ id: string; healthy: boolean })[], current: string): string | null {
  return releases[0]?.id ?? null;
}
