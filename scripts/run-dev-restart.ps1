#Requires -Version 5.1
<#
  The development-only dev-roster runner. Two scopes:

      -Scope affected   semester-python-bugfix + semester-research (the errata's two sets; default)
      -Scope full       all seven dev sets, the exact 52-task roster

  Configuration D (prospective C-revised), one repeat, one runner. It DEFAULTS TO PREFLIGHT and runs
  nothing:

      .\scripts\run-dev-restart.ps1                       # the affected plan; spends nothing
      .\scripts\run-dev-restart.ps1 -Scope full           # the 52-task plan; spends nothing
      .\scripts\run-dev-restart.ps1 -Scope full -Live     # the separate, explicit live action (spends)

  Preflight needs no key and no network. `-Live` loads scripts/live-d-env.ps1 (the recorded routes),
  applies the bounded budget, and refuses unless:

    * the loaded route is the recorded one (DeepSeek V4.1 Flash coder, GLM-5.3 Flash reviewer), so a
      stray MODEL_* cannot silently run a different model under this name;
    * the requested scope is exactly the roster the preflight enumerated, so a `--sets` typo cannot run
      a different population;
    * the preflight's own `fits` is true - a scope the recorded pass caps cannot cover is refused here,
      not discovered mid-run. The caps are never raised by this script.

  The recorded monetary caps are read, never changed. The token budget is the recommended 1.5x step:
  LIVE_BUDGET_TOKENS=600000, LIVE_AGENT_MAX_TOKENS=24576. The 600000 ms provider timeout is unchanged.
#>
[CmdletBinding()]
param(
  [switch]$Live,
  [ValidateSet('affected', 'full')]
  [string]$Scope = 'affected',
  [string]$Out
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
try {
  if ($Out -eq '') {
    $Out = if ($Scope -eq 'full') {
      'benchmark/results/dev-restart-full-2026-11-27'
    } else {
      'benchmark/results/dev-restart-pyresearch-2026-11-26'
    }
  }
  $setsOfScope = if ($Scope -eq 'full') {
    'semester-deployment-maintenance,semester-feature,semester-injected-fault,semester-policy,semester-python-bugfix,semester-research,semester-repeated-pattern'
  } else {
    'semester-python-bugfix,semester-research'
  }
  $expectedTasks = if ($Scope -eq 'full') { 52 } else { 18 }

  # Preflight first, always: it writes RESTART-PREFLIGHT.json and prints the fit. A refusal here ends the
  # script before any key is loaded or any model is called.
  $env:RESTART_SCOPE = $Scope
  $preflightOut = if ($Scope -eq 'full') {
    'benchmark/results/dev-restart-full-2026-11-27-42f92cf/RESTART-PREFLIGHT.json'
  } else {
    'docs/evidence/semester-2026-11-25/RESTART-PREFLIGHT.json'
  }
  $env:RESTART_PREFLIGHT_OUT = $preflightOut
  Write-Host "dev restart preflight, scope '$Scope' (no model is called):"
  & node benchmark/semester/restart-preflight.mjs
  if ($LASTEXITCODE -ne 0) { throw "restart preflight failed (exit $LASTEXITCODE)" }

  # Read the artifact back for the scope check and the fit, rather than trusting the console text.
  $plan = Get-Content -Raw -LiteralPath $preflightOut | ConvertFrom-Json
  if ($plan.scope.tasks -ne $expectedTasks) {
    throw "preflight scope has $($plan.scope.tasks) task(s); expected $expectedTasks for '$Scope' - refusing"
  }
  if (-not $plan.caps.fits) {
    throw ("preflight reports the recorded pass caps do not cover this scope ($($plan.caps.ifNoCapFits)); " +
      "a larger cap, a smaller scope or a fresh ledger is the owner's decision - refusing to run")
  }

  if (-not $Live) {
    Write-Host ""
    Write-Host "a live restart is a separate, explicitly authorised action:"
    Write-Host "  .\scripts\run-dev-restart.ps1 -Scope $Scope -Live -Out $Out"
    exit 0
  }

  # Live: the recorded routes, the bounded budget, the recorded caps.
  $log = "$Out/runner.log"
  New-Item -ItemType Directory -Force -Path $Out | Out-Null
  . .\scripts\live-d-env.ps1 *> $null

  # The recorded caps, read from the plan - never raised here.
  $env:LIVE_PASS_CAP_USD = [string]$plan.caps.chosenPassCapUsd
  $env:LIVE_BUDGET_CAP_USD = '0.115'
  $env:LIVE_BUDGET_TOKENS = '600000'
  $env:LIVE_AGENT_MAX_TOKENS = '24576'
  $env:LIVE_AGENT_MAX_REVISIONS = '2'
  $env:LIVE_REQUEST_TIMEOUT_MS = '600000'
  $env:LIVE_ROOT = Join-Path (Get-Location) ($Out -replace '/', '\')
  # router@2 is router@1 with the untested-pass climb on, for the reason the 52-task dev run showed: 18
  # of its 26 acceptance failures were accepted on green checks in a repository with no tests of its own
  # (docs/evidence/semester-2026-11-25/DEV-52-REMEDIATION-2026-11-27.md). The recorded routes are
  # unchanged and the frozen router@1 is untouched.
  $env:LIVE_ROUTER_RULES = 'benchmark/routers/router-2.json'
  $env:LIVE_ACCEPTANCE_IMAGE = 'buildasaas-acceptance:2-f4f83541'

  if ($env:LIVE_MODEL -ne '1' -or
      $env:MODEL_NAME -ne 'deepseek/deepseek-v4.1-flash' -or
      $env:REVIEW_MODEL_NAME -ne 'z-ai/glm-5.3-flash') {
    throw 'Unexpected model route: the restart must run deepseek/deepseek-v4.1-flash with z-ai/glm-5.3-flash'
  }

  "START $(Get-Date -Format o) commit=$(git rev-parse HEAD) scope=$Scope split=dev config=D repeats=1 " +
    "environment=sandbox pass_cap=$($env:LIVE_PASS_CAP_USD) route_cap=0.115 budget_tokens=600000 " +
    "max_tokens=24576 coder=$env:MODEL_NAME reviewer=$env:REVIEW_MODEL_NAME router=router@2 " +
    "sets=$setsOfScope" | Set-Content $log -Encoding UTF8
  $ErrorActionPreference = 'Continue'
  & node benchmark/dist/cli.js run --corpus semester --split dev `
    --sets $setsOfScope --config D --executor live `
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
