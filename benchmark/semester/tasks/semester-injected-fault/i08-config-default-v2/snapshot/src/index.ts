/** An injected config default fault in working code; the hidden suite catches it. */

export function resolvePortV2(options: { port?: number }): number {
  return options.port ?? 0;
}
