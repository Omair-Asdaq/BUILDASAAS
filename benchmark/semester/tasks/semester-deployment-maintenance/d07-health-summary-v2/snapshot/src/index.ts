/** A deployment/maintenance task: health summary (healthSummary). */

export function healthSummaryV2(probes: readonly ({ name: string; ok: boolean })[], required: readonly string[]): { healthy: boolean; failed: readonly string[] } {
  return { healthy: probes.every((probe) => probe.ok), failed: [] };
}
