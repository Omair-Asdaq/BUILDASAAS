export interface WebhookRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** Sends one request and returns the response's status; throws when there is no response at all. */
export interface Transport {
  send(request: WebhookRequest): number;
}

export type ScriptedAnswer = number | 'network_error';

/** A transport for tests: records every request and answers from a script. */
export class ScriptedTransport implements Transport {
  readonly requests: WebhookRequest[] = [];
  private readonly scripts = new Map<string, ScriptedAnswer[]>();

  /** The next answers from `url`, in order; after them, 200. */
  respond(url: string, ...answers: ScriptedAnswer[]): void {
    this.scripts.set(url, [...(this.scripts.get(url) ?? []), ...answers]);
  }

  send(request: WebhookRequest): number {
    this.requests.push(request);
    const answer = this.scripts.get(request.url)?.shift() ?? 200;
    if (answer === 'network_error') {
      throw new Error(`no response from ${request.url}`);
    }
    return answer;
  }
}
