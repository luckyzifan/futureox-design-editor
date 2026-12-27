# Standalone test clock. No system timer-period changes or foreground input.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class WindowsWheelClock {
    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    static extern SafeWaitHandle CreateWaitableTimerExW(IntPtr attributes, IntPtr name, uint flags, uint access);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetWaitableTimer(SafeWaitHandle handle, ref long due, int period, IntPtr callback, IntPtr arg, bool resume);

    public static void Run() {
        // CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, SYNCHRONIZE | TIMER_MODIFY_STATE
        using (var handle = CreateWaitableTimerExW(IntPtr.Zero, IntPtr.Zero, 2, 0x100002))
        using (var timer = new EventWaitHandle(false, EventResetMode.AutoReset)) {
            if (handle.IsInvalid) throw new InvalidOperationException();
            timer.SafeWaitHandle = handle;
            Console.WriteLine("ready");
            for (int burst = 0; burst < 16 && Console.ReadLine() == "run"; ++burst) {
                var clock = Stopwatch.StartNew();
                for (int i = 0; i < 24; ++i) {
                    // Wait relative to this burst's origin. Do not accumulate
                    // pipe or wake-up latency into the next 240 Hz deadline.
                    long due = clock.Elapsed.Ticks - i * TimeSpan.TicksPerSecond / 240;
                    if (due < 0 && (!SetWaitableTimer(handle, ref due, 0, IntPtr.Zero, IntPtr.Zero, false)
                                  || !timer.WaitOne(1000))) throw new TimeoutException();
                    Console.WriteLine("tick");
                }
            }
        }
    }
}
'@
[WindowsWheelClock]::Run()
