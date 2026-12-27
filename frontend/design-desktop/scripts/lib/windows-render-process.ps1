# The parent supplies an isolated working directory and only fixed case names.
# Read peak working set from the render process, never a system-wide counter.
param(
    [Parameter(Mandatory)][string] $Renderer,
    [Parameter(Mandatory)][ValidateSet('cpu', 'dx12', 'vulkan', 'auto')][string] $Backend,
    [Parameter(Mandatory)][int] $LimitSeconds,
    [Parameter(Mandatory)][int] $LimitMiB,
    [switch] $Linear
)
$ErrorActionPreference = 'Stop'
$start = [System.Diagnostics.ProcessStartInfo]::new()
$start.FileName = $Renderer
$start.Arguments = "--backend $Backend --no-tile-cache --input request.json --output frame.png --rgba frame.rgba"
if ($Linear) { $start.Arguments += " --linear frame.f32" }
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.EnvironmentVariables['FUTUREOX_WINDOWS_TEST_FAILURE_STAGE'] = '1'
$timer = [System.Diagnostics.Stopwatch]::StartNew()
$child = [System.Diagnostics.Process]::Start($start)
try {
    # The small CPU fixture can finish before the first polling interval.
    $peak = $child.PeakWorkingSet64
    $report = $child.StandardOutput.ReadToEndAsync()
    $errors = $child.StandardError.ReadToEndAsync()
    $loaded = $false
    $status = 'ok'
    do {
        $child.Refresh()
        if ($child.HasExited) { break }
        $peak = [Math]::Max($peak, $child.PeakWorkingSet64)
        if ($peak -gt $LimitMiB * 1MB) { $status = 'memory'; break }
        if ($timer.Elapsed.TotalSeconds -gt $LimitSeconds) { $status = 'timeout'; break }
        # The compiler label alone describes the requested policy. Check
        # that the SDK module really loaded (wgpu can fall back to FXC).
        if (!$loaded -and $env:FUTUREOX_DX12_COMPILER -like 'dxc:*') {
            $loaded = $child.Modules.FileName -contains $env:FUTUREOX_DX12_COMPILER.Substring(4)
        }
        # A tiny CPU reference can finish within 25 ms. Keep checking
        # until the first positive sample, then resume the usual cadence.
        $interval = if ($peak -gt 0) { 25 } else { 1 }
    } while (!$child.WaitForExit($interval))
    if ($status -ne 'ok' -and !$child.HasExited) { $child.Kill() }
    $child.WaitForExit()
    $timer.Stop()
    if ($status -eq 'ok' -and $child.ExitCode -ne 0) { $status = 'renderer failed' }
    if ($status -eq 'ok') {
        [System.IO.File]::WriteAllText((Join-Path $PWD 'report.json'), $report.GetAwaiter().GetResult())
    }
    $stderr = $errors.GetAwaiter().GetResult()
    $stats = @{ status = $status; elapsedMs = $timer.ElapsedMilliseconds; peakBytes = $peak; dxcLoaded = $loaded }
    if ($env:FUTUREOX_WINDOWS_STARTUP_GUARD -eq '1') {
        $markers = @($stderr -split '\r?\n' | Where-Object { $_ -cmatch '^FUTUREOX_INTEL_VK_(OPEN|CLOSED)$' })
        $stats.intelStartup = ($markers -join ',') -ceq 'FUTUREOX_INTEL_VK_OPEN,FUTUREOX_INTEL_VK_CLOSED'
    }
    if ($status -ne 'ok') {
        $stats.exitCode = $child.ExitCode
        $stats.stage = 'unknown'
        # STATUS_INTEGER_DIVIDE_BY_ZERO can terminate the process before
        # Rust can report a stage. The code alone cannot identify a DLL.
        if ($child.ExitCode -eq -1073741676) { $stats.stage = 'integer-divide' }
        if ($stderr -cmatch '(?m)^FUTUREOX_GPU_FAILURE (device|startup|compile|completion|callback|mapping|budget|other)\r?$') {
            $stats.stage = $Matches[1]
        }
    }
    $stats | ConvertTo-Json -Compress
} finally {
    if (!$child.HasExited) {
        $child.Kill()
        $child.WaitForExit()
    }
    $child.Dispose()
}
