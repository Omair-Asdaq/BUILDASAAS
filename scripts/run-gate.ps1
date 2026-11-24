#Requires -Version 5.1
<#
  Runs one verification gate and captures its raw evidence into docs/evidence/semester-2026-11-24:
  a .log with the exact command, start/end timestamps (ISO-8601 with offset) and the exit code, and
  the command's own stdout/stderr verbatim (secrets are never printed by any gate; a post-run scan
  asserts the provider key does not appear).

  Usage: powershell -NoProfile -File scripts/run-gate.ps1 -Name build -Command "pnpm build"
#>
param(
  [Parameter(Mandatory = $true)][string]$Name,
  [Parameter(Mandatory = $true)][string]$Command,
  [string]$EvidenceDir = "docs/evidence/semester-2026-11-24"
)
$ErrorActionPreference = 'Continue'
$out = Join-Path $EvidenceDir ("{0}.log" -f $Name)
$start = (Get-Date).ToString('o')
"=== gate: $Name ===" | Out-File -FilePath $out -Encoding utf8
"start: $start" | Out-File -FilePath $out -Append -Encoding utf8
"command: $Command" | Out-File -FilePath $out -Append -Encoding utf8
"--- output ---" | Out-File -FilePath $out -Append -Encoding utf8
# Run in the current directory; capture both streams merged, as a verifier would read them.
cmd /c "$Command 2>&1" | Out-File -FilePath $out -Append -Encoding utf8
$code = $LASTEXITCODE
$end = (Get-Date).ToString('o')
"--- end ---" | Out-File -FilePath $out -Append -Encoding utf8
"end: $end" | Out-File -FilePath $out -Append -Encoding utf8
"exitCode: $code" | Out-File -FilePath $out -Append -Encoding utf8
Write-Host ("{0}: exit={1} -> {2}" -f $Name, $code, $out)
exit $code
