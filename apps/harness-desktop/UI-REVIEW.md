# BUILDASAAS — UI/UX audit

**Audited build:** `@buildasaas/harness-desktop` 0.1.0, product **BUILDASAAS**, Electron 45.0.0,
Chromium 156, on Windows
**Audit date:** 2026-10-26; follow-up audit 2026-10-28
**Method:** two Playwright `_electron` passes with injected axe-core:
1. the deterministic harness fixture — 39 captures at 1440×900/1024×700, dark theme, 200% zoom,
   keyboard/palette/dialog/compose/CLI interactions;
2. a mock control-plane API — 19 captures of the new control plane, with a real project, run,
   plan/build/verification artifacts, per-turn contexts, a pending approval, an alert, a kill switch,
   model usage and an approve interaction.

Both passes assert no page-level horizontal overflow, no console/page errors and no axe violations.
The packaged `release/win-unpacked/BUILDASAAS.exe` was launched separately; its onboarding rendered
"BUILDASAAS" / "Build a SaaS, watch every step."

**2026-10-28 follow-up**

The desktop review findings were addressed and the dashboard/chat layouts improved. The refreshed
Electron audit generated 59 captures with zero axe violations, console/page errors or page-level
horizontal overflows. Accessibility violations now fail the audit. The navigation was regrouped
(Control / Governance / Orchestrator / Harness lab / Help / System), page headers were reduced, the
service pill gained real Docker/API/worker controls, and Overview's setup state became a compact
checklist. The chat now has local multi-conversation sessions, sanitized Markdown, navigable citations,
a tool timeline with lazy raw JSON, cancel/retry states, optimistic echo, a sticky composer and a
seeded control-audit transcript. `pnpm app:package` rebuilt the installer and portable exe after the
changes; live Docker/model execution remains unverified. The desktop suite is 94 tests (39 renderer +
55 main). Autonomous research source discovery (DuckDuckGo/API search, frozen discovery, Sources tab)
is covered by research/worker/renderer tests; the live DuckDuckGo query was checked separately. A full
live research run through Postgres/worker/model extraction remains **unscored**.

**Evidence files (original 2026-10-26 audit; current checks are recorded in `../../PROGRESS.md`)**

- `audit/report.json` — harness pass: raw axe/console/layout evidence and interaction log.
- `audit/control-report.json` — control-plane pass: mock API, artifacts/context and approval decision.
- `audit/screens/` — 59 captures, including `control-*`, `control-run-artifacts`,
  `control-run-context`, `control-run-agent-turns` and `control-run-approvals`.
- `electron/*.test.ts` — 21 main-process tests (path guard, settings, command allowlist, run parser,
  starter/compose).
- `src/test/`, `src/screens/control/*.test.tsx` — 29 desktop tests (onboarding, control screens,
  project promotion, artifacts/context, reference, settings validation, compose, dialog focus).
- `pnpm verify` — repo-wide gate: 51/51 tasks successful.

**What was not tested and is marked accordingly**

- No NVDA/VoiceOver pass. Axe checks static semantics, not announcements; question 70 is **unscored**.
- No touch hardware. This is a desktop app; touch-target question 69 is **N/A**.
- The renderer still makes no network requests; network-failure question 48 is **N/A**.
- **No live end-to-end control-plane run.** Docker is installed but its engine was not running, and no
  live model key was used. The control-plane screens were verified against a mock API, the API/worker
  build, the runtime/worker suites and the packaged renderer — not against Postgres/Redis plus a live
  provider. Live-run questions are therefore **unscored**, not passed.
- No screen-reader pass on the chat tool-confirmation flow or the new artifact tabs.

---

## 1. Executive summary

BUILDASAAS reads as one coherent desktop product: the control-plane shell (Overview, Projects, Runs,
Approvals, Alerts, Costs, Reference, Chat, Kill switch, Settings) and the retained Harness Lab share
the same restrained design system. The light and dark themes passed axe with zero violations; 59
captures across the two passes show no page-level horizontal overflow and no console errors. The
strongest parts are the grouped navigation, the setup checklist that names exactly what is stopped,
the run-detail tabs (timeline, agent turns, artifacts, context, approvals), the explicit criticality
reasons, the searchable endpoint/ADR reference with citations, and the chat's confirmation step for
mutating tools.

The audit found **no critical visual or accessibility defect** in the implemented scope. The most
serious issues are now verification and operational, not appearance:

- **The live path is unverified.** The app can start the real API/worker and Docker/Postgres/Redis, but
  the Docker engine was off and no live model key was used. Starting a run, waiting for a worker,
  approving a real gate and reading real artifacts has not been proven end-to-end on this machine.
  The service manager reports the Docker engine state instead of pretending the stack is up.
- **No assistive-technology pass.** Landmarks, labels, headings, live regions and the chat log are
  present and axe is clean, but announcement behaviour with a real screen reader was not verified.
- **Keys are session-only when the OS keychain is unavailable.** `safeStorage` is used when available;
  otherwise keys live for the process rather than being written in plaintext. This is a deliberate
  trade-off, but it must be documented to the operator.
- **Project history is app-local.** A run created outside the desktop app, or a run whose `productId`
  is not a registered project, has no readable local artifacts in this UI.
- **Spend is a client-side window.** Costs are summed from `model.usage` events for the runs currently
  listed; there is no server-side aggregate route.
- **The sidebar scrolls at 1024×700.** Settings remains reachable through the footer and the topbar
  service pill, but the System group is below the fold at that height.

**Readiness:** the control plane is built and its UI is verified against deterministic fixtures. It
should not be described as live-end-to-end verified or screen-reader-verified until those passes are
run.

### Control-plane addendum

The 160-question scorecard in §2 is the original harness-lab score. The control-plane expansion was
audited against the same categories in a separate pass; it is **not folded into those totals**, which
would require re-asking all 160 questions with live data. The addendum evidence is the second audit
report and the 19 control-plane captures; the control-plane-specific findings are P1/P2/P3 in §8. No
control-plane screen failed axe or horizontal overflow.

The control-plane pass exercised: service/setup states; project creation with a native folder; run
list and run detail; the Overview/Criticality tabs; plan/build/verification artifacts; context
manifests; per-turn usage; approvals; alerts; costs; the reference; the chat setup state; the kill
switch; and Settings. It also approved a pending mock approval and asserted the result.

---

## 2. Scorecard

**Scope note:** this 160-question scorecard is the original harness-lab audit. The BUILDASAAS
control-plane expansion is covered by the addendum evidence in §1 and is **not folded into these
totals**; re-asking all 160 questions against live data remains a verification gap (P1). The scores
below are therefore a conservative baseline for the retained Harness Lab, not a claim that the new
control-plane screens were scored by the same 160 questions.

Scores are 1–5 per the supplied rubric. Positive points are better when higher; negative points are
better when lower. N/A and unscored questions are excluded from the percentages.

| Category | Positive | Negative | Scored | Unscored | N/A |
|---|---:|---:|---:|---:|---:|
| 1. Visual design and hierarchy | **94.0%** | **30.0%** | 10 | 0 | 0 |
| 2. Navigation and information architecture | **98.0%** | **26.0%** | 10 | 0 | 0 |
| 3. Interaction and usability | **94.0%** | **30.0%** | 10 | 0 | 0 |
| 4. Workflow and task efficiency | **90.0%** | **30.0%** | 10 | 0 | 0 |
| 5. Feedback, errors, and recovery | **91.1%** | **31.1%** | 9 | 0 | 1 |
| 6. Responsiveness and layout | **90.0%** | **30.0%** | 10 | 0 | 0 |
| 7. Accessibility and inclusive design | **95.0%** | **22.5%** | 8 | 1 | 1 |
| 8. Reliability, performance, and polish | **94.0%** | **26.0%** | 10 | 0 | 0 |
| **Overall** | **93.2%** | **28.3%** | **77** | **1** | **2** |

The positive percentage is 359 / (77 × 5) = 93.2%. The negative percentage is 109 / (77 × 5) =
28.3%; a lower negative score is better. The one unscored question is 7.70 (screen-reader status
announcements). The two N/A questions are 5.48 (network failures) and 7.69 (touch targets).

---

## 3. Category detail

### 3.1 Visual design and hierarchy

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 1 | Is the primary purpose immediately obvious? | 5 | Every screen has an eyebrow, `h1`, and one-sentence purpose. Onboarding `h1` and shell headings are visible in `onboarding-1440x900.png` and `overview-1440x900.png`. |
| 2 | Can users identify the most important action in a few seconds? | 4 | Primary action is top-right on every screen (Run self-test, Compose, Run, Save). Compose has Preview and Compose with close visual weight; both are labelled. |
| 3 | Is visual hierarchy consistent across screens? | 5 | The same `Page` header, card, section and table patterns repeat across all eight screens. |
| 4 | Are font sizes, weights and line heights appropriate? | 5 | 14 px body, 24/16/13 headings, 1.5 line height; no clipping in the 21 captures. |
| 5 | Is the color palette cohesive and restrained? | 5 | One indigo accent; teal/ok/warn/danger only carry status. Light and dark token sets are both coherent (`overview-dark-1440x900.png`). |
| 6 | Is text contrast sufficient? | 5 | axe `color-contrast`: **0 violations** across all 21 captures, including dark. |
| 7 | Are spacing and alignment consistent? | 4 | 8/16/24 spacing is consistent; the Settings “Repository” card has noticeable empty height and health-card text wraps. |
| 8 | Do cards, panels, dialogs and containers have consistent styling? | 5 | Shared radius, border, surface, shadow and padding; dialogs and toasts use the same tokens. |
| 9 | Are icons consistent and recognizable? | 4 | One inline stroke set at 13–20 px; a few metaphors (wand, layers) rely on their adjacent labels. |
| 10 | Does the interface look intentionally designed? | 5 | The shell, density, typography and status system read as one product, not assembled widgets. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 1 | Visually inconsistent across screens? | 1 | No cross-screen inconsistency found. |
| 2 | Hard to identify the primary action? | 2 | Compose shows two competing actions; both are labelled and one is filled. |
| 3 | Too many colors, fonts or styles? | 1 | One sans family, one mono family, one accent. |
| 4 | Weak or confusing hierarchy? | 2 | Observability and Settings are dense; hierarchy still works, but secondary cards compete. |
| 5 | Important text too small? | 1 | Smallest 10.5–11.5 px text is metadata; content is 13–14 px. |
| 6 | Insufficient contrast? | 1 | axe 0. |
| 7 | Inconsistent spacing/alignment? | 2 | Settings card height and health-card wrapping are the visible exceptions. |
| 8 | Components look like different applications? | 1 | Shared component vocabulary. |
| 9 | Ambiguous or inconsistent icons? | 2 | Wand/layers/refresh metaphors benefit from labels; labels are present. |
| 10 | Unfinished, generic or careless? | 2 | A few empty areas, but the finish is deliberate. |

### 3.2 Navigation and information architecture

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 11 | Can users understand where they are? | 5 | Sidebar active pill, `aria-current`, breadcrumb in the topbar. |
| 12 | Reach important features without excessive navigation? | 5 | Persistent sidebar plus the `Ctrl/Cmd+K` palette; every screen is one action away. |
| 13 | Are navigation labels specific? | 5 | Overview, Harness, Compose, Library, Observability, Console, Settings. |
| 14 | Are related features grouped logically? | 5 | Harness/Compose/Library form one authoring group; Observability/Console form the measurement group. |
| 15 | Can users return to previous screens/states easily? | 4 | Sidebar/palette; there is no explicit back button, and unsaved form state depends on the screen (Compose now restores its draft). |
| 16 | Is navigation consistent? | 5 | Same shell and active treatment everywhere. |
| 17 | Are active/selected items clear? | 5 | Filled accent pill plus bold label; run/file/entry lists use a bordered active row. |
| 18 | Can secondary features be discovered? | 5 | Palette, About, Settings, footer shortcuts; the palette exposes all screens and actions. |
| 19 | Are destructive/admin actions separated? | 5 | Settings is its own screen; compose overwrite lives in a confirmation dialog, not the toolbar. |
| 20 | Avoid unnecessary navigation levels? | 5 | Flat five-level sidebar, no nested menus. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 11 | Hard to understand current location? | 1 | Breadcrumb plus active pill. |
| 12 | Excessive clicks to important features? | 2 | Path pickers and compose steps add clicks; the palette and remembered paths reduce them. |
| 13 | Vague or misleading labels? | 1 | Labels are concrete. |
| 14 | Related features scattered? | 1 | Grouped as above. |
| 15 | Hard to return to a previous state? | 2 | No explicit back affordance; draft restore covers Compose, not every filter. |
| 16 | Navigation inconsistent? | 1 | Same shell. |
| 17 | Active items hard to distinguish? | 1 | Strong active state. |
| 18 | Useful features hidden? | 2 | The compose input shape and Console argument requirements require reading hints; the palette improves discovery. |
| 19 | Destructive actions near routine ones? | 1 | Overwrite is confirmed; there are no delete actions. |
| 20 | Unnecessary levels/menus? | 1 | Flat structure. |

### 3.3 Interaction and usability

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 21 | Do buttons communicate their action? | 5 | Verb labels (Run, Stop, Revalidate, Compose, Show 300 more). |
| 22 | Are clickable elements distinguishable? | 5 | Buttons, links and tabs have distinct surfaces; table rows are not clickable, only their Open button. |
| 23 | Do interactions respond promptly? | 5 | Local IPC; the audit completed 21 captures and seven interaction checks without a lag failure. |
| 24 | Are hover/focus/pressed/selected/disabled states implemented? | 5 | CSS defines all five; disabled and loading states are visible in the Console capture. |
| 25 | Can users tell an action succeeded? | 5 | Toasts, exit-code chips, compose “Written” counts, settings save confirmation. |
| 26 | Are loading states shown? | 5 | Skeletons, button spinners, `aria-busy`, streamed command output. |
| 27 | Are forms in a logical order? | 5 | Compose is Base → Probes → Output; Settings groups repository, paths, appearance. |
| 28 | Are inputs validated at appropriate times? | 4 | Paths are picker-only; compose reports missing choices on submit; JSON parse errors are named. Inline validation is not used. |
| 29 | Is entered data preserved when validation fails? | 5 | Compose state remains after an error; the draft survives unmount. Library task fields and Settings form likewise remain. |
| 30 | Can users undo or recover from mistakes? | 3 | Overwrite and starter writes are confirmed; there is no undo/backup after a confirmed overwrite. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 21 | Unclear buttons/controls? | 1 | All controls are verbs or labelled icons. |
| 22 | Static looks clickable / clickable looks static? | 1 | No false affordances; the record Open button is the only row action. |
| 23 | Sluggish or unresponsive? | 1 | Local; no audit latency failure. |
| 24 | Missing or misleading states? | 2 | Some dense secondary areas rely on default states; no misleading state observed. |
| 25 | Actions without knowing success? | 2 | CLI success is visible in the log/exit chip; it is less prominent than a toast. |
| 26 | No loading feedback? | 1 | Skeletons/spinners/streaming. |
| 27 | Illogical form order? | 1 | Step order matches the task. |
| 28 | Validation too late/confusing? | 2 | Compose errors arrive on submit; messages name the missing choice. |
| 29 | Invalid input loses prior data? | 1 | State is retained. |
| 30 | Cannot undo avoidable mistakes? | 3 | Confirmed overwrite has no backup/undo. |

### 3.4 Workflow and task efficiency

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 31 | Main task without unnecessary steps? | 4 | Harness: choose folder → inspect; Compose: three explicit steps → preview → compose. The path pickers are a deliberate security boundary. |
| 32 | Common workflows optimized for frequent users? | 4 | Persisted paths, base-harness default, palette, session history, live refresh. No one-click rerun from history. |
| 33 | Sensible defaults provided? | 4 | Theme follows system; results default to `benchmark/.out`; base harness defaults to the remembered folder. Output folder is not remembered. |
| 34 | Avoid asking for known information? | 5 | Repository, harness, results and library paths persist; task defaults exist in Library. |
| 35 | Related actions near the content they affect? | 4 | Harness actions in the page header; record Open in the table; Library task preview is lower on the page. |
| 36 | Primary/secondary/destructive actions distinguishable? | 5 | Filled primary, outlined secondary, red destructive, ghost utility. |
| 37 | Repetitive operations streamlined? | 4 | Palette, defaults, history metadata, pagination. History is not directly reusable. |
| 38 | Prerequisites communicated before starting? | 5 | Compose stepper and warnings; missing CLI warning; harness empty state explains the eight components. |
| 39 | Multi-step progress clear? | 5 | The stepper shows done/active/todo; only one step is active at a time after the fix. |
| 40 | Can users safely leave and resume an incomplete workflow? | 5 | Compose draft persists in `sessionStorage` across navigation and reload; verified by a renderer test. Closing the app still clears it (P2). |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 31 | Unnecessary steps in the main task? | 2 | Native pickers and a three-step compose form are required for safety; not wasteful. |
| 32 | Inconvenient frequent workflows? | 2 | No rerun-from-history; output path re-picked each time. |
| 33 | Missing sensible defaults? | 2 | Output path and task description could be remembered. |
| 34 | Requests information it already knows? | 1 | Paths and defaults persist. |
| 35 | Relevant actions separated from content? | 2 | Library selection is below the entry detail; Compose output is a separate card. |
| 36 | Primary/secondary difficult to distinguish? | 1 | Clear button hierarchy. |
| 37 | Repetitive manual work? | 2 | History does not restore args. |
| 38 | Prerequisites revealed late? | 1 | Stepper and warnings are upfront. |
| 39 | Progress/remaining steps unclear? | 1 | Fixed stepper. |
| 40 | Lose unfinished work? | 1 | Draft restore; only app close loses it. |

### 3.5 Feedback, errors, and recovery

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 41 | Errors explained in understandable language? | 4 | “Choose an output folder”, “The base harness does not validate…”, “This result folder could not be read.” CLI stderr remains raw by design. |
| 42 | Do errors explain how to resolve? | 4 | Compose names the missing choice; repo errors name the required folders; CLI errors are raw output plus the failing command. |
| 43 | Are successes confirmed? | 5 | Toasts, exit chips, written counts, settings save. |
| 44 | Are warnings proportionate? | 5 | Slow-command warnings, overwrite warning, missing-CLI warning; no warning noise on routine actions. |
| 45 | Are destructive actions protected? | 5 | Compose overwrite lists exact entries; starter harness refuses a non-empty folder; no delete action. |
| 46 | Loading/success/failure/idle distinguishable? | 5 | Skeleton, spinner, exit chip, idle empty state, error panel. |
| 47 | Empty states informative and actionable? | 5 | Overview, Harness, Compose, Library, Observability, Console, Settings all have a next action. |
| 48 | Network failures handled? | **N/A** | The renderer has no network access; this question does not apply. |
| 49 | Duplicate submissions prevented? | 5 | Console Run disables while active; the audit clicked twice and one run started; mutations use loading states. |
| 50 | Recover from interrupted/failed operations without losing work? | 3 | Compose writes only after validation and confirmation; CLI Stop says the work is incomplete. No backup/undo after a confirmed write. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 41 | Vague/technical errors? | 2 | CLI stderr is technical; it is the actual command output, not a paraphrase. |
| 42 | Errors do not explain a fix? | 2 | Most do; raw CLI failures are the exception. |
| 43 | Success without confirmation? | 2 | CLI success is in the log; toast/confirmation is stronger for mutations. |
| 44 | Missing/intrusive warnings? | 1 | Warnings are scoped. |
| 45 | Accidental destructive actions? | 1 | Confirmation dialogs and picker-only paths. |
| 46 | Confused loading/success/failure/idle states? | 1 | Distinct treatments. |
| 47 | Empty states leave users unsure? | 1 | Each names the next action. |
| 48 | Network failure breaks the UI? | **N/A** | No network. |
| 49 | Repeated clicks create duplicates? | 1 | Run disabled; main dedupes by command + args. |
| 50 | Failed operation causes unrecoverable loss? | 3 | No undo after a confirmed overwrite; draft restore covers the form. |

### 3.6 Responsiveness and layout

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 51 | Adapts to supported screen sizes? | 5 | 1440×900 and 1024×700 captured for every screen; 200% zoom captured for Settings. |
| 52 | Usable at the minimum window? | 5 | The minimum is 1024×700; every captured screen remained usable. |
| 53 | Long labels and large values handled? | 4 | Long finding chips wrap; code/tables/logs scroll in their own containers; shortPath truncates health paths. |
| 54 | Dialogs/popovers stay in the viewport? | 5 | Dialog max-height 86vh, palette max-height; Escape/focus tests passed. |
| 55 | Scrolling predictable? | 4 | Code, log and table regions scroll internally; the page also scrolls. This is intentional but nested. |
| 56 | Important actions reachable without excessive scrolling? | 4 | Page actions at the top; Library task preview is below the entry detail. |
| 57 | Content growth handled gracefully? | 4 | 300-row initial table with “Show 300 more”; filters reset the window; long findings wrap. |
| 58 | Tables/sidebars/panels usable on smaller screens? | 4 | Tables scroll inside the card; the sidebar remains full at 1024 and becomes a rail under 980. |
| 59 | Resizing preserves context? | 5 | Resizing during the audit did not remount or reset the active screen. |
| 60 | Avoid unintended horizontal scrolling? | 5 | **0 page-level overflows** across 21 captures; code blocks and task tables scroll intentionally. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 51 | Breaks at supported sizes? | 1 | No. |
| 52 | Fails at the minimum window? | 1 | No. |
| 53 | Long content breaks the layout? | 2 | Long finding text was a real overflow before the wrap fix; fixed and re-audited. |
| 54 | Dialogs beyond the viewport? | 1 | None. |
| 55 | Unexpected scrolling? | 2 | Nested log/table/code scroll; intended. |
| 56 | Important actions buried? | 2 | Library selection is below the fold; Settings save is top-right. |
| 57 | Dynamic updates break layout? | 1 | No. |
| 58 | Tables/sidebars/panels unusable smaller? | 2 | Observability stacks under 1120; tables still scroll horizontally. |
| 59 | Resizing loses context? | 1 | No. |
| 60 | Unnecessary horizontal scrolling? | 2 | Code/log/table intentional scroll; page itself is clean. |

### 3.7 Accessibility and inclusive design

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 61 | Operable by keyboard? | 5 | Native controls; palette and dialogs driven by keyboard in the audit. |
| 62 | Is keyboard focus always visible? | 5 | `:focus-visible` 2 px accent ring; audit Tab focused “Skip to content” with a 1.6 px solid computed outline. |
| 63 | Is focus order logical? | 4 | DOM order matches reading order; the skip link is first; dynamic lists follow. |
| 64 | Do form controls have meaningful accessible labels? | 5 | `Field` uses `htmlFor`; axe `label` violations: 0. |
| 65 | Are color differences supplemented? | 5 | Status chips carry text and icons; the dots are supplemented by labels. |
| 66 | Usable at increased zoom/text size? | 5 | 200% zoom at 1440×900: 705×? viewport, no overflow; Settings remained usable. |
| 67 | Animations restrained and non-disruptive? | 4 | Only spinner/skeleton; `prefers-reduced-motion` and a manual toggle disable them. |
| 68 | Appropriate accessible names and roles? | 5 | axe `aria-*`/role violations: 0; landmarks present on shell and onboarding. |
| 69 | Touch targets large enough? | **N/A** | Desktop app; no touch interaction is claimed or required. |
| 70 | Can assistive tech understand status changes? | **Unscored** | `aria-live`, `role="log"`, `role="alert"` are implemented, but no screen-reader pass was run. Not scored as a success. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 61 | Essential operations impossible by keyboard? | 1 | All audited operations were keyboard-reachable. |
| 62 | Focus invisible? | 1 | Visible ring; audit measured it. |
| 63 | Illogical focus order? | 2 | No proven break; the skip link and shell order are conventional. |
| 64 | Missing accessible labels? | 1 | axe 0 label violations. |
| 65 | Reliance on color alone? | 1 | Text/icons accompany every status. |
| 66 | Unusable at zoom? | 1 | 200% zoom passed. |
| 67 | Distracting animation? | 1 | Minimal and reducible. |
| 68 | Missing names/roles? | 1 | axe 0. |
| 69 | Touch targets too small? | **N/A** | Desktop. |
| 70 | Screen reader misses status changes? | **Unscored** | No screen-reader run; cannot assert either way. |

### 3.8 Reliability, performance, and polish

| # | Positive question | Score | Evidence |
|---|---|---:|---|
| 71 | Responsive during normal use? | 5 | 21 captures and seven interactions in 22.5 s without a freeze. |
| 72 | Expensive operations have progress feedback? | 5 | CLI streams chunks; `self-test`/`verify` are marked slow; buttons show spinners. |
| 73 | Repeated interactions stable? | 5 | Duplicate-run test, dialog open/close, palette repeat; no console errors. |
| 74 | Refresh/reopen preserves state where expected? | 4 | Settings/repo/theme persist; compose draft survives navigation/reload but not app close. |
| 75 | Displayed data reflects actions? | 5 | Settings save reflected in topbar; compose written count matches files; CLI exit matches output. |
| 76 | Stale data communicated? | 5 | “loaded 00:34:13 · paused” or “live every 30s”; run generated timestamp. |
| 77 | Visible layout shifts/flicker/jumps? | 4 | Skeletons and fixed card structure; no audit-visible jump. |
| 78 | Animations smooth and purposeful? | 4 | Spinner/shimmer only; reduced-motion honoured. |
| 79 | Console errors/broken assets/failed requests investigated? | 5 | **0 console errors, 0 page errors**; no failed assets. |
| 80 | Consistent quality on secondary screens? | 5 | Settings, About, Library and Console use the same system; minor space imbalance. |

| # | Negative question | Score | Evidence |
|---|---|---:|---|
| 71 | Freezes/lags/unresponsive? | 1 | No. |
| 72 | Expensive operations with no progress? | 1 | Streaming + spinners. |
| 73 | Repeated interactions crash/duplicate? | 1 | No; duplicate prevention verified. |
| 74 | Refresh erases expected state? | 2 | Compose draft is session-scoped; closing the app clears it. |
| 75 | Displayed data contradicts action? | 1 | No. |
| 76 | Stale data without warning? | 1 | Timestamp and live/paused state. |
| 77 | Layout shifts/flicker/jumps? | 2 | No observed jump; skeleton-to-content is the only transition. |
| 78 | Inconsistent/excessive animation? | 1 | Minimal. |
| 79 | Unresolved console errors/assets? | 1 | Zero. |
| 80 | Quality deteriorates on secondary screens? | 2 | Settings empty card space and small wrap issues; not a quality collapse. |

---

## 4. Critical defects

**No Critical defect was found in the audited scope.** There was no data-loss path exercised that
wrote without a confirmation, no security defect in the renderer boundary, and no screen that failed
to render or lost state silently.

### High (verification gap, not a proven defect)

**H1 — No screen-reader or assistive-technology pass.**
- **Screen/component:** all screens, especially Console (`role="log"`), toasts (`aria-live`) and
  form errors (`role="alert"`).
- **Evidence:** axe reports 0 violations, and the code uses landmarks, labels and live regions, but
  no NVDA/VoiceOver session was run. Question 7.70 is marked unscored.
- **Impact:** unknown announcement quality; an operator using a screen reader may miss a CLI exit or
  a status change that is visually obvious.
- **Fix:** run NVDA on Windows through onboarding → Harness → Compose error → Console success/failure
  → Settings save; record the transcript. Add explicit `aria-live` assertions only after that.

### Medium

**M1 — A confirmed compose overwrite is irreversible.**
- **Screen/component:** Compose → “The output folder is not empty” dialog.
- **Evidence:** `electron/harness.ts` writes the composed tree after the `overwrite` confirmation;
  there is no backup or undo. The dialog does list the exact entries.
- **Impact:** a mistaken confirmation can replace a previous output with no recovery path.
- **Fix:** write a timestamped backup of the files that will be replaced (or a `.harness-studio/`
  backup folder) and offer “Restore previous output” for the session. Effort: Medium.

**M2 — Compose draft is session-scoped.**
- **Screen/component:** Compose.
- **Evidence:** `sessionStorage` draft; verified across unmount and reload by
  `src/test/ui.test.tsx`, not across app close.
- **Impact:** closing the app loses pasted probes and chosen paths.
- **Fix:** persist the draft as a JSON file under `app.getPath('userData')`, with a “Clear draft”
  action. Effort: Small.

**M3 — Console history cannot be reused.**
- **Screen/component:** Console → Session history.
- **Evidence:** `CliHistoryEntry` stores command, label, start time and exit; not the argv or the input
  form values. The history rows are not interactive.
- **Impact:** a repeated command requires re-selecting and re-picking every path.
- **Fix:** retain the structured `args` in history and add “Reuse” to restore the command/form.
  Effort: Small.

**M4 — CLI failures are raw stderr.**
- **Screen/component:** Console.
- **Evidence:** the audit selected `verify-live`; the panel showed
  `fixture: live wiring is not configured` and `exit 1`. The app does not map known failures to a
  plain-language summary.
- **Impact:** a non-expert must interpret the tool's own error text.
- **Fix:** keep the raw output as expandable detail and add a summary for known cases (missing env,
  unbuilt CLI, invalid path) with the next action. Effort: Medium.

**M5 — No column sorting in Observability.**
- **Screen/component:** Observability → Task records.
- **Evidence:** filters and search exist; table headers are static. Rows can be paged 300 at a time.
- **Impact:** finding the most expensive or slowest task requires scrolling/filtering manually.
- **Fix:** sortable Task/Cost/Tokens/Steps headers with `aria-sort`; preserve the filter state.
  Effort: Small.

**M6 — Secondary-screen spacing imbalance.**
- **Screen/component:** Settings → Repository card; Overview health cards.
- **Evidence:** `settings-1440x900.png` shows a large empty area under the repository details because
  the Paths card is taller; `overview-1024x700.png` shows the branch/path text wrapping to multiple
  lines and stretching the row.
- **Impact:** visual polish only; no loss of function.
- **Fix:** move the repository snapshot/actions into a compact footer or merge the two sections;
  truncate branch/path with a tooltip. Effort: Small.

**M7 — Platform-specific shortcut label is hard-coded.**
- **Screen/component:** Topbar search button and About table.
- **Evidence:** the topbar always says `Ctrl K`; About shows `Ctrl / ⌘`.
- **Impact:** macOS users see a Windows convention.
- **Fix:** derive the label from `navigator.platform`/the bridge's platform. Effort: Small.

**M8 — Unsigned installer and dev-dependency advisories.**
- **Screen/component:** packaging, not the UI.
- **Evidence:** electron-builder reported “no code signing certificate configured”; `pnpm audit`
  reported 19 advisories in test/build devDependencies (vitest 2.1.9, vite 6.4.3 and transitive
  packages). The production package does not ship the Vitest runner, but the repo still carries them.
- **Impact:** SmartScreen warning on first install; supply-chain hygiene in development.
- **Fix:** configure signing for distribution; upgrade Vitest/Vite in a separate repo-wide change and
  re-run `pnpm verify`. Effort: Large / separate.

---

## 5. Visual and UX problems

1. **Settings card balance.** The Repository card is much shorter than Paths but stretches to the
   row height, leaving a large empty panel. The repeated path hint was removed; this is the remaining
   imbalance.
2. **Health-card wrapping.** The repository branch (`adaptive-orchestration`) and harness path wrap at
   1024; the harness path is now truncated with `shortPath`, but the branch still produces uneven
   card heights. The row is still scannable.
3. **Compose step progression.** The initial “Probes” and “Output” steps both appeared active in the
   first pass. The final build marks only the next incomplete step active and uses a dashed border
   for todo. Re-audited.
4. **Long finding chips.** A 757 px no-wrap chip caused a 19 px page overflow at 1024 in the first
   pass. Findings now wrap within the card; re-audited to 0 overflow.
5. **Nested scrolling.** Code, log and task-table regions scroll inside the page. It is the right
   trade-off for code and data, but there are three scroll contexts on Console and Observability.
6. **Library task preview below the fold.** After selecting an entry, the selection form is below
   the detail card. A sticky or side-by-side task panel would shorten the loop.
7. **Dense metrics table.** The Observability metrics table is wide but wraps its cell content; the
   table scrolls within the card at 1024. Acceptable, but the `NOTE` column uses 11.5 px text.
8. **Onboarding vertical use.** At 1440 the card and intro are centered with a large top/bottom
   margin. It looks calm rather than broken; a shorter viewport still scrolls.
9. **Console two-column layout at 1024.** The output card is narrower than the command card; the
   empty-state copy wraps to four lines. It remains usable.
10. **Toolbar selects.** Outcome and Search are stacked next to the run count at 1024; the labels are
    clear, but the toolbar is taller than necessary.

---

## 6. Functional and technical problems

- **Live stack not exercised.** The app now starts the real API/worker and manages Docker/Postgres/Redis,
  but the Docker engine was not running during this audit and no live model key was used. The service
  manager surfaces the engine state; the run path is verified against a mock API and the runtime/worker
  suites, not against a live provider.
- **No live model call or chat turn.** The audit does not spend money. The chat's tool schemas, read
  tools and confirmation gate are implemented, but a live model has not driven them end-to-end.
- **Renderer boundary.** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict
  production CSP, no network. Every API call is a named main-process operation; paths are guarded and
  command execution is allowlisted. Keys live in the main process.
- **Packaged main process.** The packaged `BUILDASAAS.exe` was launched with Playwright and rendered
  the BUILDASAAS onboarding heading, confirming the asar imports resolve.
- **No source-signing.** `electron-builder` skips signing; the installer is functional but unsigned.
- **Dev dependencies.** `pnpm audit` reports advisories in the test/build toolchain; the app's runtime
  bundle does not include Vitest. The repo should schedule the upgrade rather than call the dependency
  tree clean.
- **Test coverage.** 21 main-process tests + 29 desktop/control tests + two Playwright passes  (59
  captures). The new services and screens are covered; the control-plane pass uses a mock API, not
  Postgres/Redis.
- **Project history is app-local.** A run created outside the desktop app, or with a `productId` that
  is not a registered project, cannot show local artifacts; the UI says so rather than fabricating.
- **Spend has no server aggregate.** Costs are summed from `model.usage` events for the runs currently
  listed by the desktop app.
- **No forced-colors / high-contrast mode test.** Dark and light were captured; Windows forced-colors
  was not.
- **No localization or RTL test.** English-only, left-to-right only. Not requested.

---

## 7. Verification evidence

| Command / artifact | Result |
|---|---|
| `pnpm --filter @buildasaas/harness-desktop typecheck` | PASS |
| `pnpm --filter @buildasaas/harness-desktop test` | PASS — 50 tests (21 main, 29 desktop/control) |
| `pnpm lint` | PASS — repo-wide ESLint |
| `pnpm --filter @buildasaas/harness-desktop build` | PASS — main/preload tsc + Vite renderer |
| `pnpm --filter @buildasaas/harness-desktop run audit` | PASS — 59 captures (39 harness + 20 control), 0 axe violations, 0 console/page errors, 0 page-level overflows |
| Packaged `release/win-unpacked/BUILDASAAS.exe` | Launched with Playwright; title `BUILDASAAS`, `h1` “Build a SaaS, watch every step.” |
| `pnpm app:package` | PASS — `BUILDASAAS Setup 0.1.0.exe` + portable `BUILDASAAS 0.1.0.exe` |
| `pnpm verify` | **PASS** — 51/51 Turbo tasks; app 50 tests; benchmark 367 passed / 8 skipped; worker 127 passed / 16 skipped; docs gate OK |

Final repo-wide gate: `pnpm verify` **PASS**. The app-level gates above are the evidence for this
audit. Docker was installed but its engine was not running; **no live Postgres/Redis/API/model run**
was executed. Tier 3 (`pnpm verify:db`), Docker-gated suites, live model calls and a new live
benchmark were **not run**.

---

## 8. Prioritized improvement plan

### P0 — none

No critical failure, data-loss path without confirmation, or security boundary violation was found in
the audited scope.

### P1 — do next

| Fix | Effort | Why |
|---|---|---|
| Run a real end-to-end control-plane run on a machine with Docker and a model key: start API/worker, create a run, approve a real gate, read its artifacts/context, promote it | Large | This is the only proof that the live path works; the UI was verified against a mock API and the runtime/worker suites, not a live provider. |
| Run a real screen-reader pass and fix announcements (including artifact tabs and chat confirmation) | Medium | The only unverified accessibility dimension; axe cannot catch it. |
| Document and test the safeStorage-unavailable fallback (session-only keys) | Small | Operators must know keys will not survive a restart without an OS keychain. |
| Add a backup/restore for a confirmed compose overwrite | Medium | Turns a destructive harness write into a recoverable one. |
| Make Console history reusable (retain structured args) | Small | Removes repeated path work from the most frequent power-user loop. |
| Add plain-language summaries for known CLI failures | Medium | Raw stderr is correct but not easy for a non-expert. |
| Add sortable Observability columns | Small | The table can grow to hundreds of rows. |

### P2 — meaningful polish

| Fix | Effort | Why |
|---|---|---|
| Compact the sidebar further at 1024×700 so the System/Settings group is visible without scrolling | Small | Settings is reachable via the footer and topbar, but the nav group is below the fold at that height. |
| Show local artifacts for a run whose `productId` is not a registered project, or explain the mapping in the run header | Medium | External runs currently have no readable local artifacts. |
| Add a server-side spend aggregate (or a documented local index) | Medium | Costs currently sum only the runs the client has loaded. |
| Add an automated live chat turn with a fake OpenAI-compatible server | Medium | The tool loop and confirmation gate are not exercised by a model in CI. |
| Sync project run statuses from the API on the Projects screen | Small | Project history can lag until Runs/Overview reload. |
| Persist the compose draft across app restarts | Small | The draft currently survives navigation/reload only. |
| Rebalance the Settings repository/paths cards | Small | Visual quality on a secondary screen. |
| Derive the shortcut label from the platform | Small | macOS convention. |
| Make the Library task selection sticky or side-by-side | Medium | Shortens the entry → selection loop. |
| Add a “Use” action to Console history after the args are retained | Small | Complements P1. |
| Add forced-colors/high-contrast verification | Small | Covered by the screen-reader pass. |

### P3 — optional

| Fix | Effort | Why |
|---|---|---|
| Tighten onboarding vertical rhythm at large sizes | Small | Cosmetic. |
| Add sortable Library entries and run list filters | Small | Convenience at larger libraries. |
| Remember the last output folder | Small | One fewer picker step. |
| Add a compact mode for the Observability table | Medium | Dense data users may prefer it. |

---

## 9. Final verdict

BUILDASAAS is a **credible local desktop control plane with a coherent Harness Lab**. The original
160-question harness-lab scorecard remains **positive 93.2%, negative 28.3%**; the control-plane
expansion was audited separately (19 captures) and is not folded into those totals. Across both
passes: 59 captures, zero axe violations, zero console/page errors and zero page-level overflow. The
grouped navigation, setup checklist, run-detail tabs, criticality reasons, reference citations and
chat confirmation flow are the strongest parts of the new layer.

The three most important changes, in order:

1. **Run the live path end-to-end.** Docker and a model key are required to prove start → run →
   approve → artifacts/context → promote. Do not call the control plane live-verified until that pass
   exists; the UI was verified against a mock API and the worker/runtime suites.
2. **Run a screen-reader pass.** The implementation has landmarks, labels, headings, live regions and
   a chat log; do not claim accessibility complete until NVDA/VoiceOver confirms the artifact tabs,
   toasts, errors and tool-confirmation dialog.
3. **Make the destructive harness write recoverable, and document the key-storage fallback.** A
   confirmed compose overwrite still has no backup; keys are session-only when safeStorage cannot use
   an OS keychain. Both should be explicit operator-facing behavior, not surprises.

Do not redesign the screens that already work: the shell, page header, health strip, run-detail tabs,
observability master-detail, reference and dialog/palette patterns are the strongest parts of the
product.
