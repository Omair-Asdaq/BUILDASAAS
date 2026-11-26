$ErrorActionPreference='Stop'
Set-Location -LiteralPath 'C:\Users\abort\Desktop\projectts\AI SAAS BUILDER\BUILDASAAS-pdf-proposal-completion'
$out='benchmark/results/dev-campaign-deepseek-resume-2026-11-26'
$log="$out/runner.log"
try {
  . .\scripts\live-d-env.ps1 *> $null
  $env:LIVE_PASS_CAP_USD='12.56'
  $env:LIVE_BUDGET_CAP_USD='0.115'
  $env:MODEL_STREAM='1'
  $env:REVIEW_MODEL_STREAM='1'
  $env:LIVE_ROOT=Join-Path (Get-Location) 'benchmark\.out\live-runs-d-deepseek-resume-2026-11-26'
  if($env:LIVE_MODEL -ne '1' -or $env:MODEL_NAME -ne 'deepseek/deepseek-v4.1-flash' -or $env:REVIEW_MODEL_NAME -ne 'z-ai/glm-5.3-flash'){throw 'Unexpected model route'}
  "START $(Get-Date -Format o) commit=$(git rev-parse HEAD) split=dev config=D repeats=1 environment=sandbox pass_cap=12.56 route_cap=0.115 coder=$env:MODEL_NAME reviewer=$env:REVIEW_MODEL_NAME streaming=both sets=semester-research,semester-repeated-pattern owner_authorized=2026-11-26" | Set-Content $log -Encoding UTF8
  $ErrorActionPreference='Continue'
  & node benchmark/dist/cli.js run --corpus semester --split dev --sets semester-research,semester-repeated-pattern --config D --executor live --environment sandbox --confirm-live --repeats 1 --out $out >> $log 2>&1
  $rc=$LASTEXITCODE
  "EXIT=$rc END=$(Get-Date -Format o)" | Add-Content $log
  exit $rc
} catch {
  "LAUNCH_FAILED: $($_.Exception.GetType().Name)" | Add-Content $log
  exit 1
}
