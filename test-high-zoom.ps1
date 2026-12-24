# Windows entry point for the shared high-zoom runner.
# The selectable cases and their Vitest configuration live in test-high-zoom.sh.
# Git for Windows supplies bash.exe; without it this script fails closed with a
# reason instead of pretending the suite ran.
$ErrorActionPreference = 'Stop'
# WSL's system32 launcher cannot run a Git Bash script with Windows paths.
$git = (Get-Command git.exe -ErrorAction SilentlyContinue).Source
$candidates = @(
  if ($git) { Join-Path (Split-Path (Split-Path $git)) 'bin\bash.exe' }
  if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'Git\bin\bash.exe' }
  if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'Git\bin\bash.exe' }
  if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\Git\bin\bash.exe' }
  (Get-Command bash.exe -All -ErrorAction SilentlyContinue).Source
)
$bash = $candidates | Where-Object {
  $_ -and $_ -notmatch '\\(System32|WindowsApps)\\bash\.exe$' -and (Test-Path -LiteralPath $_ -PathType Leaf)
} | Select-Object -First 1
if (-not $bash) {
  Write-Error -ErrorAction Continue 'bash.exe (Git for Windows) is required by test-high-zoom.ps1. Install Git for Windows, or run the Vitest case directly: bun run --cwd frontend/design-client test --config camera-handoff.vitest.config.ts'
  exit 2
}
& $bash (Join-Path $PSScriptRoot 'test-high-zoom.sh') @args
exit $LASTEXITCODE