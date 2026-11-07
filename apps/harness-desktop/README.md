# BUILDASAAS

BUILDASAAS is a local desktop control plane for the BUILDASAAS engine. It is an Electron application,
not a web app: the renderer has no Node access, no network connection and no filesystem access. The
main process owns the API token, starts the real API/worker stack, reads project artifacts and talks to
the API on the renderer's behalf.

It also keeps the original **Harness Lab** — the harness tree, composition probes, experience library,
benchmark results and allowlisted console — under its own navigation group.

## Run it

From the repository root:

```bash
pnpm install
pnpm app                 # Vite + Electron in development
```

For a production build and the Windows installer:

```bash
pnpm app:build           # tsc (main/preload) + Vite (renderer)
pnpm app:package         # release/BUILDASAAS Setup 0.1.0.exe + portable exe
```

The packaged app is unsigned (no code-signing certificate is configured), so Windows SmartScreen may
warn on first launch. Control-plane features start the API and worker from the repository, so run the
desktop app against a BUILDASAAS checkout with its dependencies installed.

## Prerequisites

- **Docker Desktop** for the local Postgres/Redis stack (`docker compose up -d postgres redis`).
- **Two model routes**: a coder and a reviewer, each with a base URL, model name, declared model
  family and key. The families must differ; the reviewer must be independent, so the worker will not
  start a run with a single route or a same-family reviewer.
- **An agent-path image** and at least one check command (Settings → Agent path). A generated product
  also needs its acceptance command; an unset or skipped acceptance leg is not a pass.
- The first `Start services` builds the API/worker if their `dist/` directories are missing.

The app can also run with **Manage services** off, in which case it expects Postgres and Redis at the
URLs in Settings and only starts the API and worker.

### Using Command Code

Use a Command Code **provider API key**, not a CLI login session. In **Settings → Providers & keys**:

| Field | Coder | Reviewer |
|---|---|---|
| Provider | `openai` | `openai` |
| Base URL | `https://api.commandcode.ai/provider` | `https://api.commandcode.ai/provider` |
| Model | exact id from `GET https://api.commandcode.ai/provider/v1/models` | a different exact id |
| Family | declared family, e.g. `deepseek` | a different family, e.g. `openai` |
| Key | Model API key | Review model API key (or leave blank to reuse the model key) |

The **Use Command Code endpoint** preset fills the provider and base URL for each route. Model ids
are exact; use the provider's listing or Command Code's `/model`, and make sure your plan serves the
chosen ids. The coder and reviewer must be different families — the engine refuses to treat a
same-family reviewer as independent. The chat uses the coder route and calls
`…/provider/v1/chat/completions`.

Command Code CLI sessions (`~/.commandcode/projects/<slug>/*.jsonl`) are **not** read by BUILDASAAS.
The desktop orchestrator keeps its own chat history under the app's userData; the provider key is the
only Command Code credential it uses.

Pending tool confirmations survive navigation and application restarts. Interrupted executions are
recorded as interrupted rather than replayed. Chat accepts the generic model key or the dedicated
credential for the configured provider.

Successful runs remain in their workspace until you review and promote them in Run detail. Promotion
checks resolved source, destination and backup paths, copies the complete file list, and creates a
separate backup for each overwrite attempt. Project switches do not change the workspace ownership of
queued runs: the worker receives a trusted project-root map and uses the run's recorded product ID.

## First run

1. Choose the BUILDASAAS checkout, then **Enter BUILDASAAS**.
2. Open **Settings → Providers & keys**, set the model route and key(s), and **Settings → Agent path**,
   then save.
3. Open **Projects**, choose an empty folder and create a project. The app creates
   `<project>/.buildasaas/` and ignores it from git.
4. Open **Overview**, start the local stack, then **New run**.
5. A finished run can be promoted into the project root from **Run detail**. Conflicts are listed and
   nothing is written until confirmed; replaced files are backed up under `.buildasaas/promotions/`.

## Screens

| Screen | What it does |
|---|---|
| Overview | API, worker and Docker health; active project; latest run; pending approvals; alerts; setup checklist. |
| Projects | Create/choose a folder, switch the active project, see its runs, open it, start a run. |
| Runs | Every recorded run, filtered by status, with the project and reason. |
| New run | Task, research, product or advanced stage list; validates with the same contracts as the API. |
| Run detail | Status, criticality, timeline, per-turn agent usage, plan/build/verification artifacts, selected context, approvals, promotion. |
| Approvals | Exact operations at each human gate, approve/deny with rationale, gate history. |
| Alerts | Unacknowledged/all alerts and acknowledgement. |
| Costs | Model prices, cost cap, per-run budget, measured spend from `model.usage` events. |
| Reference | Searchable API endpoint catalog, ADR decisions and live gate patterns, with copyable citations. |
| Orchestrator | Tool-driven chat over runs, artifacts, approvals, costs and the reference; mutating tools wait for confirmation. |
| Kill switch | Scoped global/product/agent switches, two-step confirmation and the audit reason. |
| Settings | Services, providers and encrypted keys, agent path, costs, policy, harness paths. |
| Harness Lab | Harness, Compose, Library, Benchmark results and Console (the original screens). |
| About | Shortcuts, privacy/safety, build information. |

## Run outputs and context

The worker writes each run's `artifacts.jsonl` beside its workspace, and the desktop app reads it:

- **plan** — typed steps, files to change, acceptance criteria, open questions and the planner's selected context;
- **build** — each attempt's files with their baseline, checks, QA result, known limitations and the coder's context;
- **verification** — the independent reviewer's verdict and findings;
- **context manifests** — every included/omitted file, why it was selected and whether it was truncated.

Criticality is a presentation aid, not policy. It is **critical** when an approval gate was raised, a
verification was rejected or not independent, a sensitive path/dependency changed, or a change is very
large; **elevated** for new files, manifests, known limitations, open questions and sizeable changes;
**routine** otherwise. The policy engine and approval inbox remain authoritative.

## Orchestrator chat

The chat is an OpenAI-compatible tool loop using the configured model. Read tools execute
automatically. Mutating tools — create a run, decide an approval, set a kill switch, acknowledge an
alert, set a budget, promote a run, start/stop services — pause for an explicit confirmation unless
the operator disables that in Settings. Keys are never sent to the model and the model cannot enter a
key; provider keys are entered only in Settings.

Reasoning models such as Beam require the provider's `reasoning_content` to be replayed with every
earlier assistant turn. BUILDASAAS stores and resends it. A conversation created before this support
cannot be repaired (the field was never kept), so start a new conversation if the provider asks for
it.

## Security model

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- A strict production CSP (`connect-src 'none'`); the renderer makes no HTTP requests. Every API call
  goes through the main process, which holds the bearer token.
- The API token is generated locally and never leaves the main process. Provider keys are encrypted
  with Electron `safeStorage` when the OS keychain is available; otherwise they live for the process
  only, never in a plaintext settings file.
- Native pickers add an allowed root; `PathGuard` resolves symlinks and refuses paths outside every
  allowed root. Project writes are confined to a registered project.
- The Harness Console is an allowlist of structured commands (`shell: false`, argv only), capped at
  2 MB. The API/worker are fixed, locally built entry points started with a controlled environment.
- No telemetry. No credentials in settings; secrets are a separate encrypted file.

## Tests and audit

```bash
pnpm --filter @buildasaas/harness-desktop typecheck
pnpm --filter @buildasaas/harness-desktop test
pnpm --filter @buildasaas/harness-desktop run audit
```

The audit runs two Electron passes: the deterministic harness fixture (39 captures) and a mock
control-plane API with a project, a run, plan/build/verification artifacts, contexts, an approval, an
alert, a kill switch and model usage (19 captures). It checks 1440×900 and 1024×700, dark theme, axe,
horizontal overflow, console errors and an approval interaction. Screenshots and the machine-readable
reports are under `audit/screens/`, `audit/report.json` and `audit/control-report.json`.

## Limits

- Local single-operator only; no multi-tenant auth, cloud deployment or auto-update.
- A real run needs a live model and Docker; the app never fakes a run or an artifact.
- The control-plane API has no aggregate spend/artifact route yet; the app sums `model.usage` events
  for the runs it lists and reads artifacts from the local project folder.
- The packaged app starts services from the repository; it does not embed Postgres/Redis or a Node
  runtime for the backend.
