$ErrorActionPreference='Stop'
Set-Location -LiteralPath 'C:\Users\abort\Desktop\projectts\AI SAAS BUILDER\BUILDASAAS-pdf-proposal-completion'
$out='benchmark/results/dev-campaign-free-stream-2026-11-26'
$log="$out/runner.log"
try {
  . .\scripts\live-d-env.ps1 *> $null
  $env:LIVE_ALLOW_FREE_MODELS='1'
  $env:MODEL_STREAM='1'
  $env:REVIEW_MODEL_STREAM='1'
  $env:LIVE_PASS_CAP_USD='12.56'
  $env:MODEL_NAME='recursive/flint-v1.0:free'
  $env:MODEL_FAMILY='recursive'
  $env:REVIEW_MODEL_NAME='stealth/glyph-cluster:free'
  $env:REVIEW_MODEL_FAMILY='stealth'
  $env:MODEL_PRICE_IN='0'
  $env:MODEL_PRICE_OUT='0'
  $env:REVIEW_MODEL_PRICE_IN='0'
  $env:REVIEW_MODEL_PRICE_OUT='0'
  $env:LIVE_ROOT=Join-Path (Get-Location) 'benchmark\.out\live-runs-d-free-stream-2026-11-26'
  if($env:LIVE_MODEL -ne '1' -or $env:MODEL_NAME -notlike '*:free' -or $env:REVIEW_MODEL_NAME -notlike '*:free'){throw 'Invalid free configuration'}
  "START $(Get-Date -Format o) commit=$(git rev-parse HEAD) split=dev config=D repeats=1 environment=sandbox coder=$env:MODEL_NAME reviewer=$env:REVIEW_MODEL_NAME rates=0 streaming=both subset=semester-deployment-maintenance owner_authorized=2026-11-26" | Set-Content $log -Encoding UTF8
  $ErrorActionPreference='Continue'
  & node benchmark/dist/cli.js run --corpus semester --split dev --sets semester-deployment-maintenance --config D --executor live --environment sandbox --confirm-live --repeats 1 --out $out >> $log 2>&1
  $rc=$LASTEXITCODE
  "EXIT=$rc END=$(Get-Date -Format o)" | Add-Content $log
  exit $rc
} catch {
  "LAUNCH_FAILED: $($_.Exception.GetType().Name)" | Add-Content $log
  exit 1
}
