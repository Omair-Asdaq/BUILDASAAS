import { AccountStore } from './accounts.js';
import { authenticate } from './auth.js';
import { ResponseCache } from './cache.js';
import { systemClock, type Clock } from './clock.js';
import { errorResponse, withHeaders, type Request, type Response } from './http.js';
import { ApiKeyStore } from './keys.js';
import { FixedWindowLimiter } from './limiter.js';
import { AccessLog, accessLine } from './logger.js';
import { Metrics } from './metrics.js';
import { Router } from './router.js';
import { registerRoutes } from './routes.js';
import { policyFor } from './tiers.js';

export interface GatewayOptions {
  readonly clock?: Clock;
  /** Register the demo routes; true unless told otherwise. */
  readonly routes?: boolean;
}

/** The pipeline: authenticate, check the account, route, serve from cache, rate-limit, handle. */
export class Gateway {
  readonly accounts = new AccountStore();
  readonly keys = new ApiKeyStore(this.accounts);
  readonly router = new Router();
  readonly limiter = new FixedWindowLimiter();
  readonly cache = new ResponseCache();
  readonly metrics = new Metrics();
  readonly log = new AccessLog();
  private readonly clock: Clock;

  constructor(options: GatewayOptions = {}) {
    this.clock = options.clock ?? systemClock;
    if (options.routes !== false) {
      registerRoutes(this.router);
    }
  }

  handle(request: Request): Response {
    const started = this.clock.now();
    const { response, accountId } = this.pipeline(request);
    this.metrics.count(response.status);
    this.log.record(accessLine(request, response, accountId, this.clock.now() - started));
    return response;
  }

  private pipeline(request: Request): { response: Response; accountId: string | null } {
    const auth = authenticate(request, this.keys);
    if ('refused' in auth) {
      return { response: auth.refused, accountId: null };
    }
    const { accountId } = auth;
    const account = this.accounts.get(accountId);
    if (account.suspended) {
      return { response: errorResponse(403, 'account_suspended'), accountId };
    }

    const match = this.router.match(request.method, request.path);
    if (match === null) {
      return { response: errorResponse(404, 'not_found'), accountId };
    }

    const policy = policyFor(account.tier);
    const now = this.clock.now();
    const cacheable = match.route.cacheable && request.method === 'GET';
    const cacheKey = ResponseCache.keyFor(accountId, request.path);
    if (cacheable) {
      const hit = this.cache.get(cacheKey, now);
      if (hit !== null) {
        this.metrics.cacheHit();
        return { response: withHeaders(hit, { 'x-cache': 'hit' }), accountId };
      }
    }

    const decision = this.limiter.take(accountId, match.route.cost, policy.requestsPerMinute, now);
    if (!decision.allowed) {
      this.metrics.rateLimited(accountId);
      return { response: errorResponse(429, 'rate_limited'), accountId };
    }

    const response = match.route.handler({ request, params: match.params, accountId });
    if (request.method !== 'GET' && response.status < 400) {
      this.cache.purgeAccount(accountId);
    }
    if (cacheable && response.status === 200) {
      this.cache.set(cacheKey, response, policy.cacheTtlMs, now);
      return { response: withHeaders(response, { 'x-cache': 'miss' }), accountId };
    }
    return { response, accountId };
  }
}
