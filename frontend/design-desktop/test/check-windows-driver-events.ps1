# Explicit hardware acceptance only. An event in the time window is a
# system-wide observation, not proof that this process caused the fault.
param(
    [Parameter(Mandatory)][ValidateSet('idle', 'zoom', 'sketch', 'native')][string] $Scenario,
    [ValidateSet('discrete', 'integrated')][string] $Adapter = 'discrete'
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows required' }
if ($Scenario -in 'idle', 'sketch' -and $PSBoundParameters.ContainsKey('Adapter')) {
    throw 'Only zoom and native accept a GPU preference'
}

function Read-DisplayEvents([datetime] $From, [datetime] $Until) {
    $lo = $From.ToUniversalTime().ToString('o')
    $hi = $Until.ToUniversalTime().ToString('o')
    $match = "(Provider[@Name='nvlddmkm'] and EventID=153) or (Provider[@Name='Display'] and EventID=4101)"
    $filter = "*[System[($match) and TimeCreated[@SystemTime >= '$lo' and @SystemTime <= '$hi']]]"
    $query = [System.Diagnostics.Eventing.Reader.EventLogQuery]::new(
        'System', [System.Diagnostics.Eventing.Reader.PathType]::LogName, $filter)
    $reader = [System.Diagnostics.Eventing.Reader.EventLogReader]::new($query)
    $counts = @{ nvidia153 = 0; display4101 = 0; offsets = @() }
    try {
        while ($counts.nvidia153 + $counts.display4101 -lt 64) {
            $event = $reader.ReadEvent()
            if ($null -eq $event) { break }
            try {
                if ($event.Id -eq 153) { $counts.nvidia153++ }
                else { $counts.display4101++ }
                # Keep only relative times and fixed event IDs. Compare to the
                # per-backend windows and the end of the workload, before drain.
                $counts.offsets += [pscustomobject]@{
                    id = $event.Id
                    offsetMs = [long][math]::Floor(($event.TimeCreated.ToUniversalTime() - $From.ToUniversalTime()).TotalMilliseconds)
                }
            } finally { $event.Dispose() }
        }
    } finally { $reader.Dispose() }
    return $counts
}

$priorPreference = $env:FUTUREOX_TEST_GPU_PREFERENCE
$priorCtrl = $env:FUTUREOX_TEST_HOLD_CTRL
$start = [datetime]::UtcNow
$exitCode = 1
try {
    $env:FUTUREOX_TEST_GPU_PREFERENCE = $Adapter
    switch ($Scenario) {
        'idle' { Start-Sleep -Seconds 15; $exitCode = 0 }
        'zoom' {
            $env:FUTUREOX_TEST_HOLD_CTRL = '1'
            node "$PSScriptRoot/../scripts/check-windows-zoom-cadence.mjs"
            $exitCode = $LASTEXITCODE
        }
        'sketch' {
            # This review uses the default adapter and reports its actual vendor.
            node "$PSScriptRoot/check-windows-child-drag.mjs" --full
            $exitCode = $LASTEXITCODE
        }
        'native' {
            $epoch = ([DateTimeOffset]$start).ToUnixTimeMilliseconds()
            node "$PSScriptRoot/../scripts/check-windows-native-gpu.mjs" --byte-glass "--window-start=$epoch"
            $exitCode = $LASTEXITCODE
        }
    }
} finally {
    $finished = [datetime]::UtcNow
    $env:FUTUREOX_TEST_GPU_PREFERENCE = $priorPreference
    $env:FUTUREOX_TEST_HOLD_CTRL = $priorCtrl
    Start-Sleep -Seconds 2
    $end = [datetime]::UtcNow
    $events = Read-DisplayEvents $start $end
    [pscustomobject]@{
        scenario = $Scenario
        elapsedMs = [int]($end - $start).TotalMilliseconds
        workloadMs = [int]($finished - $start).TotalMilliseconds
        exitCode = $exitCode
        nvidia153 = $events.nvidia153
        display4101 = $events.display4101
        driverEvents = $events.offsets
    } | ConvertTo-Json -Compress
}
if ($exitCode -ne 0) { throw 'Windows acceptance scenario failed' }
if ($events.nvidia153 -or $events.display4101) { throw 'Concurrent Windows display driver event' }
