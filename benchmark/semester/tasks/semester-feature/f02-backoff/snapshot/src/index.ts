/** An authored feature spec: backoff (retryDelay), hidden acceptance. */

export function retryDelay(attempt: number): number {
  return 100 * 2 ** attempt;
}
