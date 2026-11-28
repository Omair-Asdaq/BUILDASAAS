#Requires -Version 5.1
<#
  The development-only dev-roster runner. Three scopes:

      -Scope affected   semester-python-bugfix + semester-research (the errata's two sets; default)
      -Scope full       all seven dev sets, the exact 52-task roster
      -Scope sets       one exact batch (RESTART_SETS=a,b), for a sequential, disjoint run

  Configuration D (prospective C-revised), one repeat, one runner. It DEFAULTS TO PREFLIGHT and runs
  nothing:

      .\scripts\run-dev-restart.ps1                       # the affected plan; spends nothing
      .\scripts\run-dev-restart.ps1 -Scope full           # the 52-task plan; spends nothing
      .\scripts\run-dev-restart.ps1 -Scope sets -Sets semester-research   # one batch plan; spends nothing
      .\scripts\run-dev-restart.ps1 -Scope full -Live     # the separate, explicit live action (spends)

  Preflight needs no key and no network. `-Live` loads scripts/live-d-env.ps1 (the recorded routes),
  applies the bounded budget, and refuses unless:

    * the loaded route is the recorded one (DeepSeek V4.1 Flash coder, GLM-5.3 Flash reviewer), so a
      stray MODEL_* cannot silently run a different model under this name;
    * the requested scope is exactly the roster the preflight enumerated, so a `--sets` typo cannot run
      a different population;
    * the preflight's fit is true **for the real pass ledger** (benchmark/.out/live-pass.json) - a
      scope the recorded pass caps cannot cover on that ledger is refused here, not discovered
      mid-run. The caps are never raised by this script.

  **The ledger is never reset.** An earlier revision offered a `-FreshPass` that archived the pass
  ledger and started it at $0. That is gone and is not coming back: archiving a copy is not permission
  to zero the original, and the ledger is the record of what was actually spent. When the whole scope
  does not fit the real ledger - the 52-task worst case is $11.96 and the ledger holds $1.78974675, so
  the projection $13.749747 crosses the $12.56 cap - the full scope is **refused** and the run is done
  as sequential, disjoint batches (`-Scope sets`), each re-preflighted against the live ledger and
  stopped at the first refusal. The cap is unchanged and the ledger is untouched either way.

  The default per-route cap is the recorded $0.115. `-RouteCap` is an explicit owner-approved override
  (the 2026-11-27 Python rerun used $0.25, then $0.30 at medium effort), recorded in the plan and the
  START line; the $12.56 pass cap is still read from the plan and is never raised here. The coder runs at
  the provider's default reasoning effort unless `-ReasoningEffort` is passed; the chosen effort is
  recorded on the START line. `-Tasks a,b -Scope sets` scopes a re-run to exact dev ids, and
  `-MaxTokens` raises that run's per-completion ceiling (default 24576); both are recorded in the plan
  and the START line.

  **One launcher at a time.** Every invocation shares the operative pass ledger
  (benchmark\.out\live-pass.json) and the results tree, so two launchers - a full pass and a batch, or
  two batches - must never overlap: each would read the same ledger headroom and append to the same
  traces. The script takes a repository lock (benchmark\.out\dev-restart.lock) with an atomic create
  (CreateNew) before it spawns any child, keeps it open for the whole invocation, and opens it with
  DeleteOnClose so Windows removes the file when the handle closes - on normal completion, on error,
  and when a launcher is hard-killed. There is no close-then-delete window in which a second launcher
  could create a lock this one would then remove. A leftover file (an older launcher's, or one whose
  handle never closed) makes the next invocation refuse and name it; a human deletes it by hand after
  confirming no `node benchmark\dist\cli.js run` is active. This script never inspects or kills another
  process.
#>
[CmdletBinding()]
param(
  [switch]$Live,
  [ValidateSet('affected', 'full', 'sets')]
  [string]$Scope = 'affected',
  [string]$Sets = '',
  [string]$Out,
  # The default is the recorded $0.115 route cap. A larger value is an explicit owner decision, recorded
  # in the plan and the run's START line; the $12.56 pass cap is still read from the plan and never raised.
  [ValidateRange(0.000001, 1000)]
  [double]$RouteCap = 0.115,
  # The provider default unless explicitly set; the chosen effort is recorded on the START line.
  [ValidateSet('', 'low', 'medium', 'high')]
  [string]$ReasoningEffort = '',
  # A scoped re-run of exact dev ids (with -Scope sets), and its per-completion ceiling. Both are
  # recorded in the plan and the START line; the per-run token budget and monetary caps are unchanged.
  [string]$Tasks = '',
  [ValidateRange(1, 1000000)]
  [int]$MaxTokens = 24576
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
$lockPath = Join-Path (Get-Location) 'benchmark\.out\dev-restart.lock'
$lockStream = $null
try {
  $setList = @($Sets.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
  if ($Scope -eq 'sets' -and $setList.Count -eq 0) {
    throw "-Scope sets needs -Sets a,b naming the dev sets to run"
  }
  $taskList = @($Tasks.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
  if ($Tasks -ne '' -and $taskList.Count -eq 0) {
    throw "-Tasks must name at least one task id"
  }
  if ($taskList.Count -gt 0 -and $Scope -ne 'sets') {
    throw "-Tasks is only supported with -Scope sets"
  }
  if ($taskList.Count -ne @($taskList | Select-Object -Unique).Count) {
    throw "-Tasks names the same task id more than once"
  }

  if ($Out -eq '') {
    $Out = if ($Scope -eq 'full') {
      'benchmark/results/dev-restart-full-2026-11-27'
    } elseif ($Scope -eq 'sets') {
      'benchmark/results/dev-restart-batch-' + ($setList -join '-')
    } else {
      'benchmark/results/dev-restart-pyresearch-2026-11-26'
    }
  }
  $setsOfScope = if ($Scope -eq 'full') {
    'semester-deployment-maintenance,semester-feature,semester-injected-fault,semester-policy,semester-python-bugfix,semester-research,semester-repeated-pattern'
  } elseif ($Scope -eq 'sets') {
    $setList -join ','
  } else {
    'semester-python-bugfix,semester-research'
  }
  # For `sets`, the expected count is read back from the preflight's own task list, not hand-typed.
  $expectedTasks = if ($Scope -eq 'full') { 52 } elseif ($Scope -eq 'sets') { $null } else { 18 }

  # Single-runner guard, before any child process exists. CreateNew is atomic, so exactly one launcher
  # creates the file. It is held open (FileShare.None) with DeleteOnClose, so Windows removes it when the
  # handle closes - normal completion, error, or a hard kill - and there is no window in which another
  # launcher could create a lock this one would then delete. The refusal below names a leftover file and
  # the recovery is a deliberate manual delete, never this script touching a process it does not own.
  $lockDir = Join-Path (Get-Location) 'benchmark\.out'
  if (-not (Test-Path -LiteralPath $lockDir)) { New-Item -ItemType Directory -Force -Path $lockDir | Out-Null }
  try {
    $lockStream = New-Object System.IO.FileStream($lockPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None, 4096, [System.IO.FileOptions]::DeleteOnClose)
  } catch [System.IO.IOException] {
    # Never let reading the owner's metadata replace the refusal: a live launcher holds the file with
    # FileShare.None, so it is deliberately unreadable here. A leftover file from an older launcher is
    # readable.
    $owner = 'owner metadata unreadable while the lock is held'
    try {
      if (Test-Path -LiteralPath $lockPath) { $owner = (Get-Content -Raw -LiteralPath $lockPath).Trim() }
    } catch { }
    throw ("another dev restart launcher holds the single-runner lock ($lockPath): $owner. " +
      "Only one launcher may run at a time because all of them share benchmark\.out\live-pass.json and the results tree. " +
      "If no runner is active (look for 'node benchmark\dist\cli.js run'), a leftover lock (an older launcher, or one " +
      "whose handle did not close) must be deleted by hand: remove $lockPath and retry.")
  }
  $lockBytes = [System.Text.Encoding]::UTF8.GetBytes("pid=$PID scope=$Scope out=$Out started=$(Get-Date -Format o)`n")
  $lockStream.Write($lockBytes, 0, $lockBytes.Length)
  $lockStream.Flush()

  # Preflight first, always: it writes RESTART-PREFLIGHT.json and prints the fit. A refusal here ends the
  # script before any key is loaded or any model is called. The artifact is written beside this run's
  # output, never into a historical evidence directory, so a dry run cannot overwrite recorded evidence.
  #
  # The dependency-complete Python image and the route cap the run will use. The Python image is the one
  # the discrimination gate uses (python:3.11-slim lacks werkzeug/pluggy); the route cap is the recorded
  # default unless the owner passed an explicit override. The reasoning effort is the explicit parameter
  # (empty = provider default), so the plan and the run agree rather than inheriting a shell setting.
  $env:LIVE_PYTHON_ACCEPTANCE_IMAGE = 'buildasaas-semester-python:3.12'
  $env:MODEL_REASONING_EFFORT = $ReasoningEffort
  $env:RESTART_ROUTE_CAP_USD = [string]$RouteCap
  $env:RESTART_MAX_TOKENS = [string]$MaxTokens
  if ($taskList.Count -gt 0) { $env:RESTART_TASKS = ($taskList -join ',') } else { Remove-Item Env:RESTART_TASKS -ErrorAction SilentlyContinue }
  $env:RESTART_SCOPE = $Scope
  if ($Scope -eq 'sets') { $env:RESTART_SETS = $setsOfScope }
  $preflightOut = "$Out/RESTART-PREFLIGHT.json"
  # Never overwrite an existing preflight artifact: a recorded run's directory is evidence, and a dry run
  # must not clobber it. A fresh `-Out` is required rather than a silent overwrite.
  if (Test-Path -LiteralPath $preflightOut) {
    throw "refusing to overwrite the existing preflight at $preflightOut; choose a fresh -Out for a new run"
  }
  $env:RESTART_PREFLIGHT_OUT = $preflightOut
  Write-Host "dev restart preflight, scope '$Scope' (no model is called):"
  & node benchmark/semester/restart-preflight.mjs
  if ($LASTEXITCODE -ne 0) { throw "restart preflight failed (exit $LASTEXITCODE)" }

  # Read the artifact back for the scope check and the fit, rather than trusting the console text.
  $plan = Get-Content -Raw -LiteralPath $preflightOut | ConvertFrom-Json
  if ($Scope -eq 'sets') {
    # The plan enumerated exactly the requested sets' tasks; the runner will pass the same `--sets`.
    if ($plan.scope.sets.Count -eq 0) { throw "preflight reports an empty scope for -Sets $setsOfScope - refusing" }
    $expectedTasks = $plan.scope.tasks
    $missing = @($setList | Where-Object { $plan.scope.sets -notcontains $_ })
    if ($missing.Count -gt 0) { throw "preflight scope is missing requested set(s) $($missing -join ', ') - refusing" }
  } elseif ($plan.scope.tasks -ne $expectedTasks) {
    throw "preflight scope has $($plan.scope.tasks) task(s); expected $expectedTasks for '$Scope' - refusing"
  }
  if ($taskList.Count -gt 0) {
    if ($plan.scope.taskIds.Count -ne $taskList.Count) {
      throw "preflight selected $($plan.scope.taskIds.Count) task(s); expected $($taskList.Count) from -Tasks - refusing"
    }
    $missing = @($taskList | Where-Object { $plan.scope.taskIds -notcontains $_ })
    if ($missing.Count -gt 0) { throw "preflight is missing requested task(s) $($missing -join ', ') - refusing" }
    $extra = @($plan.scope.taskIds | Where-Object { $taskList -notcontains $_ })
    if ($extra.Count -gt 0) { throw "preflight selected unrequested task(s) $($extra -join ', ') - refusing" }
    $expectedTasks = $plan.scope.tasks
  }

  # The fit the run will actually get: ONLY against the real pass ledger. There is no fresh-pass
  # alternative and no reset; a scope the recorded caps cannot cover on the ledger is refused here.
  $passCap = $plan.caps.chosenPassCapUsd
  if (-not $plan.caps.fits -or $null -eq $passCap) {
    $hint = if ($plan.caps.batches -ne $null) {
      $fitBatches = @($plan.caps.batches.batches | Where-Object { $_.status -eq 'fits' } | ForEach-Object { $_.set })
      if ($fitBatches.Count -gt 0) {
        "run it as sequential disjoint batches instead, each re-preflighted against the live ledger: " +
          ($fitBatches | ForEach-Object { "-Scope sets -Sets $_" }) -join ' ; '
      } else { 'no batch fits the real ledger either; a larger recorded cap is a separate owner decision' }
    } else {
      'the scope must shrink, or the owner must record a larger cap - a reset is not an option'
    }
    throw ("preflight reports the REAL pass ledger does not cover this scope " +
      "($($plan.caps.ifNoCapFits)). $hint - refusing to run")
  }

  # The ledger the live run reads. It is absolute so LiveRoot and this script cannot disagree about it.
  $ledgerPath = Join-Path (Get-Location) 'benchmark\.out\live-pass.json'
  # Record the ledger's identity before anything runs, so the run's own START line names it. The file is
  # never opened for writing here: this script neither resets nor archives it.
  $ledgerBefore = if (Test-Path -LiteralPath $ledgerPath) {
    (Get-FileHash -Algorithm SHA256 -LiteralPath $ledgerPath).Hash
  } else { 'none' }
  Write-Host ("pass ledger: $ledgerPath (sha256 $ledgerBefore, cap " + $(if ($null -eq $passCap) { 'n/a' } else { $passCap }) + ', shared - never reset)')

  if (-not $Live) {
    Write-Host ""
    Write-Host "a live restart is a separate, explicitly authorised action:"
    if ($Scope -eq 'sets') {
      Write-Host "  .\scripts\run-dev-restart.ps1 -Scope sets -Sets $setsOfScope -Live -Out $Out"
    } else {
      Write-Host "  .\scripts\run-dev-restart.ps1 -Scope $Scope -Live -Out $Out"
    }
    exit 0
  }

  # Live: the recorded routes, the bounded budget, the recorded caps.
  $log = "$Out/runner.log"
  New-Item -ItemType Directory -Force -Path $Out | Out-Null
  . .\scripts\live-d-env.ps1 *> $null

  # The recorded caps, read from the plan - never raised here. The route cap is the explicit parameter
  # (default $0.115); the pass cap always comes from the plan.
  $env:LIVE_PASS_CAP_USD = [string]$passCap
  $env:LIVE_BUDGET_CAP_USD = [string]$RouteCap
  $env:LIVE_BUDGET_TOKENS = '800000'
  $env:LIVE_AGENT_MAX_TOKENS = [string]$MaxTokens
  $env:LIVE_AGENT_MAX_REVISIONS = '2'
  $env:LIVE_REQUEST_TIMEOUT_MS = '600000'
  $env:LIVE_ROOT = Join-Path (Get-Location) ($Out -replace '/', '\')
  # router@2 is router@1 with the untested-pass climb on, for the reason the 52-task dev run showed: 18
  # of its 26 acceptance failures were accepted on green checks in a repository with no tests of its own
  # (docs/evidence/semester-2026-11-25/DEV-52-REMEDIATION-2026-11-27.md). The recorded routes are
  # unchanged and the frozen router@1 is untouched.
  $env:LIVE_ROUTER_RULES = 'benchmark/routers/router-2.json'
  $env:LIVE_ACCEPTANCE_IMAGE = 'buildasaas-acceptance:2-f4f83541'
  # Re-assert after the recorded env is loaded: the run must not depend on that script choosing to leave
  # these unset. The START line below names both, so the recorded route says what actually ran.
  $env:LIVE_PYTHON_ACCEPTANCE_IMAGE = 'buildasaas-semester-python:3.12'
  $env:MODEL_REASONING_EFFORT = $ReasoningEffort

  if ($env:LIVE_MODEL -ne '1' -or
      $env:MODEL_NAME -ne 'deepseek/deepseek-v4.1-flash' -or
      $env:REVIEW_MODEL_NAME -ne 'z-ai/glm-5.3-flash') {
    throw 'Unexpected model route: the restart must run deepseek/deepseek-v4.1-flash with z-ai/glm-5.3-flash'
  }
  $reasoningLabel = if ([string]::IsNullOrWhiteSpace($env:MODEL_REASONING_EFFORT)) { 'default' } else { $env:MODEL_REASONING_EFFORT }
  $taskLabel = if ($taskList.Count -eq 0) { 'all' } else { $taskList -join ',' }
  $taskArg = if ($taskList.Count -gt 0) { @('--tasks', ($taskList -join ',')) } else { @() }

  "START $(Get-Date -Format o) commit=$(git rev-parse HEAD) scope=$Scope split=dev config=D repeats=1 " +
    "environment=sandbox pass_cap=$($env:LIVE_PASS_CAP_USD) route_cap=$RouteCap budget_tokens=800000 " +
    "max_tokens=$MaxTokens ledger_sha256_before=$ledgerBefore coder=$env:MODEL_NAME reviewer=$env:REVIEW_MODEL_NAME " +
    "reasoning_effort=$reasoningLabel python_image=$env:LIVE_PYTHON_ACCEPTANCE_IMAGE " +
    "router=router@2 sets=$setsOfScope tasks=$taskLabel" | Set-Content $log -Encoding UTF8
  $ErrorActionPreference = 'Continue'
  & node benchmark/dist/cli.js run --corpus semester --split dev `
    --sets $setsOfScope @taskArg --config D --executor live `
    --environment sandbox --confirm-live --repeats 1 --out $Out >> $log 2>&1
  $rc = $LASTEXITCODE
  "EXIT=$rc END=$(Get-Date -Format o)" | Add-Content $log
  exit $rc
} catch {
  if ($log) { "LAUNCH_FAILED: $($_.Exception.GetType().Name): $($_.Exception.Message)" | Add-Content $log }
  throw
} finally {
  # Dispose the lock on normal completion and on any error. DeleteOnClose makes the close itself remove
  # the file, so there is no separate delete that could remove a lock a new launcher acquired in between.
  if ($null -ne $lockStream) {
    try { $lockStream.Dispose() } catch { }
  }
  Pop-Location
}
