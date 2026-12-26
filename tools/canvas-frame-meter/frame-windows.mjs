// Only finite counters from the existing developer diagnostics may cross
// into the benchmark. Never archive raw console output or per-frame IDs.
const keys = ['softwareSubmits', 'changedCameraSubmits', 'sameCameraSubmits', 'staleCameraSubmits',
  'transformMismatch', 'uncorrelatedSubmits', 'inputToSubmitCount', 'inputToSubmitP95Ms',
  'windowMs', 'windowResetReason',
  ...['inputToRequest','requestToSubmit','submitToQueueDone','queueDoneToCanvas','inputToCanvas']
    .flatMap(name => [name+'Count',name+'P95Ms',name+'MaxMs'])]
export function collectFrameWindows(page, epoch) {
  const rows = []
  page.on('console', message => {
    if (rows.length >= 180) return
    const line = message.text(), prefix = '[render-diag] '
    if (line.length > 4_000_000 || !line.startsWith(prefix) || !line.includes('frame-window')) return
    let entry
    try { entry = JSON.parse(line.slice(prefix.length)) } catch { return }
    for (const row of Array.isArray(entry?.batch) ? entry.batch : [entry]) {
      if (rows.length >= 180) return
      if (row?.event !== 'frame-window' || row.source !== 'main' || !Number.isFinite(row.at)) continue
      const point = { end: row.at - epoch }
      for (const k of keys) if (Number.isFinite(row[k]) && row[k] >= 0) point[k] = row[k]
      rows.push(point)
    }
  })
  return rows
}
