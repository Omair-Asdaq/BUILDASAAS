import { AuditLog, type AuditAction } from './audit.js';
import { EvaluationCache } from './cache.js';
import { systemClock, type Clock } from './clock.js';
import { exportConfig, parseConfig } from './config.js';
import type { EvaluationContext } from './context.js';
import { FlagError } from './errors.js';
import { evaluate, type Evaluation } from './evaluate.js';
import { explain } from './explain.js';
import {
  FlagStore,
  assertEnvironment,
  assertKey,
  newFlag,
  validateVariations,
  type EnvironmentConfig,
  type Flag,
} from './flags.js';
import { describeServe, validateRules, validateServe, type Serve, type TargetingRule } from './rules.js';

export interface NewFlag {
  readonly description?: string;
  readonly variations: readonly string[];
  readonly offVariation: string;
}

/** The entry point: every change is checked, recorded in the audit log, and seen by the next evaluation. */
export class FlagService {
  readonly audit: AuditLog;
  private readonly store = new FlagStore();
  private readonly cache = new EvaluationCache();

  constructor(options: { clock?: Clock } = {}) {
    this.audit = new AuditLog(options.clock ?? systemClock);
  }

  createFlag(actor: string, key: string, definition: NewFlag): Flag {
    assertKey(key);
    validateVariations(definition.variations, definition.offVariation);
    const flag = this.store.add(newFlag(key, definition.description ?? '', definition.variations, definition.offVariation));
    this.audit.record(actor, 'flag_created', key, flag.variations.join(', '));
    return flag;
  }

  flag(key: string): Flag {
    return this.store.get(key);
  }

  flags(): Flag[] {
    return this.store.list();
  }

  setEnabled(actor: string, key: string, environment: string, enabled: boolean): Flag {
    return this.change(actor, key, environment, 'flag_toggled', (config) => [{ ...config, enabled }, enabled ? 'on' : 'off']);
  }

  /** Variation to user keys; a user may be listed under one variation only. */
  setTargets(actor: string, key: string, environment: string, targets: Record<string, readonly string[]>): Flag {
    return this.change(actor, key, environment, 'targets_changed', (config, flag) => {
      const seen = new Set<string>();
      for (const [variation, users] of Object.entries(targets)) {
        if (!flag.variations.includes(variation)) {
          throw new FlagError('invalid_rule', `'${variation}' is not a variation of ${flag.key}`);
        }
        for (const user of users) {
          if (seen.has(user)) {
            throw new FlagError('invalid_rule', `user ${user} is targeted twice`);
          }
          seen.add(user);
        }
      }
      const detail = Object.entries(targets)
        .map(([variation, users]) => `${variation} ${String(users.length)}`)
        .join(', ');
      return [{ ...config, targets }, detail];
    });
  }

  setRules(actor: string, key: string, environment: string, rules: readonly TargetingRule[]): Flag {
    return this.change(actor, key, environment, 'rules_changed', (config, flag) => {
      validateRules(rules, flag.variations);
      return [{ ...config, rules: [...rules] }, `${String(rules.length)} rules`];
    });
  }

  setFallthrough(actor: string, key: string, environment: string, fallthrough: Serve): Flag {
    return this.change(actor, key, environment, 'fallthrough_changed', (config, flag) => {
      validateServe(fallthrough, flag.variations);
      return [{ ...config, fallthrough }, describeServe(fallthrough, flag.variations)];
    });
  }

  evaluate(key: string, environment: string, context: EvaluationContext): Evaluation {
    assertEnvironment(environment);
    const flag = this.store.get(key);
    const cached = this.cache.get(flag, environment, context);
    if (cached !== undefined) {
      return cached;
    }
    const evaluation = evaluate(flag, environment, context);
    this.cache.set(flag, environment, context, evaluation);
    return evaluation;
  }

  variation(key: string, environment: string, context: EvaluationContext): string {
    return this.evaluate(key, environment, context).variation;
  }

  /** Why a context gets what it gets, as a sentence. */
  explain(key: string, environment: string, context: EvaluationContext): string {
    assertEnvironment(environment);
    return explain(this.evaluate(key, environment, context), this.store.get(key), environment);
  }

  /** Every flag's variation for a context. */
  evaluateAll(environment: string, context: EvaluationContext): Record<string, string> {
    return Object.fromEntries(this.store.list().map((flag) => [flag.key, this.variation(flag.key, environment, context)]));
  }

  exportConfig(): string {
    return exportConfig(this.store.list());
  }

  /** Replaces the whole configuration with an exported one; nothing changes if any of it is invalid. */
  importConfig(actor: string, text: string): void {
    const document = parseConfig(text);
    this.store.replaceAll(document.flags);
    this.cache.clear();
    this.audit.record(actor, 'config_imported', '*', `${String(document.flags.length)} flags`);
  }

  cacheStats(): { hits: number; misses: number; size: number } {
    return this.cache.stats();
  }

  private change(
    actor: string,
    key: string,
    environment: string,
    action: AuditAction,
    update: (config: EnvironmentConfig, flag: Flag) => [EnvironmentConfig, string],
  ): Flag {
    assertEnvironment(environment);
    const flag = this.store.get(key);
    const [config, detail] = update(flag.environments[environment], flag);
    const next = this.store.updateEnvironment(key, environment, config);
    this.audit.record(actor, action, key, `${environment}: ${detail}`);
    return next;
  }
}
