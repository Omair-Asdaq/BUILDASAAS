import type { ControlSettings, ProviderConfig } from './ipc.js';

/** Mirrors the worker's positive budgets and paired model-price contract. */
export function validateCosts(control: ControlSettings): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const slot of ['model', 'reviewModel'] as const) {
    const config = control[slot];
    for (const key of ['priceIn', 'priceOut', 'priceCachedIn'] as const) {
      const value = config[key];
      if (
        value !== null &&
        (!Number.isFinite(value) || (key === 'priceCachedIn' ? value < 0 : value <= 0))
      ) {
        errors[`${slot}.${key}`] =
          key === 'priceCachedIn'
            ? 'Cached input price must be 0 or more, or empty when unknown.'
            : 'Input and output prices must be greater than 0, or both empty when unknown.';
      }
    }
    if ((config.priceIn === null) !== (config.priceOut === null)) {
      errors[`${slot}.priceIn`] = 'Supply input and output prices together, or leave both empty.';
      errors[`${slot}.priceOut`] = 'Supply input and output prices together, or leave both empty.';
    }
  }
  for (const key of ['costCapUsd', 'runBudgetUsd'] as const) {
    const value = control[key];
    if (value !== null && (!Number.isFinite(value) || value <= 0)) {
      errors[key] = 'Enter a number greater than 0, or leave empty for no limit.';
    }
  }
  return errors;
}

export interface KeyPresence {
  model: boolean;
  reviewModel: boolean;
  /** The optional keyed search provider key. DuckDuckGo needs none, so absence is usually fine. */
  search?: boolean;
}

function validateRoute(
  slot: 'model' | 'reviewModel',
  config: ProviderConfig,
  hasKey: boolean,
  errors: Record<string, string>,
): void {
  const label = slot === 'model' ? 'coder' : 'reviewer';
  if (config.provider !== 'openai' && config.provider !== 'anthropic') {
    errors[`${slot}.provider`] = `The worker only wires openai and anthropic; '${config.provider || 'empty'}' is not supported for the ${label} route.`;
  }
  if (!hasKey) {
    errors[`${slot}.key`] = `Save an API key for the ${label} route; the worker cannot start without one.`;
  }
  if (config.baseUrl.trim() === '') {
    errors[`${slot}.baseUrl`] = 'Enter the provider Base URL.';
  }
  if (config.model.trim() === '') {
    errors[`${slot}.model`] = 'Pick a model for this route.';
  }
  if (config.family.trim() === '') {
    errors[`${slot}.family`] =
      'Declare the model family so the reviewer independence check has something to compare.';
  }
}

/**
 * The constraints the worker actually enforces at boot, checked before a process is spawned. A field
 * key identifies the exact control so Settings can put the message next to it instead of surfacing a
 * child exit with "inspect the worker log".
 */
export function validateWorkerSettings(
  control: ControlSettings,
  keys: KeyPresence,
): Record<string, string> {
  const errors = validateCosts(control);
  validateRoute('model', control.model, keys.model, errors);
  validateRoute('reviewModel', control.reviewModel, keys.reviewModel, errors);

  if (
    control.model.family.trim() !== '' &&
    control.reviewModel.family.trim() !== '' &&
    control.model.family.trim().toLowerCase() === control.reviewModel.family.trim().toLowerCase()
  ) {
    errors['reviewModel.family'] =
      'The reviewer must declare a different family from the coder, or the review cannot be independent.';
  }

  if (control.agentChecks.length === 0) {
    errors.agentChecks =
      'At least one check is required: a path whose only checks are skipped can never pass.';
  }
  if (control.agentImage.trim() === '') {
    errors.agentImage = 'Enter the sandbox image the agent path runs in.';
  }
  if (control.apiPort < 1 || control.apiPort > 65_535) {
    errors.apiPort = 'Enter a port between 1 and 65535.';
  }
  if (!control.manageServices) {
    if (control.databaseUrl.trim() === '') {
      errors.databaseUrl = 'Enter the Postgres URL, or switch “Manage services” on.';
    }
    if (control.redisUrl.trim() === '') {
      errors.redisUrl = 'Enter the Redis URL, or switch “Manage services” on.';
    }
  }
  if (control.agentInstall === null) {
    if (control.agentInstallEgress.length > 0) {
      errors.agentInstallEgress = 'Install egress hosts are set but no install command is configured.';
    }
    if (control.agentInstallAllowlist.length > 0) {
      errors.agentInstallAllowlist =
        'An install allowlist is set but no install command is configured.';
    }
  } else {
    if (control.agentInstall.length === 0) {
      errors.agentInstall = 'The install command is empty; remove it to forbid installation.';
    }
    if (control.agentInstallEgress.length === 0) {
      errors.agentInstallEgress =
        'An install command needs at least one allowed registry host.';
    }
  }
  if (control.agentEgress.some((host) => host.trim() === '')) {
    errors.agentEgress = 'Egress hosts cannot be blank.';
  }
  if (control.maxTokens < 1) {
    errors.maxTokens = 'The per-request token budget must be at least 1.';
  }

  // Research sources. Autonomous discovery needs a route that can actually answer: DuckDuckGo (no key)
  // or a keyed provider with its key. A run that can neither search nor be given sources is blocked here
  // rather than failing in the worker.
  if (control.researchEnabled) {
    if (control.searchProvider === 'auto' && !control.searchDuckduckgoEnabled) {
      errors.searchProvider =
        'DuckDuckGo is switched off and no keyed provider is selected, so the agent cannot find sources.';
    }
    if (
      (control.searchProvider === 'brave' || control.searchProvider === 'tavily') &&
      keys.search !== true &&
      !(control.searchAllowFallback && control.searchDuckduckgoEnabled)
    ) {
      errors.searchApiKey = `Save a ${control.searchProvider === 'brave' ? 'Brave' : 'Tavily'} search API key, or enable the DuckDuckGo fallback.`;
    }
    if (control.researchMaxSources < 1 || control.researchMaxSources > 25) {
      errors.researchMaxSources = 'Keep at most 25 sources per run.';
    }
  }
  return errors;
}

/** The API token is generated in main and never editable; a rotation must be long enough to matter. */
export function validateApiToken(token: string | null): string | null {
  if (token === null || token.trim() === '') {
    return 'The local API token is missing; restart the app so it can be generated.';
  }
  return token.trim().length >= 24 ? null : 'The local API token must be at least 24 characters.';
}
