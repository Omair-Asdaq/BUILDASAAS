# Architecture Diagrams — Autonomous SaaS Builder

All diagrams use Mermaid.

> **Implementation status.** The diagrams below are the *design*. Where they name Temporal as the
> control plane, the implementation that exists is **BullMQ over Redis** — ADR 0002's own documented
> fallback, which ADR 0009 builds on. Temporal remains the recorded intent, not what runs. The
> implemented run path (payload-carried request, effect ledger, failure breaker, alert sink) is drawn
> in `docs/SYSTEM-RISKS.md` and `docs/adr/0010-run-dispatch.md`.

## 1. System layers

```mermaid
flowchart TB
    subgraph Human["Human Control Plane"]
        AP[Approvals & Overrides]
        KS[Kill Switch]
        AUD[Audit]
    end

    subgraph Control["Control Plane — BullMQ (implemented)"]
        MW[Master Workflow]
    end

    subgraph Runtime["Agent Runtime"]
        AG[Role Agents]
        CR[Critic Agents]
        TR[Tool Registry]
    end

    GW[ModelGateway]
    POL[Policy Engine]
    subgraph Knowledge["Knowledge Plane"]
        PG[(Postgres + pgvector)]
        EL[[Event Log]]
        ADR[(ADRs)]
    end
    subgraph Exec["Execution"]
        SB[Sandboxes]
        PIPE[Product Pipeline]
    end
    OBS[Observability]

    Human <--> Control
    Control --> Runtime
    Runtime --> GW
    Runtime --> POL
    POL --> Human
    Runtime --> Knowledge
    Knowledge --> Exec
    Exec --> Knowledge
    Runtime --> OBS
    Control --> OBS
    POL --> AUD
```

## 2. Core lifecycle loop

```mermaid
flowchart LR
    R[Research] --> O[Opportunity]
    O --> C[Concept]
    C --> S[Spec]
    S --> A[Architecture]
    A --> B[Build]
    B --> V[Verify]
    V --> D[Deploy]
    D --> P[Operate]
    P --> I[Improve]
    I --> R
    P --> PF[Portfolio]
    PF --> R
```

## 3. Stage with gate (sequence)

```mermaid
sequenceDiagram
    participant W as Workflow
    participant A as Producer Agent
    participant C as Critic Agent
    participant P as Policy Engine
    participant H as Human
    participant M as Knowledge Plane

    W->>A: run stage
    A->>A: use tools (governed)
    A->>M: emit artifact + evidence
    W->>C: request review
    C->>M: fetch artifact + sources
    C-->>W: verdict (pass / fail + issues)
    W->>P: authorize(accept)
    alt requires approval
        P-->>W: require_approval
        W->>H: raise gate (artifacts, evidence, dissent)
        H-->>W: approve / deny / edit
    end
    P-->>W: allow
    W->>M: mark accepted + TraceLink
```

## 4. Data flow

```mermaid
flowchart LR
    SRC[Sources] --> RAW[Raw Docs]
    RAW --> REC[Records]
    REC --> PRB[Problems]
    PRB --> SIG[Signals]
    SIG --> OPP[Opportunities]
    OPP --> CON[Concepts]
    CON --> SCR[13-axis Scores]
    SCR --> SPEC[Requirements]
    SPEC --> COMP[Components]
    COMP --> CODE[Code / Repos]
    CODE --> TEST[Test Cases]
    TEST --> DEP[Deployments]
    DEP --> MET[Metrics]
    MET --> OUT[Outcomes]
    OUT --> PRB
```

## 5. Traceability backbone

```mermaid
flowchart LR
    REQ[Requirement] --> CMP[Component]
    CMP --> TST[TestCase]
    TST --> DEP[Deployment]
    DEP --> MET[Metric]
    MET --> OUT[Outcome]
```

## 6. Deployment pipeline

```mermaid
flowchart LR
    RC[Release Candidate] --> ST[Staging]
    ST --> MG[Migrations expand/contract]
    MG --> HC[Health Checks]
    HC --> CA[Canary]
    CA -->|healthy| BG[Blue-Green / Rolling]
    CA -->|unhealthy| RB[Rollback]
    BG --> MON[Monitor]
    MON -->|anomaly| RB
    MON -->|stable| DONE[Stable]
```

## 7. Policy decision

```mermaid
flowchart TD
    ACT[Side-effecting action] --> KILL{Kill switch on?}
    KILL -->|yes| DENY[DENY]
    KILL -->|no| BUD{Budget ok?}
    BUD -->|no| APPR[Require approval]
    BUD -->|yes| IRRE{Irreversible?}
    IRRE -->|yes| APPR
    IRRE -->|no| ALLOW[ALLOW]
    APPR --> HUM{Human decision}
    HUM -->|approve| ALLOW
    HUM -->|deny| DENY
```

## 8. Trust boundaries (untrusted vs privileged plane)

```mermaid
flowchart TB
    EXT[[External content: web, docs, tool output]] --> Q[Quarantined LLM]
    subgraph Untrusted["Untrusted-input plane (read-only tools)"]
        R[Researcher]
        COL[Collection]
        Q
    end
    Q -->|typed, labelled data| R
    R --> COL
    COL --> LAB[[Provenance / trust labels]]
    subgraph Privileged["Privileged plane (never sees raw external content)"]
        ARCH[Architect]
        BE[Backend]
        DO[DevOps / Deploy]
    end
    LAB -->|trusted extraction only| ARCH
    ARCH --> BE
    BE --> DO
    BE --> EGRESS[[Egress allowlist proxy]]
    DO --> EGRESS
    DO --> HUMAN{Human gate:<br/>exact operation, not summary}
    HUMAN -->|git_push / deploy| OUT[Execute]
    HUMAN -->|deny| STOP[Blocked]
```

## 9. Budget circuit breaker

```mermaid
flowchart TD
    CALL[Model / tool call] --> EST[Estimate & reserve]
    EST --> POL{Budget ok?}
    POL -->|no| TRIP[Trip breaker]
    POL -->|yes| EXEC[Execute]
    EXEC --> REC[Reconcile actuals]
    REC --> THR{Tokens / steps / errors over?}
    THR -->|yes| TRIP
    THR -->|no| CALL
    TRIP --> ACTION[pause-spend / pause-deploy / human-only]
    ACTION --> AUD[[Audit + notify]]
```

