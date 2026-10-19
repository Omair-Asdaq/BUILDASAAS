import { AppError } from './errors.js';
import { FEATURES, isFeature, isLimitName } from './plans.js';
import type { Feature, LimitName, PlanCatalog } from './plans.js';
import type { WorkspaceDirectory } from './workspaces.js';

/** An exception sales sets for one workspace: a feature granted or withheld, or a limit's value. */
export type Override = { feature: Feature; enabled: boolean } | { limit: LimitName; value: number };

/** The plan whose features a trial lends (README, "Entitlements"). */
export const TRIAL_PLAN = 'business';

const TRIAL_MAX_MS = 30 * 86_400_000;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

interface Exceptions {
  features: Map<Feature, boolean>;
  limits: Map<LimitName, number>;
}

const invalid = (message: string): AppError => new AppError('invalid_input', message);

/**
 * What a workspace may use, decided in one place (README, "Entitlements"): an override wins over everything; a
 * trial lends the business plan's features, never its limits; otherwise the workspace's plan decides. It fails
 * closed (README, rule 1): a plan the catalog does not have, or a feature or limit it does not know, gives no
 * feature and a limit of 0.
 */
export class Entitlements {
  private readonly overrides = new Map<string, Exceptions>();
  private readonly trials = new Map<string, number>();

  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly catalog: PlanCatalog,
    private readonly clock: () => Date,
  ) {}

  can(workspaceId: string, feature: Feature): boolean {
    const workspace = this.workspaces.get(workspaceId);
    if (!isFeature(feature)) {
      return false;
    }
    const override = this.overrides.get(workspaceId)?.features.get(feature);
    if (override !== undefined) {
      return override;
    }
    if (this.onTrial(workspaceId) && (this.catalog.find(TRIAL_PLAN)?.features.includes(feature) ?? false)) {
      return true;
    }
    return this.catalog.find(workspace.planId)?.features.includes(feature) ?? false;
  }

  limit(workspaceId: string, name: LimitName): number {
    const workspace = this.workspaces.get(workspaceId);
    if (!isLimitName(name)) {
      return 0;
    }
    const override = this.overrides.get(workspaceId)?.limits.get(name);
    if (override !== undefined) {
      return override;
    }
    return this.catalog.find(workspace.planId)?.limits[name] ?? 0;
  }

  /** Every feature the workspace may use, in the catalog's order. */
  features(workspaceId: string): Feature[] {
    return FEATURES.filter((feature) => this.can(workspaceId, feature));
  }

  /** Refuses a feature the workspace may not use. */
  require(workspaceId: string, feature: Feature): void {
    if (!this.can(workspaceId, feature)) {
      throw new AppError('forbidden', `${workspaceId} may not use ${feature}`);
    }
  }

  /**
   * Refuses adding one more of `name` when the workspace already uses its limit. Being over a limit never takes
   * anything away; it only stops more being added (README, "Entitlements").
   */
  requireRoom(workspaceId: string, name: LimitName, used: number): void {
    const limit = this.limit(workspaceId, name);
    if (used >= limit) {
      throw new AppError('limit_reached', `${workspaceId} has ${String(used)} of ${String(limit)} ${name}`);
    }
  }

  override(workspaceId: string, exception: Override): void {
    this.workspaces.get(workspaceId);
    const exceptions = this.overrides.get(workspaceId) ?? { features: new Map(), limits: new Map() };
    if ('feature' in exception) {
      if (!isFeature(exception.feature) || typeof exception.enabled !== 'boolean') {
        throw invalid('a feature exception names a feature, and whether it is enabled');
      }
      exceptions.features.set(exception.feature, exception.enabled);
    } else {
      if (!isLimitName(exception.limit) || !Number.isSafeInteger(exception.value) || exception.value < 0) {
        throw invalid('a limit exception names a limit, and a whole number of 0 or more');
      }
      exceptions.limits.set(exception.limit, exception.value);
    }
    this.overrides.set(workspaceId, exceptions);
  }

  clearOverrides(workspaceId: string): void {
    this.workspaces.get(workspaceId);
    this.overrides.delete(workspaceId);
  }

  /** Starts a trial of the business plan's features, until `endsAt`: in the future, and at most 30 days away. */
  startTrial(workspaceId: string, endsAt: string): void {
    this.workspaces.get(workspaceId);
    const end = Date.parse(endsAt);
    const now = this.clock().getTime();
    if (!MOMENT.test(endsAt) || Number.isNaN(end) || end <= now || end - now > TRIAL_MAX_MS) {
      throw invalid(`a trial ends in the future, at most 30 days from now: ${endsAt}`);
    }
    this.trials.set(workspaceId, end);
  }

  private onTrial(workspaceId: string): boolean {
    const end = this.trials.get(workspaceId);
    return end !== undefined && this.clock().getTime() < end;
  }
}
