# Opt-in prewarm for a new, trusted Win64 worktree on a non-CoW volume.
# Run from the new checkout immediately after prepare-worktree.mjs. The
# primary profile must be idle during copying. Never use downloaded targets.
[CmdletBinding()]
param([ValidateRange(0, 300)][int]$WaitSeconds = 0)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'This helper requires Windows x64'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$common = git -C $root rev-parse --path-format=absolute --git-common-dir
if ($LASTEXITCODE -or !$common -or [IO.Path]::GetFileName($common) -ne '.git') {
    throw 'Cannot identify the primary checkout'
}
$primary = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($common))
if ($primary -eq $root -or ![IO.File]::Exists("$root\.git")) { throw 'Linked worktree required' }
$src = "$primary\design-studio\target\desktop-dev"
$target = "$root\design-studio\target"
$dest = "$target\desktop-dev"

function Assert-LocalPath([string]$Path) {
    if ($Path.StartsWith('\\') -or [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path)).DriveType -ne 'Fixed') {
        throw 'Local fixed volumes required'
    }
    while ($Path) {
        if ((Test-Path -LiteralPath $Path) -and
            ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Linked targets are not eligible'
        }
        $Path = [IO.Path]::GetDirectoryName($Path)
    }
}
Assert-LocalPath $src
Assert-LocalPath $target
if (Test-Path -LiteralPath $dest) { throw 'Destination profile already exists' }
function Assert-CompatibleWorkspace {
    foreach ($file in '.cargo\config.toml', 'design-studio\Cargo.lock', 'design-studio\Cargo.toml') {
        $a = [IO.File]::ReadAllText("$primary\$file").Replace([string][char]13, '')
        $b = [IO.File]::ReadAllText("$root\$file").Replace([string][char]13, '')
        if ($a -cne $b) { throw 'Workspace build inputs differ' }
    }
}
Assert-CompatibleWorkspace

# Cargo owns freshness checks. Only packages exclusively from registries
# are eligible. A same-named path or git package excludes the whole name.
$packages = @{}
$lock = [IO.File]::ReadAllText("$root\design-studio\Cargo.lock")
foreach ($block in ($lock -split '(?m)^\[\[package\]\]')) {
    if ($block -notmatch '(?m)^name = "([a-zA-Z0-9_-]+)"') { continue }
    $name = $Matches[1]
    if ($block -notmatch '(?m)^source = "registry\+') { $packages[$name] = $false }
    elseif (!$packages.ContainsKey($name)) { $packages[$name] = $true }
}

$stage = "$target\seed-$([guid]::NewGuid())"
$stats = @{ bytes = 0L; files = 0 }
function Copy-RegistryFile([string]$File) {
    $info = [IO.FileInfo]::new($File)
    if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link in artifact tree' }
    $stats.bytes += $info.Length
    $stats.files++
    if ($stats.bytes -gt 10GB -or $stats.files -gt 100000) { throw 'Registry copy budget exceeded' }
    $to = $stage + $File.Substring($src.Length)
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)) | Out-Null
    # Win32 CopyFile preserves modification times. Never share writable
    # hardlinks between independent Cargo instances.
    [IO.File]::Copy($File, $to)
}
function Copy-RegistryDirectory([string]$Folder, [int]$Depth) {
    if ($Depth -gt 16 -or ([IO.File]::GetAttributes($Folder) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected registry output directory'
    }
    foreach ($file in [IO.Directory]::EnumerateFiles($Folder)) {
        if ($file -notmatch '\.(pdb|ilk|obj)$') { Copy-RegistryFile $file }
    }
    foreach ($child in [IO.Directory]::EnumerateDirectories($Folder)) {
        Copy-RegistryDirectory $child ($Depth + 1)
    }
}

$handles = @()
try {
    # Release the whole set before sleeping. Holding even one of these
    # locks could block the build we are waiting for. Only retry Win32
    # sharing/lock violations, before creating any staging directory.
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        try {
            foreach ($file in '.cargo-lock', '.cargo-artifact-lock', '.cargo-build-lock') {
                Assert-LocalPath "$src\$file"
                $handles += [IO.File]::Open("$src\$file", 'Open', 'Read', 'None')
            }
            break
        } catch {
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [IO.IOException] -or ($cause.HResult -band 0xffff) -notin 32,33) { throw }
            foreach ($handle in $handles) { $handle.Dispose() }
            $handles = @()
            $remaining = $WaitSeconds * 1000 - $watch.ElapsedMilliseconds
            if ($remaining -le 0) { throw 'Primary Cargo profile is busy' }
            Start-Sleep -Milliseconds ([Math]::Min([long]250, $remaining))
        }
    }
    Assert-LocalPath $target
    if (Test-Path -LiteralPath $dest) { throw 'Destination profile already exists' }
    Assert-CompatibleWorkspace
    if ($lock -cne [IO.File]::ReadAllText("$root\design-studio\Cargo.lock")) { throw 'Lockfile changed during prewarm' }
    foreach ($dir in 'deps', 'build', '.fingerprint') { Assert-LocalPath "$src\$dir" }
    $ids = @{}
    foreach ($folder in [IO.Directory]::EnumerateDirectories("$src\.fingerprint")) {
        $name = [IO.Path]::GetFileName($folder)
        if ($name -notmatch '^(.+)-([a-f0-9]{16})$' -or !$packages[$Matches[1]]) { continue }
        $ids[$Matches[2]] = $true
        Copy-RegistryDirectory $folder 0
        if ([IO.Directory]::Exists("$src\build\$name")) { Copy-RegistryDirectory "$src\build\$name" 0 }
    }
    $libs = 0
    foreach ($file in [IO.Directory]::EnumerateFiles("$src\deps")) {
        if ([IO.Path]::GetFileName($file) -notmatch '-([a-f0-9]{16})\.(d|rmeta|rlib|lib|dll(\.(lib|exp))?)$' -or
            !$ids[$Matches[1]]) { continue }
        Copy-RegistryFile $file
        $libs++
    }
    if (!$libs) { throw 'No matching registry artifacts' }
    [IO.Directory]::Move($stage, $dest)
    $stats | ConvertTo-Json -Compress
} finally {
    foreach ($handle in $handles) { $handle.Dispose() }
    if ([IO.Directory]::Exists($stage) -and [IO.Path]::GetDirectoryName($stage) -eq $target) {
        Assert-LocalPath $stage
        [IO.Directory]::Delete($stage, $true)
    }
}
