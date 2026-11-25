/** The corrected implementation. */

export function resolvePortV2(options: { port?: number }): number {
  return options.port ?? 3000;
}
