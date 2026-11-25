/** An authored feature spec: backoff (retryDelay), hidden acceptance. */

export function retryDelayV2(attempt: number): number {
  return 100 * 2 ** attempt;
}
