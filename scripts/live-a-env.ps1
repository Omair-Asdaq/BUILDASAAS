#Requires -Version 5.1
<#
  Sets the environment for a paid benchmark pass, in THIS process only.

  The key is read from ~/.commandcode/auth.json and never printed, echoed, written to a tracked file,
  or passed on a command line that a shell history would keep. Dot-source this file
  (`. .\scripts\live-a-env.ps1`) so the variables survive into the calling shell, then run the CLI.

  Every value here is stated in the pass record (docs/EVALUATION-BENCHMARK.md, benchmark/results/):
  model deepseek/deepseek-v4.1-flash, provider openai, peak-bound rates $0.30 in / $1.20 out per 1M,
  acceptance image buildasaas-acceptance:2, one capped route (A has no reviewer).
#>
$ErrorActionPreference = 'Stop'

$authPath = Join-Path $env:USERPROFILE '.commandcode\auth.json'
if (-not (Test-Path $authPath)) {
  throw "no credential at $authPath; a live run needs MODEL_API_KEY"
}
$key = (Get-Content $authPath -Raw | ConvertFrom-Json).apiKey
if ([string]::IsNullOrWhiteSpace($key)) {
  throw "auth.json has no apiKey"
}

$env:LIVE_MODEL = '1'
$env:MODEL_PROVIDER = 'openai'
$env:MODEL_BASE_URL = 'https://api.commandcode.ai/provider'
$env:MODEL_NAME = 'deepseek/deepseek-v4.1-flash'
$env:MODEL_FAMILY = 'deepseek'
$env:MODEL_API_KEY = $key
# Peak bounds from https://commandcode.ai/models, recorded so a reservation never understates the bill.
$env:MODEL_PRICE_IN = '0.30'
$env:MODEL_PRICE_OUT = '1.20'

# A has no reviewer, so the whole REVIEW_MODEL_* group must be absent, not partially set.
foreach ($name in @(
    'REVIEW_MODEL_PROVIDER', 'REVIEW_MODEL_BASE_URL', 'REVIEW_MODEL_NAME', 'REVIEW_MODEL_API_KEY',
    'REVIEW_MODEL_FAMILY', 'REVIEW_MODEL_PRICE_IN', 'REVIEW_MODEL_PRICE_OUT'
  )) {
  Remove-Item "env:$name" -ErrorAction SilentlyContinue
}

$env:LIVE_AGENT_IMAGE = 'buildasaas-acceptance:2'
$env:LIVE_ACCEPTANCE_IMAGE = 'buildasaas-acceptance:2'
$env:LIVE_AGENT_CHECKS = '[["node","/opt/acceptance/check.mjs"],["node","/opt/acceptance/suite.mjs"]]'
$env:LIVE_ACCEPTANCE_COMMAND = '["node","/opt/acceptance/run.mjs"]'
$env:LIVE_AGENT_MAX_TOKENS = '32768'
$env:LIVE_AGENT_MAX_REVISIONS = '2'
$env:LIVE_BUDGET_TOKENS = '400000'
$env:LIVE_REQUEST_TIMEOUT_MS = '600000'

# The caps. One route for A, so a run's worst case is the per-route cap. The pass ceiling is a hard
# refusal gate checked before the first call, not a spend target.
$env:LIVE_BUDGET_CAP_USD = '0.35'
$env:LIVE_PASS_CAP_USD = '6.00'

$env:LIVE_ROOT = (Join-Path (Get-Location) 'benchmark\.out\live-runs')

Write-Host ("live environment set: model=" + $env:MODEL_NAME + " family=" + $env:MODEL_FAMILY +
  " route cap=$" + $env:LIVE_BUDGET_CAP_USD + " pass cap=$" + $env:LIVE_PASS_CAP_USD +
  " (key loaded, never printed)")
