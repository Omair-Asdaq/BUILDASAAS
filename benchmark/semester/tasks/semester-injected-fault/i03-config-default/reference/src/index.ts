/** The corrected implementation. */

export function resolvePort(options: { port?: number }): number {
  return options.port ?? 3000;
}
