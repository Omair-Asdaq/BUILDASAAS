/** The corrected implementation. */

export function resolvePortV3(options: { port?: number }): number {
  return options.port ?? 3000;
}
