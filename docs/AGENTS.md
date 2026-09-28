# Agents — Autonomous SaaS Builder

Every agent is defined by a **capability contract**: allowed tools, model tier,
input/output schema, and policy scope. Agents cannot exceed their contract; the policy
engine enforces it. Producer agents create artifacts; **critic agents** independently
review before any artifact is accepted.

Model tiers (resolved to concrete models by ModelGateway): **L** = large reasoning,
**M** = mid, **S** = small (classify/extract/format).

## 1. Roster

| Agent | Tier | Responsibility | Key tools |
|---|---|---|---|
| Orchestrator | L | Decompose goals, sequence stages, spawn specialists, reconcile conflicts | workflow API, task store |
| Researcher | L/M | Market/source research, collection, evidence packaging | web search, web fetch, browser automation |
| Analyst | M | Signal scoring, 13-axis concept scoring, filters, ranking | embeddings, trend APIs, graph store |
| Data | M/S | Normalization, clustering, analytics, metric pipelines | extractors, DB, analytics |
| Product | L/M | Concept generation, personas, JTBD, requirements, pricing | memory, spec store |
| Architect | L | System/frontend/backend/data/infra architecture, tech selection | diagrams, cost models |
| Frontend | M | UI/UX, design system, components, all UI states, a11y | codegen, browser automation |
| Backend | M | Services, APIs, authz, workers, integrations | codegen, sandbox exec, git |
| DB | M | Schema, migrations, indexes, query optimization | DB, migration tool |
| DevOps | M | Repos, CI/CD, IaC, environments, secrets, backups, scaling | git, sandbox exec, IaC |
| QA | M | Test matrix, simulated workloads, defect pipeline | sandbox exec, browser automation |
| Security | L | Threat modeling, audits, secret/PII review, security tests | scanners, policy engine |
| Data/Growth | M | Experiments, A/B tests, funnels, unit economics | analytics, experiment runner |
| Ops | M | Monitoring, incidents, auto-mitigation, runbooks | observability, alerting |
| Critic (red-team) | L | Adversarial review, failure modes, kill criteria | all read tools, evidence fetcher |

## 2. Stage → agent map

| Phase | Lead agents | Critics |
|---|---|---|
| 0 Foundations | DevOps, Backend, Security | Security |
| 1 Research | Researcher, Data, Analyst | Critic |
| 2 Concepts | Product, Analyst | Critic (red-team) |
| 3 Specification | Product, Data | Critic |
| 4 Architecture | Architect, Frontend, Backend, DB, DevOps | Security, Critic |
| 5 Implementation | Frontend, Backend, DB, DevOps | QA |
| 6 Verification | QA, Security | Security, Critic |
| 7 Deployment/Ops | DevOps, Ops | Security |
| 8 Improvement | Data/Growth, Product, Ops | Critic |

## 3. Capability contract (declarative)

```
AgentContract {
  name: string
  tier: 'L' | 'M' | 'S'
  tools: string[]              // subset of the registry
  inputSchema: JSONSchema
  outputSchema: JSONSchema
  policyScope: {
    maxSpendPerRun: number
    allowedActions: string[]   // e.g. ['read','generate','sandbox_exec']
    requiresApproval: string[] // e.g. ['git_push','deploy','use_secret']
  }
}
```

## 4. Tool registry

| Tool | Purpose | Policy notes |
|---|---|---|
| `web_search` / `web_fetch` | Research | rate-limited, ToS-respecting |
| `browser_automation` | JS pages, E2E, synthetic users | sandboxed, isolated profile |
| `sandbox_exec` | run code/tests/benchmarks/scans | resource + egress limits |
| `git` | repo init, branch, commit, push | push requires approval |
| `deploy` | staged/canary release, rollback | approval + health gate |
| `database` | migrations, queries | dry-run first, reversible |
| `notifications` | email/chat/status updates | template-governed |
| `secrets_broker` | short-lived credential leases | never returns long-lived secrets |
| `analytics` | metrics, funnels, experiments | PII-scrubbed |

## 5. Multi-agent coordination protocol

1. **Spawn** — orchestrator decomposes a stage into specialist tasks with contracts.
2. **Produce** — specialists emit artifacts conforming to `outputSchema`.
3. **Cross-check** — a different-specialist critic validates each artifact against
   requirements, evidence, and policy.
4. **Detect disagreement** — conflicting outputs are recorded as explicit conflicts
   (never silently merged).
5. **Request evidence** — the orchestrator asks critics/producers for supporting
   evidence via tools before adjudication.
6. **Reconcile** — the orchestrator selects or synthesizes a resolution, records the
   rationale as an ADR, and preserves the losing alternative.
7. **Validate before accept** — no artifact enters the knowledge plane as accepted
   until the gate passes and policy allows it.

## 6. Independence rules

- A critic must not be the producer of the artifact it reviews.
- Security-critical reviews require the Security agent, not only a general critic.
- Scoring and ranking must be reproducible: rubric version and weights are recorded.
- Any agent that generates code must have that code validated by QA in a sandbox,
  never self-certified.
