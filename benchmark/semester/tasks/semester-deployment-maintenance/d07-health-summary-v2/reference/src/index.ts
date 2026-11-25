/** The corrected implementation. */

export function healthSummaryV2(probes: readonly ({ name: string; ok: boolean })[], required: readonly string[]): { healthy: boolean; failed: readonly string[] } {
  const failed = probes.filter((probe) => !probe.ok).map((probe) => probe.name);
  const missing = required.filter((name) => !probes.some((probe) => probe.name === name));
  return { healthy: failed.length === 0 && missing.length === 0, failed: [...failed, ...missing] };
}
