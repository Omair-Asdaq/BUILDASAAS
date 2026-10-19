import { AuditLog } from './auditlog.js';
import { Entitlements } from './entitlements.js';
import { ExportService } from './exports.js';
import { MemberService, checkEmail } from './members.js';
import { PlanCatalog } from './plans.js';
import { ProjectService } from './projects.js';
import { SsoService } from './sso.js';
import { usageSummary } from './usage.js';
import type { UsageSummary } from './usage.js';
import { WorkspaceDirectory } from './workspaces.js';
import type { Workspace } from './workspaces.js';

/** The workspace service, wired together on one clock. Every entitlement is decided by `entitlements`. */
export function createApp(clock: () => Date = () => new Date()) {
  const catalog = new PlanCatalog();
  const workspaces = new WorkspaceDirectory(catalog, clock);
  const entitlements = new Entitlements(workspaces, catalog, clock);
  const audit = new AuditLog(workspaces, clock, entitlements);
  const projects = new ProjectService(workspaces, entitlements, clock);
  const members = new MemberService(workspaces, entitlements, clock);
  const sso = new SsoService(workspaces, entitlements);
  const exporter = new ExportService(workspaces, entitlements, projects, members, clock);
  return {
    catalog,
    workspaces,
    entitlements,
    audit,
    projects,
    members,
    sso,
    exporter,

    /** Creates a workspace on a plan, its owner its first member. */
    createWorkspace(id: string, name: string, ownerEmail: string, planId = 'free'): Workspace {
      const owner = checkEmail(ownerEmail);
      const workspace = workspaces.create(id, name, planId);
      members.addOwner(id, owner);
      audit.record(id, owner, 'workspace.created', planId);
      return workspace;
    },

    /**
     * Moves a workspace to another plan the catalog sells. Its new limits apply to what it adds from now on; what
     * it already has is kept, even over them (README, "Entitlements").
     */
    changePlan(workspaceId: string, planId: string, actor: string): Workspace {
      const before = workspaces.get(workspaceId).planId;
      const workspace = workspaces.setPlan(workspaceId, planId);
      audit.record(workspaceId, actor, 'plan.changed', `${before} → ${planId}`);
      return workspace;
    },

    usage(workspaceId: string): UsageSummary {
      return usageSummary(workspaceId, { workspaces, entitlements, projects, members });
    },
  };
}

export type App = ReturnType<typeof createApp>;
