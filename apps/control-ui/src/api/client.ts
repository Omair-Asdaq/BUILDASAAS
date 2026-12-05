import {
  AlertListSchema,
  ApprovalListSchema,
  ApprovalSchema,
  CreatedRunSchema,
  DeploymentListSchema,
  DeploymentSchema,
  DeployedRunSchema,
  GovernancePatternsSchema,
  ErrorSchema,
  EventListSchema,
  KillSwitchListSchema,
  KillSwitchSchema,
  KnowledgeListSchema,
  ProjectListSchema,
  RunListSchema,
  RunSchema,
  SettingsSchema,
  SystemHealthSchema,
} from '@buildasaas/contracts';
import type {
  Alert,
  Approval,
  CreateRunBody,
  DecisionBody,
  DeployBody,
  Deployment,
  Event,
  GovernancePatterns,
  KillSwitch,
  KnowledgeItemView,
  ProjectSummary,
  Run,
  RunStatus,
  SetKillSwitchBody,
  Settings,
  SystemHealth,
} from '@buildasaas/contracts';
import type { z } from 'zod';

/** An HTTP answer that was not a success. `status` 0 means the request never reached the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Everything the screens can ask of the control plane. Declared here, by the UI; `HttpClient` is the
 * real implementation and the tests pass a fake, so no screen reaches for `fetch` itself.
 */
export interface ControlPlaneClient {
  health(): Promise<boolean>;
  listRuns(filter?: { status?: RunStatus }): Promise<Run[]>;
  getRun(runId: string): Promise<Run>;
  runEvents(runId: string): Promise<Event[]>;
  runApprovals(runId: string): Promise<Approval[]>;
  createRun(body: CreateRunBody): Promise<string>;
  pendingApprovals(): Promise<Approval[]>;
  decide(approvalId: string, body: DecisionBody): Promise<Approval>;
  /** Each gate's decision history - analysis for a human, never a change to a gate. */
  governancePatterns(): Promise<GovernancePatterns>;
  killSwitches(): Promise<KillSwitch[]>;
  setKillSwitch(body: SetKillSwitchBody): Promise<KillSwitch>;
  alerts(filter?: { unacked?: boolean }): Promise<Alert[]>;
  ackAlert(seq: number): Promise<void>;
  /** Projects as the API derives them from runs — there is no project record to create or edit. */
  projects(): Promise<ProjectSummary[]>;
  /** Stored knowledge: the shared layers, plus one project's own when named. */
  knowledge(projectId?: string): Promise<KnowledgeItemView[]>;
  /** The measured aggregate behind the status pill and the System Health page. */
  systemHealth(): Promise<SystemHealth>;
  /** The effective non-secret configuration. A key is never part of it. */
  settings(): Promise<Settings>;
  /** The URL an `EventSource` connects to; it carries the token because EventSource sends no headers. */
  streamUrl(): string;
  /**
   * What a run has deployed. The console's Deployment card reads this, and the record's own `state` —
   * `blocked`, `rejected`, `succeeded` — is what the card shows. `ApiError` 404 means this API has no
   * deployment wiring (the containerised stack), which the card reports rather than treating as "none".
   */
  deployments(runId: string): Promise<Deployment[]>;
  /**
   * What a **product** has deployed, newest first. This is what the Deployment card and the Projects row
   * read: a deployment belongs to the product, and a console deploy starts its own release run, so reading
   * by run would show "not deployed" on the run whose product is live.
   */
  projectDeployments(productId: string): Promise<Deployment[]>;
  /** One deployment, by id. */
  deployment(id: string): Promise<Deployment>;
  /**
   * Request a deploy of what `runId` built. Returns the id of the run that will perform it: this starts a
   * release run, it does not deploy synchronously, and it never approves anything.
   */
  deploy(runId: string, body: DeployBody): Promise<{ runId: string; sourceRunId: string; productId: string }>;
}

export class HttpClient implements ControlPlaneClient {
  constructor(
    private readonly token: string,
    private readonly base = '/api',
  ) {}

  health(): Promise<boolean> {
    return fetch(`${this.base}/health`).then(
      (response) => response.ok,
      () => false,
    );
  }

  async listRuns(filter: { status?: RunStatus } = {}): Promise<Run[]> {
    const query = filter.status === undefined ? '' : `?status=${encodeURIComponent(filter.status)}`;
    return (await this.get(`/runs${query}`, RunListSchema)).runs;
  }

  getRun(runId: string): Promise<Run> {
    return this.get(`/runs/${encodeURIComponent(runId)}`, RunSchema);
  }

  async runEvents(runId: string): Promise<Event[]> {
    return (await this.get(`/runs/${encodeURIComponent(runId)}/events`, EventListSchema)).events;
  }

  async runApprovals(runId: string): Promise<Approval[]> {
    return (await this.get(`/runs/${encodeURIComponent(runId)}/approvals`, ApprovalListSchema)).approvals;
  }

  async createRun(body: CreateRunBody): Promise<string> {
    return (await this.send('POST', '/runs', body, CreatedRunSchema)).runId;
  }

  async pendingApprovals(): Promise<Approval[]> {
    return (await this.get('/approvals', ApprovalListSchema)).approvals;
  }

  decide(approvalId: string, body: DecisionBody): Promise<Approval> {
    return this.send('POST', `/approvals/${encodeURIComponent(approvalId)}/decision`, body, ApprovalSchema);
  }

  governancePatterns(): Promise<GovernancePatterns> {
    return this.get('/governance/patterns', GovernancePatternsSchema);
  }

  async killSwitches(): Promise<KillSwitch[]> {
    return (await this.get('/kill-switch', KillSwitchListSchema)).switches;
  }

  setKillSwitch(body: SetKillSwitchBody): Promise<KillSwitch> {
    return this.send('PUT', '/kill-switch', body, KillSwitchSchema);
  }

  async alerts(filter: { unacked?: boolean } = {}): Promise<Alert[]> {
    return (await this.get(`/alerts${filter.unacked === true ? '?unacked=true' : ''}`, AlertListSchema)).alerts;
  }

  async ackAlert(seq: number): Promise<void> {
    await this.request('POST', `/alerts/${seq}/ack`);
  }

  async projects(): Promise<ProjectSummary[]> {
    return (await this.get('/projects', ProjectListSchema)).projects;
  }

  async knowledge(projectId?: string): Promise<KnowledgeItemView[]> {
    const query =
      projectId === undefined ? '' : `?projectId=${encodeURIComponent(projectId)}`;
    return (await this.get(`/knowledge${query}`, KnowledgeListSchema)).items;
  }

  systemHealth(): Promise<SystemHealth> {
    return this.get('/system/health', SystemHealthSchema);
  }

  settings(): Promise<Settings> {
    return this.get('/settings', SettingsSchema);
  }

  streamUrl(): string {
    return `${this.base}/stream?token=${encodeURIComponent(this.token)}`;
  }

  async deployments(runId: string): Promise<Deployment[]> {
    return (await this.get(`/runs/${encodeURIComponent(runId)}/deployments`, DeploymentListSchema))
      .deployments;
  }

  deployment(id: string): Promise<Deployment> {
    return this.get(`/deployments/${encodeURIComponent(id)}`, DeploymentSchema);
  }

  async projectDeployments(productId: string): Promise<Deployment[]> {
    return (
      await this.get(`/projects/${encodeURIComponent(productId)}/deployments`, DeploymentListSchema)
    ).deployments;
  }

  async deploy(
    runId: string,
    body: DeployBody,
  ): Promise<{ runId: string; sourceRunId: string; productId: string }> {
    return this.send(
      'POST',
      `/runs/${encodeURIComponent(runId)}/deploy`,
      body,
      DeployedRunSchema,
    );
  }

  private async get<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S>> {
    return this.parse(await this.request('GET', path), schema, path);
  }

  private async send<S extends z.ZodType>(method: string, path: string, body: unknown, schema: S): Promise<z.infer<S>> {
    return this.parse(await this.request(method, path, body), schema, path);
  }

  private parse<S extends z.ZodType>(raw: unknown, schema: S, path: string): z.infer<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      // A response that does not match the contract is a defect, not data to render.
      throw new ApiError(0, `unexpected response from ${path}`);
    }
    return parsed.data;
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(0, 'the control-plane API is unreachable');
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = ErrorSchema.safeParse(payload);
      throw new ApiError(response.status, error.success ? error.data.error : `HTTP ${response.status}`);
    }
    return payload;
  }
}
