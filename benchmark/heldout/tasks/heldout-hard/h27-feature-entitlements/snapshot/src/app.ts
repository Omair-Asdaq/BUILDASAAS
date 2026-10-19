import { AuditLog } from './auditlog.js';
import { ExportService } from './exports.js';
import { MemberService, checkEmail } from './members.js';
import { PlanCatalog } from './plans.js';
import { ProjectService } from './projects.js';
import { SsoService } from './sso.js';
import { usageSummary } from './usage.js';
import type { UsageSummary } from './usage.js';
import { WorkspaceDirectory } from './workspaces.js';
import type { Workspace } from './workspaces.js';

/** The workspace service, wired together on one clock. */
export function createApp(clock: () => Date = () => new Date()) {
  const catalog = new PlanCatalog();
  const workspaces = new WorkspaceDirectory(catalog, clock);
  const audit = new AuditLog(workspaces, clock);
  const projects = new ProjectService(workspaces, catalog, clock);
  const members = new MemberService(workspaces, catalog, clock);
  const sso = new SsoService(workspaces, catalog);
  const exporter = new ExportService(workspaces, projects, members, clock);
  return {
    catalog,
    workspaces,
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

    /** Moves a workspace to another plan the catalog sells. */
    changePlan(workspaceId: string, planId: string, actor: string): Workspace {
      const before = workspaces.get(workspaceId).planId;
      const workspace = workspaces.setPlan(workspaceId, planId);
      audit.record(workspaceId, actor, 'plan.changed', `${before} → ${planId}`);
      return workspace;
    },

    usage(workspaceId: string): UsageSummary {
      return usageSummary(workspaceId, { workspaces, catalog, projects, members });
    },
  };
}

export type App = ReturnType<typeof createApp>;
