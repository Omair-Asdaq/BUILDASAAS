import type { MemberService } from './members.js';
import type { Feature, PlanCatalog } from './plans.js';
import type { ProjectService } from './projects.js';
import type { WorkspaceDirectory } from './workspaces.js';

export interface Allowance {
  used: number;
  limit: number;
}

/** What a workspace uses, against what it is entitled to: the billing page's summary. */
export interface UsageSummary {
  workspaceId: string;
  planId: string;
  features: Feature[];
  projects: Allowance;
  seats: Allowance;
}

export interface UsageSources {
  workspaces: WorkspaceDirectory;
  catalog: PlanCatalog;
  projects: ProjectService;
  members: MemberService;
}

export function usageSummary(workspaceId: string, sources: UsageSources): UsageSummary {
  const workspace = sources.workspaces.get(workspaceId);
  const plan = sources.catalog.get(workspace.planId);
  return {
    workspaceId,
    planId: workspace.planId,
    features: [...plan.features],
    projects: { used: sources.projects.used(workspaceId), limit: plan.limits.projects },
    seats: { used: sources.members.seatsUsed(workspaceId), limit: plan.limits.seats },
  };
}
