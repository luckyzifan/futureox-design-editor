# Windows entry point for the shared new-feature runner.
# The selectable cases live in test-new-features.sh. Git for Windows supplies
# bash.exe; without it this script fails closed with a reason.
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
  Write-Error 'bash.exe (Git for Windows) is required by test-new-features.ps1. Install Git for Windows, or run the selected Vitest files directly.'
  exit 2
}
& $bash (Join-Path $PSScriptRoot 'test-new-features.sh') @args
exit $LASTEXITCODE