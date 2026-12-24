# Windows entry point for the shared new-feature runner.
# The selectable cases live in test-new-features.sh. Git for Windows supplies
# bash.exe; without it this script fails closed with a reason.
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
  Write-Error -ErrorAction Continue 'bash.exe (Git for Windows) is required by test-new-features.ps1. Install Git for Windows, or run the selected Vitest files directly.'
  exit 2
}
& $bash (Join-Path $PSScriptRoot 'test-new-features.sh') @args
exit $LASTEXITCODE