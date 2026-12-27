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
    $time = "TimeCreated[@SystemTime >= '$lo' and @SystemTime <= '$hi']"
    # WER can publish a report long after a reset. This is a report timestamp,
    # never a fault timestamp or proof of process attribution.
    $wer = "Provider[@Name='Windows Error Reporting'] and EventID=1001 and $time"
    $live = "Data[@Name='EventName']='LiveKernelEvent'"
    # Count Application Error once, not each WER copy. A matching module
    # identifies where the exception surfaced, not which workload caused it.
    $fault = "Provider[@Name='Application Error'] and EventID=1000 and $time"
    $intel = "Data[@Name='AppName']='design-render.exe' and Data[@Name='ModuleName']='igvk64.dll' and Data[@Name='ExceptionCode']='c0000094'"
    $windows = @(
        @{ log = 'System'; filter = "*[System[($match) and $time]]" },
        @{ log = 'Application'; filter = "*[System[$fault] and EventData[$intel]]" },
        @{ log = 'Application'; code = 141; filter = "*[System[$wer] and EventData[$live and Data[@Name='P1']='141']]" },
        @{ log = 'Application'; code = 117; filter = "*[System[$wer] and EventData[$live and Data[@Name='P1']='117']]" }
    )
    $counts = @{ nvidia153 = 0; display4101 = 0; intelVulkanDivide = 0; liveKernel141 = 0; liveKernel117 = 0; offsets = @() }
    foreach ($window in $windows) {
        $query = [System.Diagnostics.Eventing.Reader.EventLogQuery]::new(
            $window.log, [System.Diagnostics.Eventing.Reader.PathType]::LogName, $window.filter)
        $reader = [System.Diagnostics.Eventing.Reader.EventLogReader]::new($query)
        try {
            while ($counts.offsets.Count -lt 64) {
                $event = $reader.ReadEvent()
                if ($null -eq $event) { break }
                try {
                    $row = @{ id = $event.Id
                        offsetMs = [long][math]::Floor(($event.TimeCreated.ToUniversalTime() - $From.ToUniversalTime()).TotalMilliseconds) }
                    if ($event.Id -eq 1000) {
                        $row.fault = 'intelVulkanDivide'
                        $counts.intelVulkanDivide++
                    } elseif ($window.code) {
                        $row.reportCode = $window.code
                        $counts["liveKernel$($window.code)"]++
                    } elseif ($event.Id -eq 153) { $counts.nvidia153++ }
                    else {
                        $counts.display4101++
                        # On hybrid systems a nearby recovery may be the other GPU.
                        $row.adapter = switch ($event.Properties[0].Value) {
                            'nvlddmkm' { 'nvidia' }
                            'igfxn' { 'intel' }
                            'igfx' { 'intel' }
                            default { 'unknown' }
                        }
                    }
                    $counts.offsets += [pscustomobject]$row
                } finally { $event.Dispose() }
            }
        } finally { $reader.Dispose() }
    }
    $counts.offsets = @($counts.offsets | Sort-Object offsetMs)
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
        intelVulkanDivide = $events.intelVulkanDivide
        liveKernel141 = $events.liveKernel141
        liveKernel117 = $events.liveKernel117
        driverEvents = $events.offsets
    } | ConvertTo-Json -Compress
}
if ($exitCode -ne 0) { throw 'Windows acceptance scenario failed' }
if ($events.nvidia153 -or $events.display4101) { throw 'Concurrent Windows display driver event' }
if ($events.intelVulkanDivide) { throw 'Concurrent native renderer Intel Vulkan divide fault' }
if ($events.liveKernel141 -or $events.liveKernel117) { throw 'Concurrent Windows GPU timeout report' }
