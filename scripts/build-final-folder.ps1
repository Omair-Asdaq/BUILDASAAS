$ErrorActionPreference = 'Stop'
$root = 'C:\Users\abort\Desktop\projectts\AI SAAS BUILDER\BUILDASAAS-pdf-proposal-completion'
$final = Join-Path $root 'FINAL'
$dirs = @('00_READ_FIRST', '01_COMMANDS', '02_PROPOSAL', '03_RESULTS', '03_RESULTS\superseded', '04_EVIDENCE', '05_SOURCE')
foreach ($d in $dirs) { New-Item -ItemType Directory -Force -Path (Join-Path $final $d) | Out-Null }

$results = [ordered]@{
  'C-revised-D' = 'semester-test-2026-11-28'
  'F-extra' = 'semester-test-F-2026-11-28'
  'no-memory' = 'semester-test-ablation-no-memory-2026-11-29'
  'no-governance' = 'semester-test-ablation-no-governance-2026-11-29'
  'no-research' = 'semester-test-ablation-no-research-2026-11-29'
  'A' = 'semester-test-A-2026-11-30'
  'B-full' = 'semester-test-B-2026-11-30-full'
  'no-independent' = 'semester-test-ablation-no-independent-reviewer-2026-11-30c'
}
foreach ($k in $results.Keys) {
  $src = Join-Path $root ('benchmark\results\' + $results[$k])
  $dst = Join-Path (Join-Path $final '03_RESULTS') $k
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  foreach ($f in 'summary.json', 'results.json', 'results.partial.jsonl') {
    $s = Join-Path $src $f
    if (Test-Path $s) { Copy-Item $s (Join-Path $dst $f) -Force }
  }
}

$sup = [ordered]@{
  'B-original-invalid' = 'semester-test-B-2026-11-30'
  'B-from170-superseded' = 'semester-test-B-2026-11-30-from170'
  'no-independent-old-invalid' = 'semester-test-ablation-no-independent-reviewer-2026-11-29'
  'no-independent-debug' = 'semester-test-ablation-no-independent-reviewer-debug4'
}
foreach ($k in $sup.Keys) {
  $src = Join-Path $root ('benchmark\results\' + $sup[$k])
  if (Test-Path $src) {
    $dst = Join-Path (Join-Path $final '03_RESULTS\superseded') $k
    Copy-Item $src $dst -Recurse -Force
  }
}

foreach ($f in 'Agentic_Engineering_System_Proposal.docx', 'source.txt', 'proposal-extracted.txt', 'requirements.json', 'traceability.json', 'TECHNICAL-REPORT.md', 'RATER-PROTOCOL.md', 'RATER-SHEET.template.json', 'DEMO-GUIDE.md') {
  $s = Join-Path $root ('docs\proposal-pdf\' + $f)
  if (Test-Path $s) { Copy-Item $s (Join-Path (Join-Path $final '02_PROPOSAL') $f) -Force }
}

foreach ($f in 'FREEZE.json', 'checksums.json', 'split.json') {
  $s = Join-Path $root ('benchmark\semester\' + $f)
  if (Test-Path $s) { Copy-Item $s (Join-Path (Join-Path $final '04_EVIDENCE') $f) -Force }
}
$adapt = Join-Path $root 'benchmark\.out\adapt-final-151\freeze.json'
if (Test-Path $adapt) { Copy-Item $adapt (Join-Path (Join-Path $final '04_EVIDENCE') 'adaptation-freeze.json') -Force }
$evidence = Join-Path $root 'docs\evidence'
if (Test-Path $evidence) { Copy-Item $evidence (Join-Path (Join-Path $final '04_EVIDENCE') 'semester-evidence') -Recurse -Force }

# Source archive: the working tree, without dependencies, VCS, generated run trees or this folder.
$sourceStage = Join-Path $final '05_SOURCE\BUILDASAAS-src'
if (Test-Path $sourceStage) { Remove-Item $sourceStage -Recurse -Force }
$exclude = @(
  (Join-Path $root 'node_modules'),
  (Join-Path $root '.git'),
  (Join-Path $root '.turbo'),
  (Join-Path $root 'FINAL'),
  (Join-Path $root 'deliverable')
)
$robocopyArgs = @($root, $sourceStage, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1', '/XD') + $exclude + @(
  (Join-Path $root 'benchmark\.out'),
  (Join-Path $root 'benchmark\results')
)
& robocopy @robocopyArgs | Out-Null
$zip = Join-Path $final '05_SOURCE\BUILDASAAS-source.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $sourceStage '*') -DestinationPath $zip -CompressionLevel Optimal
Remove-Item $sourceStage -Recurse -Force

Get-ChildItem $final -Recurse -File | Measure-Object | Select-Object -ExpandProperty Count
