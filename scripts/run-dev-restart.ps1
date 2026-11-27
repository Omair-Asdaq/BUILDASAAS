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
    * the preflight's fit is true for the ledger the run will use - a scope the recorded pass caps
      cannot cover is refused here, not discovered mid-run. The caps are never raised by this script.

  **A fresh pass.** The pass ledger (benchmark/.out/live-pass.json) carries spend from earlier,
  separately-capped campaigns. When that prior spend is the only thing blocking the scope - the 52-task
  worst case is $11.96 and the recorded $12.56 cap covers it on its own - `-FreshPass` archives the
  ledger (a copy beside it, never a deletion) and starts this campaign at $0, so the **unchanged** cap
  applies to this pass alone. Without `-FreshPass` the shared ledger is used and the scope is refused
  if it does not fit. The ledger the run will use is echoed either way.

  The recorded monetary caps are read, never changed. The token budget is the recommended 1.5x step:
  LIVE_BUDGET_TOKENS=600000, LIVE_AGENT_MAX_TOKENS=24576. The 600000 ms provider timeout is unchanged.
#>
[CmdletBinding()]
param(
  [switch]$Live,
  [ValidateSet('affected', 'full')]
  [string]$Scope = 'affected',
  [switch]$FreshPass,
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
  # The fit the run will actually get: the shared ledger when it fits, or a fresh pass when asked for.
  $passCap = $null
  if ($FreshPass) {
    $passCap = $plan.caps.freshPassCapUsd
    if (-not $plan.caps.freshPassFits -or $passCap -eq $null) {
      throw ("preflight reports no recorded cap covers this scope even on a fresh pass " +
        "(worst case $($plan.caps.worstCaseUsd)); a smaller scope or an owner-recorded larger cap is required - refusing to run")
    }
  } else {
    $passCap = $plan.caps.chosenPassCapUsd
    if (-not $plan.caps.fits -or $passCap -eq $null) {
      throw ("preflight reports the shared pass ledger does not cover this scope " +
        "($($plan.caps.ifNoCapFits)); re-run with -FreshPass to start a new pass under the same cap - refusing to run")
    }
  }

  # The ledger the live run reads. It is absolute so LiveRoot and this script cannot disagree about it.
  $ledgerPath = Join-Path (Get-Location) 'benchmark\.out\live-pass.json'
  # A preflight touches nothing on disk; only a live fresh pass archives and resets the ledger.
  if ($Live -and $FreshPass) {
    if (Test-Path -LiteralPath $ledgerPath) {
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      $archive = Join-Path (Split-Path -Parent $ledgerPath) "live-pass-archived-$stamp.json"
      # Archive, never delete: prior spend stays auditable and the ceiling is unchanged.
      Copy-Item -LiteralPath $ledgerPath -Destination $archive -Force
      Write-Host "fresh pass: archived the prior ledger to $archive"
    }
    # A fresh pass starts at zero. The $12.56 pass cap is unchanged; it now applies to this pass alone.
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ledgerPath) | Out-Null
    '{ "spentUsd": 0, "runs": 0 }' | Set-Content -LiteralPath $ledgerPath -Encoding UTF8
  }
  Write-Host ("pass ledger: $ledgerPath (cap " + $(if ($null -eq $passCap) { 'n/a' } else { $passCap }) + ", " + $(if ($FreshPass) { 'fresh pass' } else { 'shared' }) + ')')

  if (-not $Live) {
    Write-Host ""
    Write-Host "a live restart is a separate, explicitly authorised action:"
    if ($FreshPass) {
      Write-Host "  .\scripts\run-dev-restart.ps1 -Scope $Scope -FreshPass -Live -Out $Out"
    } else {
      Write-Host "  .\scripts\run-dev-restart.ps1 -Scope $Scope -Live -Out $Out"
    }
    exit 0
  }

  # Live: the recorded routes, the bounded budget, the recorded caps.
  $log = "$Out/runner.log"
  New-Item -ItemType Directory -Force -Path $Out | Out-Null
  . .\scripts\live-d-env.ps1 *> $null

  # The recorded caps, read from the plan - never raised here.
  $env:LIVE_PASS_CAP_USD = [string]$passCap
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
    "max_tokens=24576 fresh_pass=$([string][bool]$FreshPass) coder=$env:MODEL_NAME reviewer=$env:REVIEW_MODEL_NAME " +
    "router=router@2 sets=$setsOfScope" | Set-Content $log -Encoding UTF8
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
