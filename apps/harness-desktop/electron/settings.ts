import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { DEFAULT_CONTROL_SETTINGS, DEFAULT_SETTINGS } from '../shared/ipc.js';
import { validateCosts } from '../shared/control-validation.js';
import type { ControlSettings, ProviderConfig, Settings, Theme } from '../shared/ipc.js';

const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? Math.round(value)
    : fallback;
}

function listOf(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

function matrixOf(value: unknown, fallback: string[][]): string[][] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  return value
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => row.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()))
    .filter((row) => row.length > 0);
}

function providerOf(value: unknown, fallback: ProviderConfig): ProviderConfig {
  const record = objectOf(value);
  return {
    provider: textOf(record.provider, fallback.provider),
    baseUrl: textOf(record.baseUrl, fallback.baseUrl),
    model: textOf(record.model, fallback.model),
    family: textOf(record.family, fallback.family),
    priceIn: numberOrNull(record.priceIn),
    priceOut: numberOrNull(record.priceOut),
    priceCachedIn: numberOrNull(record.priceCachedIn),
  };
}

function controlOf(value: unknown): ControlSettings {
  const record = objectOf(value);
  const base = DEFAULT_CONTROL_SETTINGS;
  const provider = record.searchProvider;
  const searchProvider =
    provider === 'duckduckgo' || provider === 'brave' || provider === 'tavily' || provider === 'none'
      ? provider
      : 'auto';
  return {
    databaseUrl: textOf(record.databaseUrl, base.databaseUrl),
    redisUrl: textOf(record.redisUrl, base.redisUrl),
    apiHost: textOf(record.apiHost, base.apiHost),
    apiPort: numberInRange(record.apiPort, base.apiPort, 1, 65_535),
    apiOperator: textOf(record.apiOperator, base.apiOperator),
    apiRoles: listOf(record.apiRoles, base.apiRoles),
    manageServices: record.manageServices !== false,
    autoStartServices: record.autoStartServices === true,
    model: providerOf(record.model, base.model),
    reviewModel: providerOf(record.reviewModel, base.reviewModel),
    costCapUsd: numberOrNull(record.costCapUsd),
    runBudgetUsd: numberOrNull(record.runBudgetUsd),
    agentImage: textOf(record.agentImage, base.agentImage),
    agentChecks: matrixOf(record.agentChecks, base.agentChecks),
    agentAcceptance:
      record.agentAcceptance === null ? null : matrixOf(record.agentAcceptance, base.agentAcceptance ?? []),
    agentEgress: listOf(record.agentEgress, base.agentEgress),
    agentInstall: record.agentInstall === null ? null : listOf(record.agentInstall, base.agentInstall ?? []),
    agentInstallEgress: listOf(record.agentInstallEgress, base.agentInstallEgress),
    agentInstallAllowlist: listOf(record.agentInstallAllowlist, base.agentInstallAllowlist),
    maxRevisions: numberInRange(record.maxRevisions, base.maxRevisions, 1, 20),
    maxTokens: numberInRange(record.maxTokens, base.maxTokens, 1, 1_000_000),
    orchestration: record.orchestration === 'fixed' ? 'fixed' : 'adaptive',
    policyAllowedActions: listOf(record.policyAllowedActions, base.policyAllowedActions),
    researchEnabled: record.researchEnabled !== false,
    searchProvider,
    searchDuckduckgoEnabled: record.searchDuckduckgoEnabled !== false,
    searchAllowFallback: record.searchAllowFallback !== false,
    researchMaxSources: numberInRange(record.researchMaxSources, base.researchMaxSources, 1, 25),
    researchTimeframe: textOf(record.researchTimeframe, ''),
    researchIncludeDomains: listOf(record.researchIncludeDomains, []),
    researchExcludeDomains: listOf(record.researchExcludeDomains, []),
    researchMaxQueries: numberInRange(record.researchMaxQueries, base.researchMaxQueries, 1, 8),
    researchMaxRounds: numberInRange(record.researchMaxRounds, base.researchMaxRounds, 1, 2),
    researchPerHost: numberInRange(record.researchPerHost, base.researchPerHost, 1, 5),
    chatConfirmMutating: record.chatConfirmMutating !== false,
    activeProjectId: textOrNull(record.activeProjectId),
  };
}

function sanitize(value: Partial<Settings>): Settings {
  const theme = THEMES.includes(value.theme as Theme) ? (value.theme as Theme) : DEFAULT_SETTINGS.theme;
  return {
    repoRoot: textOrNull(value.repoRoot),
    harnessDir: textOrNull(value.harnessDir),
    resultsDir: textOrNull(value.resultsDir),
    libraryFile: textOrNull(value.libraryFile),
    theme,
    reduceMotion: value.reduceMotion === true,
    onboardingDone: value.onboardingDone === true,
    control: controlOf(value.control),
  };
}

/** Small, atomic JSON settings file. A malformed file falls back to defaults, never crashes the app. */
export class SettingsStore {
  private value: Settings;

  constructor(private readonly file: string) {
    this.value = this.read();
  }

  get(): Settings {
    return { ...this.value };
  }

  update(patch: Partial<Settings>): Settings {
    const next = sanitize({ ...this.value, ...patch });
    if (patch.control !== undefined) {
      const errors = Object.values(validateCosts(next.control));
      if (errors.length > 0) throw new Error(errors.join(' '));
    }
    this.value = next;
    this.write();
    return this.get();
  }

  private read(): Settings {
    if (!existsSync(this.file)) {
      return { ...DEFAULT_SETTINGS };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>;
      return sanitize(parsed);
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    const content = `${JSON.stringify(this.value, null, 2)}\n`;
    try {
      writeFileSync(temporary, content, 'utf8');
      renameSync(temporary, this.file);
    } catch {
      // A rename can fail if another process holds the file; the direct write still leaves valid JSON.
      writeFileSync(this.file, content, 'utf8');
      rmSync(temporary, { force: true });
    }
  }
}
