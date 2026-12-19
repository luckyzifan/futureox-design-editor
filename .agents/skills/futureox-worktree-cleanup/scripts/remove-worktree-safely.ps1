<#
.SYNOPSIS
    Remove git worktrees on Windows without following NTFS junctions or symlinks into other checkouts.

.DESCRIPTION
    Worktrees in this project have been wired up with directory junctions that point
    node_modules, public/kernel and src/generated back into the main checkout.
    "git worktree remove --force" follows such links and deletes the target's contents.

    For every directory this script:
      1. refuses the main worktree, directories that are not worktrees, and directories
         that a running process still names in its command line;
      2. records backup refs for the branch tip and, when the tree is dirty, a snapshot
         commit of the uncommitted work (a dirty tree requires -Force);
      3. deletes reparse points as links and never descends into them;
      4. prunes the worktree registration.

    The branch itself is left in place.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File remove-worktree-safely.ps1 D:\src\app-wt-a D:\src\app-wt-b -WhatIf
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File remove-worktree-safely.ps1 D:\src\app-wt-a -Force
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File remove-worktree-safely.ps1 D:\src\app-wt-a -Leftover -Repo D:\src\app
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Path,
    # Further worktree directories, given as additional positional arguments.
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$More,
    # Main repository to consult for the worktree list and to prune. Derived from the worktree when omitted.
    [string]$Repo,
    # The directory is what is left of a worktree that git can no longer read. Requires -Repo when it is not listed.
    [switch]$Leftover,
    # Allow removal of a worktree with uncommitted changes (they are snapshotted to a backup ref first).
    [switch]$Force,
    # Do not refuse when a running process names the directory in its command line.
    [switch]$SkipProcessCheck
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$scriptName = Split-Path $PSCommandPath -Leaf

function ConvertTo-NormalizedPath([string]$text) {
    return [System.IO.Path]::GetFullPath($text).TrimEnd('\')
}

function Invoke-Git([string]$cwd, [string[]]$gitArgs) {
    # Native stderr must not become a terminating error, so the preference is relaxed only for the call.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & git -C $cwd @gitArgs 2>&1
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }
    $lines = @($out | ForEach-Object { $_.ToString() })
    if ($code -ne 0) {
        throw "git $($gitArgs -join ' ') failed in ${cwd} (exit $code): $($lines -join ' ')"
    }
    return $lines
}

function Test-GitWorktree([string]$target) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & git -C $target rev-parse --verify --quiet HEAD 2>$null | Out-Null
        return ($LASTEXITCODE -eq 0)
    }
    finally {
        $ErrorActionPreference = $previous
    }
}

function Test-IgnoredByGit([string]$cwd, [string]$relativePath) {
    # check-ignore exits 0 for an ignored path and 1 for any other; a different code means it could not answer.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & git -C $cwd check-ignore --quiet -- $relativePath 2>$null | Out-Null
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0 -and $code -ne 1) {
        throw "git check-ignore failed in ${cwd} (exit $code)"
    }
    return ($code -eq 0)
}

function Get-WorktreeEntries([string]$repoPath) {
    $entries = New-Object System.Collections.Generic.List[object]
    $current = $null
    foreach ($line in @(Invoke-Git $repoPath @('worktree', 'list', '--porcelain'))) {
        if ($line -eq '') {
            if ($null -ne $current) { $entries.Add($current); $current = $null }
            continue
        }
        if ($line.StartsWith('worktree ')) {
            $current = [pscustomobject]@{ Path = (ConvertTo-NormalizedPath ($line.Substring(9) -replace '/', '\')); Branch = $null }
        }
        elseif ($line.StartsWith('branch refs/heads/')) {
            $current.Branch = $line.Substring(18)
        }
    }
    if ($null -ne $current) { $entries.Add($current) }
    return ,$entries
}

function Find-ReferencingProcesses([string]$target) {
    # A build, test, shell or editor that still uses the worktree usually names it in its command line.
    # This script and the processes that launched it name the path too, so they are excluded.
    # Loading the CIM cmdlets must not print anything under -WhatIf.
    $WhatIfPreference = $false
    $pattern = [regex]::Escape($target.ToLowerInvariant()) + '(?![a-z0-9_-])'
    $all = @{}
    foreach ($p in (Get-CimInstance Win32_Process)) { $all[[int]$p.ProcessId] = $p }
    $ancestors = New-Object 'System.Collections.Generic.HashSet[int]'
    $cursor = [int]$PID
    while ($all.ContainsKey($cursor)) {
        if (-not $ancestors.Add($cursor)) { break }
        $cursor = [int]$all[$cursor].ParentProcessId
    }
    $found = New-Object System.Collections.Generic.List[object]
    foreach ($p in $all.Values) {
        if ($ancestors.Contains([int]$p.ProcessId)) { continue }
        $commandLine = [string]$p.CommandLine
        if ($commandLine -eq '') { continue }
        if ($commandLine.IndexOf($scriptName, [StringComparison]::OrdinalIgnoreCase) -ge 0) { continue }
        if ($commandLine.ToLowerInvariant() -match $pattern) { $found.Add($p) }
    }
    return $found.ToArray()
}

function Get-LinkTarget([string]$linkPath) {
    try { return (@((Get-Item -LiteralPath $linkPath -Force).Target) -join ';') } catch { return '?' }
}

function New-BackupRefs([string]$target, [string]$branch, [string]$stamp, [string[]]$excludes, [string[]]$changed) {
    $namespace = "refs/backup/worktree-cleanup-$stamp"
    $name = if ($branch -ne '') { $branch } else { 'detached/' + ((Split-Path $target -Leaf) -replace '[^A-Za-z0-9._/-]', '_') }
    $head = @(Invoke-Git $target @('rev-parse', 'HEAD'))[0]
    Invoke-Git $target @('update-ref', "$namespace/heads/$name", $head, '-m', 'backup before worktree removal') | Out-Null
    [Console]::Out.WriteLine("backup  $namespace/heads/$name")
    if ($changed.Count -eq 0) { return }

    # Stage the uncommitted and untracked work through a private index so the worktree's own index is not touched.
    $gitDir = @(Invoke-Git $target @('rev-parse', '--absolute-git-dir'))[0]
    $privateIndex = Join-Path $gitDir 'worktree-removal-backup.index'
    $specFile = [System.IO.Path]::GetTempFileName()
    $previousIndex = $env:GIT_INDEX_FILE
    try {
        [System.IO.File]::WriteAllLines($specFile, @('.') + $excludes)
        $env:GIT_INDEX_FILE = $privateIndex
        Invoke-Git $target @('read-tree', 'HEAD') | Out-Null
        Invoke-Git $target (@('add', '-A', '--pathspec-from-file', $specFile)) | Out-Null
        $tree = @(Invoke-Git $target @('write-tree'))[0]
        $commit = @(Invoke-Git $target @('commit-tree', $tree, '-p', $head, '-m', 'uncommitted work snapshot before worktree removal'))[0]
        Invoke-Git $target @('update-ref', "$namespace/wip/$name", $commit, '-m', 'backup before worktree removal') | Out-Null
        [Console]::Out.WriteLine("backup  $namespace/wip/$name")
    }
    finally {
        $env:GIT_INDEX_FILE = $previousIndex
        if (Test-Path -LiteralPath $privateIndex) { Remove-Item -LiteralPath $privateIndex -Force }
        if (Test-Path -LiteralPath $specFile) { Remove-Item -LiteralPath $specFile -Force }
    }
}

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WorktreeRemoval
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct FindData
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint SizeHigh;
        public uint SizeLow;
        public uint Reserved0;
        public uint Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string AlternateName;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindFirstFileW(string fileName, out FindData data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool FindNextFileW(IntPtr handle, out FindData data);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FindClose(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool DeleteFileW(string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool RemoveDirectoryW(string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SetFileAttributesW(string name, uint attributes);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFileAttributesW(string name);

    const uint ReadOnly = 0x1;
    const uint Directory = 0x10;
    const uint ReparsePoint = 0x400;
    static readonly IntPtr InvalidHandle = new IntPtr(-1);

    public sealed class Report
    {
        public List<string> RemovedLinks = new List<string>();
        public List<string> Failures = new List<string>();
    }

    // The \\?\ prefix lifts the MAX_PATH limit. Such paths are used verbatim, so they stay absolute.
    static string Prefixed(string path)
    {
        string trimmed = path.TrimEnd('\\');
        if (trimmed.StartsWith(@"\\?\", StringComparison.Ordinal)) return trimmed;
        if (trimmed.StartsWith(@"\\", StringComparison.Ordinal)) return @"\\?\UNC\" + trimmed.Substring(2);
        return @"\\?\" + trimmed;
    }

    // Entries are read before anything below the directory is deleted.
    static List<KeyValuePair<string, uint>> ListEntries(string path)
    {
        List<KeyValuePair<string, uint>> entries = new List<KeyValuePair<string, uint>>();
        FindData data;
        IntPtr handle = FindFirstFileW(Prefixed(path) + @"\*", out data);
        if (handle == InvalidHandle)
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        try
        {
            do
            {
                if (data.Name == "." || data.Name == "..") continue;
                entries.Add(new KeyValuePair<string, uint>(data.Name, data.Attributes));
            } while (FindNextFileW(handle, out data));
        }
        finally { FindClose(handle); }
        return entries;
    }

    static bool Exists(string path)
    {
        return GetFileAttributesW(Prefixed(path)) != 0xFFFFFFFF;
    }

    static void Fail(Report report, string path, string action)
    {
        report.Failures.Add(action + " failed with Win32 error " + Marshal.GetLastWin32Error() + ": " + path);
    }

    // A reparse point (junction, symlink, other) is removed as a link and is never followed.
    static void DeleteEntry(string path, uint attributes, Report report)
    {
        if ((attributes & ReparsePoint) != 0)
        {
            bool removed = (attributes & Directory) != 0 ? RemoveDirectoryW(Prefixed(path)) : DeleteFileW(Prefixed(path));
            if (removed) report.RemovedLinks.Add(path); else Fail(report, path, "unlink");
            return;
        }
        if ((attributes & Directory) != 0)
        {
            DeleteDirectory(path, attributes, report);
            return;
        }
        if ((attributes & ReadOnly) != 0) SetFileAttributesW(Prefixed(path), attributes & ~ReadOnly);
        if (!DeleteFileW(Prefixed(path)) && Exists(path)) Fail(report, path, "delete");
    }

    static void DeleteDirectory(string path, uint attributes, Report report)
    {
        List<KeyValuePair<string, uint>> entries;
        try { entries = ListEntries(path); }
        catch (System.ComponentModel.Win32Exception) { Fail(report, path, "list"); return; }
        foreach (KeyValuePair<string, uint> entry in entries)
        {
            DeleteEntry(path + "\\" + entry.Key, entry.Value, report);
        }
        if ((attributes & ReadOnly) != 0) SetFileAttributesW(Prefixed(path), attributes & ~ReadOnly);
        if (!RemoveDirectoryW(Prefixed(path)) && Exists(path)) Fail(report, path, "remove directory");
    }

    static void CollectLinks(string path, List<string> links)
    {
        List<KeyValuePair<string, uint>> entries;
        try { entries = ListEntries(path); }
        catch (System.ComponentModel.Win32Exception) { return; }
        foreach (KeyValuePair<string, uint> entry in entries)
        {
            string child = path + "\\" + entry.Key;
            if ((entry.Value & ReparsePoint) != 0) { links.Add(child); continue; }
            if ((entry.Value & Directory) != 0) CollectLinks(child, links);
        }
    }

    public static string[] FindLinks(string root)
    {
        List<string> links = new List<string>();
        CollectLinks(root, links);
        return links.ToArray();
    }

    public static Report Remove(string root)
    {
        Report report = new Report();
        uint attributes = GetFileAttributesW(Prefixed(root));
        if (attributes == 0xFFFFFFFF)
        {
            Fail(report, root, "query");
            return report;
        }
        if ((attributes & ReparsePoint) != 0)
            throw new InvalidOperationException("A reparse point cannot be removed as a worktree root: " + root);
        DeleteDirectory(root, attributes, report);
        return report;
    }
}
'@
Add-Type -TypeDefinition $source

$stamp = Get-Date -Format 'yyyyMMdd'
$script:failed = $false

$targets = New-Object System.Collections.Generic.List[string]
$targets.Add($Path)
foreach ($extra in $More) {
    if (-not [string]::IsNullOrWhiteSpace($extra)) { $targets.Add($extra) }
}

foreach ($raw in $targets) {
    $target = ConvertTo-NormalizedPath $raw
    $refuse = {
        param([string]$reason)
        [Console]::Error.WriteLine("REFUSED ${target}: $reason")
        $script:failed = $true
    }

    if ($target.Length -le 3 -or -not (Test-Path -LiteralPath $target -PathType Container)) {
        & $refuse 'not an existing directory'
        continue
    }

    # A directory git can still read is backed up before removal. Anything else is removed only as an explicit leftover.
    $usable = Test-GitWorktree $target
    $branch = ''
    if ($usable -and -not $Leftover) {
        # A detached HEAD has no branch name: symbolic-ref exits non-zero and prints nothing.
        try { $branch = @(Invoke-Git $target @('symbolic-ref', '--quiet', '--short', 'HEAD'))[0] } catch { $branch = '' }
    }

    $repoPath = $null
    try {
        if ($Repo -ne '') {
            $repoPath = ConvertTo-NormalizedPath $Repo
        }
        elseif (Test-Path -LiteralPath (Join-Path $target '.git') -PathType Leaf) {
            # A linked worktree keeps a .git file that points at the repository holding the worktree list.
            $repoPath = Split-Path (ConvertTo-NormalizedPath (@(Invoke-Git $target @('rev-parse', '--path-format=absolute', '--git-common-dir'))[0])) -Parent
        }
        elseif (Test-Path -LiteralPath (Join-Path $target '.git') -PathType Container) {
            # A .git directory means the target is a main checkout of its own.
            $repoPath = $target
        }
    }
    catch {
        $repoPath = $null
    }

    $entries = New-Object System.Collections.Generic.List[object]
    if ($null -ne $repoPath) { $entries = Get-WorktreeEntries $repoPath }
    $mainPath = if ($entries.Count -gt 0) { $entries[0].Path } else { $null }

    if ($null -ne $mainPath -and ($target -eq $mainPath -or $target.StartsWith($mainPath + '\', [StringComparison]::OrdinalIgnoreCase))) {
        & $refuse 'this directory is inside the main worktree'
        continue
    }
    if ($null -eq $repoPath) {
        & $refuse 'not a worktree that can be resolved to a repository (pass -Repo <main repository>)'
        continue
    }
    if (-not $usable -and -not $Leftover) {
        & $refuse 'git cannot read this directory as a worktree (pass -Leftover for a half-deleted worktree directory)'
        continue
    }

    if (-not $SkipProcessCheck) {
        $busy = @(Find-ReferencingProcesses $target)
        if ($busy.Count -gt 0) {
            $names = ($busy | ForEach-Object { "$($_.Name)#$($_.ProcessId)" }) -join ', '
            & $refuse "in use by $names (stop them first, or pass -SkipProcessCheck)"
            continue
        }
    }

    $links = @([WorktreeRemoval]::FindLinks($target))
    foreach ($link in $links) { [Console]::Out.WriteLine("link    $link -> $(Get-LinkTarget $link)") }
    # git reads uncommitted work through a junction out of the directory it points to, so links stay outside every pathspec.
    # A pathspec that names an ignored path makes "git add" exit 1, and git never enters an ignored directory: those links get none.
    $excludes = @()
    if ($usable) {
        $excludes = @($links | ForEach-Object { $_.Substring($target.Length + 1).Replace('\', '/') } | Where-Object { -not (Test-IgnoredByGit $target $_) } | ForEach-Object { ':(exclude)' + $_ })
    }
    $changed = @()
    if ($usable) {
        try { $changed = @(Invoke-Git $target (@('status', '--porcelain', '--', '.') + $excludes)) }
        catch {
            & $refuse "its state could not be read: $($_.Exception.Message)"
            continue
        }
    }

    $description = if (-not $usable) { 'Remove leftover worktree directory' }
    elseif ($branch -ne '') { "Remove worktree '$branch'" }
    else { 'Remove detached worktree' }
    $description += " (unlinking $($links.Count) junction(s)/symlink(s) without following them)"
    if (-not $PSCmdlet.ShouldProcess($target, $description)) { continue }

    if ($changed.Count -gt 0 -and -not $Force) {
        & $refuse "it has $($changed.Count) uncommitted change(s); pass -Force to snapshot them to a backup ref and remove anyway"
        continue
    }

    try {
        if ($usable) { New-BackupRefs $target $branch $stamp $excludes $changed }

        $report = [WorktreeRemoval]::Remove($target)
        foreach ($link in $report.RemovedLinks) { [Console]::Out.WriteLine("unlinked $link") }
        foreach ($failure in $report.Failures) { [Console]::Error.WriteLine("FAILED  $failure"); $script:failed = $true }

        if ($report.Failures.Count -eq 0) {
            Invoke-Git $repoPath @('worktree', 'prune') | Out-Null
            [Console]::Out.WriteLine("removed $target")
        }
    }
    catch {
        [Console]::Error.WriteLine("ERROR   ${target}: $($_.Exception.Message)")
        $script:failed = $true
    }
}

if ($script:failed) { exit 1 }
exit 0
