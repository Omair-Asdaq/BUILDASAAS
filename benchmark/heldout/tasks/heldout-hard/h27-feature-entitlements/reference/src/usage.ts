import type { Entitlements } from './entitlements.js';
import type { MemberService } from './members.js';
import type { Feature } from './plans.js';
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
  entitlements: Entitlements;
  projects: ProjectService;
  members: MemberService;
}

export function usageSummary(workspaceId: string, sources: UsageSources): UsageSummary {
  const workspace = sources.workspaces.get(workspaceId);
  return {
    workspaceId,
    planId: workspace.planId,
    features: sources.entitlements.features(workspaceId),
    projects: { used: sources.projects.used(workspaceId), limit: sources.entitlements.limit(workspaceId, 'projects') },
    seats: { used: sources.members.seatsUsed(workspaceId), limit: sources.entitlements.limit(workspaceId, 'seats') },
  };
}
