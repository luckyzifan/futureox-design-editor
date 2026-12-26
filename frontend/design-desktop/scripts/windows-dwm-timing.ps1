# Manual Windows display timing sample. Global compositor counters cannot
# attribute a scan-out to a particular Electron window or document.
param([ValidateRange(250,60000)][int]$DurationMs=5000)
$ErrorActionPreference = 'Stop'
if (-not ('DesignDwmTiming' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class DesignDwmTiming {
    // dwmapi.h uses pshpack1. Reserve all 292 bytes, including counters
    // after framesDisplayed that are not exposed by this diagnostic.
    [StructLayout(LayoutKind.Sequential, Pack=1, Size=292)]
    public struct Timing {
        public uint size, refreshNum, refreshDen;
        public ulong period;
        public uint composeNum, composeDen;
        public ulong vblank, refresh;
        public uint dxRefresh;
        public ulong compose, frame;
        public uint dxPresent;
        public ulong refreshFrame, submitted;
        public uint dxSubmitted;
        public ulong confirmed;
        public uint dxConfirmed;
        public ulong refreshConfirmed;
        public uint dxRefreshConfirmed;
        public ulong late;
        public uint outstanding;
        public ulong displayed, displayedTime, displayedRefresh, complete, completeTime, pending, pendingTime, framesDisplayed;
    }
    [DllImport("dwmapi.dll", ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int DwmGetCompositionTimingInfo(IntPtr window, ref Timing timing);
    public static Timing Sample() {
        Timing result = new Timing();
        result.size = (uint)Marshal.SizeOf(typeof(Timing));
        Marshal.ThrowExceptionForHR(DwmGetCompositionTimingInfo(IntPtr.Zero, ref result));
        return result;
    }
}
'@
}
$first = [DesignDwmTiming]::Sample()
Start-Sleep -Milliseconds $DurationMs
$last = [DesignDwmTiming]::Sample()
if ($last.period -le 0 -or $first.period -le 0 -or
    [Math]::Abs([double]$last.period - $first.period) -gt 0.01 * $first.period) {
    throw 'No stable DWM refresh interval was observed'
}
$period = 1000.0 * $last.period / [Diagnostics.Stopwatch]::Frequency
[ordered]@{
    scope = 'global-dwm'
    nominalRefreshMs = [Math]::Round($period,4)
    elapsedMs = if ($last.vblank -gt $first.vblank) {
        [Math]::Round(1000.0 * ($last.vblank - $first.vblank) / [Diagnostics.Stopwatch]::Frequency, 2)
    } else { $null }
    composed = if ($last.frame -gt $first.frame) { $last.frame - $first.frame } else { $null }
    displayed = if ($last.framesDisplayed -gt $first.framesDisplayed) { $last.framesDisplayed - $first.framesDisplayed } else { $null }
} | ConvertTo-Json -Compress
