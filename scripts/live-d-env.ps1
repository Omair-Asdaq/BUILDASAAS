#Requires -Version 5.1
<#
  Sets the environment for the C-revised (configuration D) dev pass, in THIS process only.

  D has TWO routes: the coder (deepseek) and an INDEPENDENT reviewer/QA. The reviewer must be a
  different model family, so this uses z-ai/glm-5.3-flash (family zai) at its published rate
  ($0.15 in / $0.50 out per 1M). Both routes are openai-compatible through the same proxy.

  The key is read from ~/.commandcode/auth.json and never printed, echoed or written to a tracked file.
  Dot-source it (`. .\scripts\live-d-env.ps1`) then run the CLI.

  Budget, stated before the call:
    - 12 dev tasks x 1 config x 1 repeat x 2 routes x $0.115 cap = $2.76 worst case
    - the pass ledger holds $0.264159; pass ceiling $3.10 => worst case $3.024159 <= $3.10
    - additional spend since the resume began ($0.111882) is at most $2.912277, under the $3 cap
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

# The coder: deepseek at its peak bounds, so a reservation never understates the bill.
$env:LIVE_MODEL = '1'
$env:MODEL_PROVIDER = 'openai'
$env:MODEL_BASE_URL = 'https://api.commandcode.ai/provider'
$env:MODEL_NAME = 'deepseek/deepseek-v4.1-flash'
$env:MODEL_FAMILY = 'deepseek'
$env:MODEL_API_KEY = $key
$env:MODEL_PRICE_IN = '0.30'
$env:MODEL_PRICE_OUT = '1.20'

# The independent reviewer/QA: a different vendor, so D's review is independent for real.
$env:REVIEW_MODEL_PROVIDER = 'openai'
$env:REVIEW_MODEL_BASE_URL = 'https://api.commandcode.ai/provider'
$env:REVIEW_MODEL_NAME = 'z-ai/glm-5.3-flash'
$env:REVIEW_MODEL_FAMILY = 'zai'
$env:REVIEW_MODEL_API_KEY = $key
$env:REVIEW_MODEL_PRICE_IN = '0.15'
$env:REVIEW_MODEL_PRICE_OUT = '0.50'

$env:LIVE_AGENT_IMAGE = 'buildasaas-acceptance:2'
$env:LIVE_ACCEPTANCE_IMAGE = 'buildasaas-acceptance:2'
$env:LIVE_AGENT_CHECKS = '[["node","/opt/acceptance/check.mjs"],["node","/opt/acceptance/suite.mjs"]]'
$env:LIVE_ACCEPTANCE_COMMAND = '["node","/opt/acceptance/run.mjs"]'
# The operative token budget: 800000/run held (what the 42f92cf dev-restart ran under), a 24576
# per-completion ceiling, a 2-revision bound, and the unchanged 600000 ms request timeout. These match
# what scripts/run-dev-restart.ps1 applies; a live run must not silently run a smaller budget.
$env:LIVE_AGENT_MAX_TOKENS = '24576'
$env:LIVE_AGENT_MAX_REVISIONS = '2'
$env:LIVE_BUDGET_TOKENS = '800000'
$env:LIVE_REQUEST_TIMEOUT_MS = '600000'

# D has memory and lessons: it starts every run from the frozen, dev-only lessons file.
$env:LIVE_LESSONS = (Join-Path (Get-Location) 'benchmark\lessons\lessons.json')
# D routes adaptively, so it needs the pre-registered rules file (the same one a test keeps equal to the
# runtime's own defaults).
$env:LIVE_ROUTER_RULES = (Join-Path (Get-Location) 'benchmark\routers\router-1.json')

# Two routes, so a run's worst case is twice the per-route cap.
$env:LIVE_BUDGET_CAP_USD = '0.115'
$env:LIVE_PASS_CAP_USD = '3.10'

$env:LIVE_ROOT = (Join-Path (Get-Location) 'benchmark\.out\live-runs-d')

Write-Host ("C-revised env set: coder=" + $env:MODEL_NAME + " reviewer=" + $env:REVIEW_MODEL_NAME +
  " route cap=$" + $env:LIVE_BUDGET_CAP_USD + " pass cap=$" + $env:LIVE_PASS_CAP_USD +
  " (key loaded, never printed)")
