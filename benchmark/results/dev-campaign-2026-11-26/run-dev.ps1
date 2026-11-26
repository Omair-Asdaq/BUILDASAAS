$ErrorActionPreference='Stop'
Set-Location -LiteralPath 'C:\Users\abort\Desktop\projectts\AI SAAS BUILDER\BUILDASAAS-pdf-proposal-completion'
$out='benchmark/results/dev-campaign-2026-11-26'
$log="$out/runner.log"
try {
  . .\scripts\live-d-env.ps1 *> $null
  $env:LIVE_PASS_CAP_USD='12.56'
  $env:LIVE_BUDGET_CAP_USD='0.115'
  if($env:LIVE_MODEL -ne '1'){throw 'Live execution was not enabled by the configured route loader'}
  "START $(Get-Date -Format o) commit=$(git rev-parse HEAD) split=dev config=D repeats=1 environment=sandbox pass_cap=12.56 route_cap=0.115 owner_authorized=2026-11-26" | Set-Content $log -Encoding UTF8
  $ErrorActionPreference='Continue'
  & node benchmark/dist/cli.js run --corpus semester --split dev --config D --executor live --environment sandbox --confirm-live --repeats 1 --out $out >> $log 2>&1
  $rc=$LASTEXITCODE
  "EXIT=$rc END=$(Get-Date -Format o)" | Add-Content $log
  exit $rc
} catch {
  "LAUNCH_FAILED: $($_.Exception.GetType().Name)" | Add-Content $log
  exit 1
}
