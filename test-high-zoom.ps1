# Windows entry point for the shared high-zoom runner.
# The selectable cases and their Vitest configuration live in test-high-zoom.sh.
# Git for Windows supplies bash.exe; without it this script fails closed with a
# reason instead of pretending the suite ran.
$ErrorActionPreference = 'Stop'
$bash = (Get-Command bash.exe -ErrorAction SilentlyContinue).Source
if (-not $bash) {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'Git\bin\bash.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Git\bin\bash.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Git\bin\bash.exe')
  )
  $bash = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $bash) {
  Write-Error 'bash.exe (Git for Windows) is required by test-high-zoom.ps1. Install Git for Windows, or run the Vitest case directly: bun run --cwd frontend/design-client test --config camera-handoff.vitest.config.ts'
  exit 2
}
& $bash (Join-Path $PSScriptRoot 'test-high-zoom.sh') @args
exit $LASTEXITCODE