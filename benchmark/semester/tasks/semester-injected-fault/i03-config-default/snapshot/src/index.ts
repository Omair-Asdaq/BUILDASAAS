/** An injected config default fault in working code; the hidden suite catches it. */

export function resolvePort(options: { port?: number }): number {
  return options.port ?? 0;
}
