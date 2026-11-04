# Bounded Beam gateway probe — 2026-11-04

At code commit `1d57535`, Windows / Node 24.15.0, in the repository root, the following command was run once outside the network sandbox after an unauthenticated model-list request returned HTTP 200. The key file was read into memory and its contents were never printed. The provider lists `reflection/beam:free` at zero input and output price while capacity lasts: <https://commandcode.ai/models/beam-free>. Pricing is provider-supplied and may change; the configured rate and output are not a bill.

```powershell
$probeSource = @'
import { readFileSync } from 'node:fs';
import { DefaultModelGateway, OpenAiAdapter, ProviderCostCaps, guardedTransport, routeKey } from './packages/model-gateway/dist/index.js';
const key = readFileSync('C:/Users/abort/Desktop/projectts/AI SAAS BUILDER/apikeycommandcode', 'utf8').trim();
const model = 'reflection/beam:free';
const adapter = new OpenAiAdapter({ apiKey: key, baseUrl: 'https://api.commandcode.ai/provider', transport: guardedTransport({ timeoutMs: 30000 }) });
const gateway = new DefaultModelGateway({ providers: { openai: adapter }, routes: { M: [{ provider: 'openai', model }] }, pricing: [{ provider: 'openai', model, inputPerMillion: 0, outputPerMillion: 0 }], providerCaps: new ProviderCostCaps({ [routeKey('openai', model)]: 0 }), retry: { maxAttempts: 1, baseDelayMs: 0 } });
try { const reply = await gateway.complete({ tier: 'M', prompt: 'Reply with the single word OK.', maxTokens: 128, temperature: 0 }); console.log(JSON.stringify({ status: 'completed', provider: reply.provider, model: reply.model, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, finishReason: reply.finishReason, answerIsOK: reply.text.trim() === 'OK', estimatedUsd: reply.costUsd, cached: reply.cached })); } catch (error) { const message = String(error?.message ?? ''); console.log(JSON.stringify({ status: 'failed', errorType: error?.constructor?.name ?? 'unknown', httpStatus: message.match(/\b(?:4\d\d|5\d\d)\b/)?.[0] ?? null, networkFailure: /fetch failed|socket|connect|timeout/i.test(message) })); process.exitCode = 1; }
'@; node --input-type=module -e $probeSource
```

**Result:** exit code 0; tool-reported wall time 5.36 seconds. Output:

```json
{"status":"completed","provider":"openai","model":"reflection/beam:free","tokensIn":53,"tokensOut":28,"finishReason":"stop","answerIsOK":true,"estimatedUsd":0,"cached":false}
```

This exercises the built gateway, default guarded transport and OpenAI-compatible adapter against a real provider. It does not start the API, queue, worker, database or sandbox, does not generate code, and is not evidence of an end-to-end run or repeated reliability. No durable reservation store was supplied. The single in-process zero-cost cap uses a configured price and cannot prove the provider's invoice.

An earlier attempt of the same request inside the restricted shell exited 1 with `AllProvidersFailedError` and unknown provider usage. Its exact reason was not captured. A separate public endpoint connectivity check failed inside that shell; a Node GET outside it returned HTTP 200. This suggests a sandbox network restriction but does not establish whether the earlier model attempt reached the provider. That attempt is not counted as a successful response or as known zero usage.
