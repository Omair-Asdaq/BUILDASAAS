#Requires -Version 5.1
<#
  The development-only restart runner, for the two affected sets the check-remediation errata named:
    semester-python-bugfix + semester-research, config D (prospective C-revised), 1 repeat.

  It DEFAULTS TO PREFLIGHT and runs nothing:

      .\scripts\run-dev-restart.ps1            # prints the plan and the exact command; spends nothing
      .\scripts\run-dev-restart.ps1 -Live      # the separate, explicit live action (spends; needs the owner)

  Preflight needs no key and no network. `-Live` loads scripts/live-d-env.ps1 (the recorded routes), applies
  the bounded budget this restart recommends, and runs the campaign. It refuses unless the loaded route is
  the recorded one, so a stray MODEL_* cannot silently run a different model under this name.

  The recorded monetary caps are NOT changed here: the pass cap is the recorded $12.56 (the cap under which
  the affected 18-task scope fits; see docs/evidence/semester-2026-11-25/RESTART-PREFLIGHT.json). A larger
  cap is a separate owner decision, not a default.

  The token budget is the recommended 1.5x step: LIVE_BUDGET_TOKENS=600000, LIVE_AGENT_MAX_TOKENS=24576.
#>
[CmdletBinding()]
param(
  [switch]$Live,
  [string]$Out = 'benchmark/results/dev-restart-pyresearch-2026-11-26'
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
try {
  if (-not $Live) {
    # Preflight only: the plan, the budget, and the fit. No key, no network, no spend.
    Write-Host 'restart preflight (no model is called):'
    & node benchmark/semester/restart-preflight.mjs
    if ($LASTEXITCODE -ne 0) { throw "restart preflight failed (exit $LASTEXITCODE)" }
    Write-Host ''
    Write-Host 'a live restart is a separate, explicitly authorised action:'
    Write-Host "  .\scripts\run-dev-restart.ps1 -Live -Out $Out"
    exit 0
  }

  # Live: the recorded routes, the bounded budget, the recorded caps.
  $log = "$Out/runner.log"
  New-Item -ItemType Directory -Force -Path $Out | Out-Null
  . .\scripts\live-d-env.ps1 *> $null

  $env:LIVE_PASS_CAP_USD = '12.56'
  $env:LIVE_BUDGET_CAP_USD = '0.115'
  $env:LIVE_BUDGET_TOKENS = '600000'
  $env:LIVE_AGENT_MAX_TOKENS = '24576'
  $env:LIVE_AGENT_MAX_REVISIONS = '2'
  $env:LIVE_REQUEST_TIMEOUT_MS = '600000'
  $env:LIVE_ROOT = Join-Path (Get-Location) 'benchmark\.out\dev-restart-pyresearch-2026-11-26'
  # router@2 is router@1 with the untested-pass climb on, for the reason the 52-task dev run showed: 18
  # of its 26 acceptance failures were accepted on green checks in a repository with no tests of its own
  # (docs/evidence/semester-2026-11-25/DEV-52-CONTRACT-LAYER-DESIGN-2026-11-27.md). The recorded routes
  # are unchanged (still DeepSeek V4.1 Flash + GLM-5.3 Flash) and the frozen router@1 is untouched.
  $env:LIVE_ROUTER_RULES = 'benchmark/routers/router-2.json'

  if ($env:LIVE_MODEL -ne '1' -or
      $env:MODEL_NAME -ne 'deepseek/deepseek-v4.1-flash' -or
      $env:REVIEW_MODEL_NAME -ne 'z-ai/glm-5.3-flash') {
    throw 'Unexpected model route: the restart must run deepseek/deepseek-v4.1-flash with z-ai/glm-5.3-flash'
  }

  "START $(Get-Date -Format o) commit=$(git rev-parse HEAD) split=dev config=D repeats=1 environment=sandbox " +
    "pass_cap=12.56 route_cap=0.115 budget_tokens=600000 max_tokens=24576 coder=$env:MODEL_NAME " +
    "reviewer=$env:REVIEW_MODEL_NAME router=router@2 sets=semester-python-bugfix,semester-research" | Set-Content $log -Encoding UTF8
  $ErrorActionPreference = 'Continue'
  & node benchmark/dist/cli.js run --corpus semester --split dev `
    --sets semester-python-bugfix,semester-research --config D --executor live `
    --environment sandbox --confirm-live --repeats 1 --out $Out >> $log 2>&1
  $rc = $LASTEXITCODE
  "EXIT=$rc END=$(Get-Date -Format o)" | Add-Content $log
  exit $rc
} catch {
  if ($log) { "LAUNCH_FAILED: $($_.Exception.GetType().Name): $($_.Exception.Message)" | Add-Content $log }
  throw
} finally {
  Pop-Location
}
