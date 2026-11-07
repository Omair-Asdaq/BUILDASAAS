import type {
  Alert,
  Approval,
  DecisionBody,
  Event,
  GovernancePatterns,
  KillSwitch,
  Run,
  RunStatus,
  SetKillSwitchBody,
} from '@buildasaas/contracts';

import type { ControlCreateRunInput, ProjectRun } from '../shared/ipc.js';
import { ControlApi, ControlApiError } from './control-api.js';
import type { ProjectStore } from './projects.js';
import type { SecretStore } from './secrets.js';
import type { SettingsStore } from './settings.js';

/**
 * The renderer-facing control-plane service. It owns the API token through SecretStore and records a
 * created run in its project, so the runs list and the project history agree.
 */
export class ControlService {
  constructor(
    private readonly settings: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly projects: ProjectStore,
  ) {}

  private api(): ControlApi {
    const control = this.settings.get().control;
    const host =
      control.apiHost === '0.0.0.0' || control.apiHost === '::' ? '127.0.0.1' : control.apiHost;
    const token = this.secrets.get('apiToken');
    if (token === null) {
      throw new ControlApiError(0, 'the local API token has not been generated yet');
    }
    return new ControlApi(token, `http://${host}:${String(control.apiPort)}/api`);
  }

  async health(): Promise<boolean> {
    try {
      return await this.api().health();
    } catch {
      return false;
    }
  }

  async listRuns(filter: { status?: RunStatus; limit?: number } = {}): Promise<Run[]> {
    const runs = await this.api().listRuns(filter);
    for (const run of runs) {
      this.syncRun(run);
    }
    return runs;
  }

  async getRun(runId: string): Promise<Run> {
    const run = await this.api().getRun(runId);
    this.syncRun(run);
    return run;
  }

  events(runId: string): Promise<Event[]> {
    return this.api().events(runId);
  }

  approvalsForRun(runId: string): Promise<Approval[]> {
    return this.api().approvalsForRun(runId);
  }

  async createRun(input: ControlCreateRunInput): Promise<{ runId: string; projectRun: ProjectRun }> {
    const project = this.projects.get(input.projectId);
    if (input.body.productId !== undefined && input.body.productId !== project.id) {
      throw new Error(
        `run productId '${input.body.productId}' does not match project '${project.id}'`,
      );
    }
    const body = {
      ...input.body,
      productId: project.id,
    };
    const runId = await this.api().createRun(body);
    const projectRun: ProjectRun = {
      runId,
      projectId: project.id,
      mode: input.mode,
      spec: input.spec,
      createdAt: new Date().toISOString(),
      status: 'pending',
      criticality: null,
      promotedAt: null,
    };
    this.projects.addRun(projectRun);
    return { runId, projectRun };
  }

  pendingApprovals(): Promise<Approval[]> {
    return this.api().pendingApprovals();
  }

  decide(approvalId: string, body: DecisionBody): Promise<Approval> {
    return this.api().decide(approvalId, body);
  }

  governance(): Promise<GovernancePatterns> {
    return this.api().governance();
  }

  killSwitches(): Promise<KillSwitch[]> {
    return this.api().killSwitches();
  }

  setKillSwitch(body: SetKillSwitchBody): Promise<KillSwitch> {
    return this.api().setKillSwitch(body);
  }

  alerts(filter: { unacked?: boolean } = {}): Promise<Alert[]> {
    return this.api().alerts(filter);
  }

  ackAlert(seq: number): Promise<void> {
    return this.api().ackAlert(seq);
  }

  private syncRun(run: Run): void {
    for (const project of this.projects.list()) {
      const stored = this.projects.runs(project.id).find((entry) => entry.runId === run.runId);
      if (stored !== undefined) {
        this.projects.updateRun(project.id, run.runId, { status: run.status });
        return;
      }
    }
  }
}
