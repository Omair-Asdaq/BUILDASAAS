/** The corrected implementation. */

export function sortVersions(versions: readonly string[]): readonly string[] {
  return [...versions].sort((a, b) => { const pa = a.split('.').map(Number); const pb = b.split('.').map(Number); for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d !== 0) return d; } return 0; });
}
