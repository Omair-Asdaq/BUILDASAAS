import { AppError } from './errors.js';
import type { PlanCatalog } from './plans.js';

export interface Workspace {
  id: string;
  name: string;
  planId: string;
  createdAt: string;
}

const WORKSPACE_ID = /^[a-z][a-z0-9-]{1,31}$/;
const NAME_MAX = 60;

/** Every workspace, and the plan it is on. */
export class WorkspaceDirectory {
  private readonly workspaces = new Map<string, Workspace>();

  constructor(
    private readonly catalog: PlanCatalog,
    private readonly clock: () => Date,
  ) {}

  create(id: string, name: string, planId: string): Workspace {
    if (!WORKSPACE_ID.test(id)) {
      throw new AppError('invalid_input', `not a workspace id: ${id}`);
    }
    const label = name.trim();
    if (label === '' || label.length > NAME_MAX) {
      throw new AppError('invalid_input', `a workspace name is 1 to ${String(NAME_MAX)} characters`);
    }
    this.catalog.get(planId);
    if (this.workspaces.has(id)) {
      throw new AppError('duplicate', `workspace ${id} already exists`);
    }
    const workspace: Workspace = { id, name: label, planId, createdAt: this.clock().toISOString() };
    this.workspaces.set(id, workspace);
    return { ...workspace };
  }

  get(id: string): Workspace {
    return { ...this.require(id) };
  }

  /** Moves a workspace to a plan the catalog sells. */
  setPlan(id: string, planId: string): Workspace {
    const workspace = this.require(id);
    this.catalog.get(planId);
    workspace.planId = planId;
    return { ...workspace };
  }

  /** Every workspace, by id. */
  list(): Workspace[] {
    return [...this.workspaces.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((entry) => ({ ...entry }));
  }

  private require(id: string): Workspace {
    const workspace = this.workspaces.get(id);
    if (workspace === undefined) {
      throw new AppError('not_found', `no workspace ${id}`);
    }
    return workspace;
  }
}
