import {
  AlertListSchema,
  ApprovalListSchema,
  ApprovalSchema,
  CreatedRunSchema,
  EventListSchema,
  GovernancePatternsSchema,
  KillSwitchListSchema,
  KillSwitchSchema,
  RunListSchema,
  RunSchema,
} from '@buildasaas/contracts';
import type {
  Alert,
  Approval,
  CreateRunBody,
  DecisionBody,
  Event,
  GovernancePatterns,
  KillSwitch,
  Run,
  RunStatus,
  SetKillSwitchBody,
} from '@buildasaas/contracts';
import type { z } from 'zod';

export class ControlApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ControlApiError';
  }
}

const TIMEOUT_MS = 20_000;

/**
 * The main process owns the API token. The renderer asks for named operations, never for a URL, a
 * method or the token itself, so it cannot turn this into an arbitrary HTTP client.
 */
export class ControlApi {
  constructor(
    private readonly token: string,
    private readonly baseUrl: string,
  ) {}

  async health(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        signal: AbortSignal.timeout(4_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async listRuns(filter: { status?: RunStatus; limit?: number } = {}): Promise<Run[]> {
    const params = new URLSearchParams();
    if (filter.status !== undefined) {
      params.set('status', filter.status);
    }
    if (filter.limit !== undefined) {
      params.set('limit', String(filter.limit));
    }
    const query = params.size === 0 ? '' : `?${params.toString()}`;
    return (await this.get(`/runs${query}`, RunListSchema)).runs;
  }

  getRun(runId: string): Promise<Run> {
    return this.get(`/runs/${encodeURIComponent(runId)}`, RunSchema);
  }

  async events(runId: string): Promise<Event[]> {
    return (await this.get(`/runs/${encodeURIComponent(runId)}/events`, EventListSchema)).events;
  }

  async approvalsForRun(runId: string): Promise<Approval[]> {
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

  governance(): Promise<GovernancePatterns> {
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
    await this.request('POST', `/alerts/${String(seq)}/ack`);
  }

  private async get<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S>> {
    return this.parse(await this.request('GET', path), schema, path);
  }

  private async send<S extends z.ZodType>(
    method: string,
    path: string,
    body: unknown,
    schema: S,
  ): Promise<z.infer<S>> {
    return this.parse(await this.request(method, path, body), schema, path);
  }

  private parse<S extends z.ZodType>(raw: unknown, schema: S, path: string): z.infer<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new ControlApiError(0, `unexpected response from ${path}`);
    }
    return parsed.data;
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ControlApiError(0, 'the control-plane API is unreachable');
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        payload !== null &&
        typeof payload === 'object' &&
        typeof (payload as { error?: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : `HTTP ${String(response.status)}`;
      throw new ControlApiError(response.status, message);
    }
    return payload;
  }
}
