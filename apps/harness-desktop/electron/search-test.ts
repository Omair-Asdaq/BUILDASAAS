import {
  HttpSearchTransport,
  SEARCH_PROVIDER_HOSTS_ALL,
  buildSearchProviders,
  searchProviderChain,
  searchWithFallback,
} from '@buildasaas/research';

import type { SearchTestResult } from '../shared/ipc.js';
import type { ControlSettings } from '../shared/ipc.js';

/** The query the "Test search" button runs: a real search, not a health check on a URL. */
export const SEARCH_TEST_QUERY = 'small business invoicing software reviews';

/**
 * One search through the provider configured in Settings, so an operator can prove the route before a
 * run depends on it. No model call is made and DuckDuckGo needs no key.
 *
 * It reports what actually happened: the provider that answered, how many results came back, and — when
 * none did — every attempt with its error. A bot challenge or a rejected key is a failed test with the
 * reason, never a green tick.
 */
export async function testSearchProvider(
  control: ControlSettings,
  apiKey: string | null,
): Promise<SearchTestResult> {
  const started = Date.now();
  const chain = searchProviderChain({
    provider: control.searchProvider,
    apiKey,
    allowFallback: control.searchAllowFallback,
    duckduckgoEnabled: control.searchDuckduckgoEnabled,
  });
  if (chain.chain.length === 0) {
    return {
      ok: false,
      provider: null,
      ms: Date.now() - started,
      resultCount: 0,
      sample: [],
      detail: chain.problem ?? 'no search provider is configured',
    };
  }
  const transport = new HttpSearchTransport({ allowedHosts: SEARCH_PROVIDER_HOSTS_ALL });
  const providers = buildSearchProviders(chain.chain, transport, {
    provider: control.searchProvider,
    apiKey,
    allowFallback: control.searchAllowFallback,
    duckduckgoEnabled: control.searchDuckduckgoEnabled,
  });
  if (providers.length === 0) {
    return {
      ok: false,
      provider: null,
      ms: Date.now() - started,
      resultCount: 0,
      sample: [],
      detail:
        control.searchProvider === 'brave' || control.searchProvider === 'tavily'
          ? `no ${control.searchProvider} key is stored, and no fallback provider is enabled`
          : 'no search provider could be built from the current settings',
    };
  }
  const result = await searchWithFallback(providers, [
    { query: SEARCH_TEST_QUERY, category: 'market', count: 5 },
  ]);
  const attempts = result.attempts
    .map((attempt) => `${attempt.provider}: ${attempt.ok ? `${String(attempt.resultCount)} result(s)` : (attempt.error ?? 'failed')}`)
    .join('; ');
  return {
    ok: result.provider !== null,
    provider: result.provider,
    ms: Date.now() - started,
    resultCount: result.candidates.length,
    sample: result.candidates.slice(0, 2).map((candidate) => candidate.title.slice(0, 120)),
    detail:
      result.provider === null
        ? `No provider returned a result — ${attempts}`
        : `Searched with ${result.provider} in ${String(Date.now() - started)} ms — ${String(result.candidates.length)} result(s).${attempts.includes(': failed') || attempts.includes('HTTP') ? ` Attempts: ${attempts}` : ''}`,
  };
}
