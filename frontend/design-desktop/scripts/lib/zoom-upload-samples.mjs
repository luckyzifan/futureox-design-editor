import { PREFIX, sanitizeRecord } from '../../src/render-terminal-diagnostics.mjs'

// Aggregate only complete diagnostic rows. A worker may drop older rows
// before delivery. Missing samples cannot establish that no uploads occurred.
export function observeUploads(stream) {
  if (!stream) throw Error('The desktop diagnostic stream is unavailable')
  const stats = { observed: 0, wallMs: 0, mip: 0, droppedRows: 0, workerRows: 0 }
  let tail = '', oversized = false
  const append = part => {
    if (tail.length + part.length > 262144) oversized = true
    if (!oversized) tail += part
  }
  const record = line => {
    if (!line.startsWith(PREFIX)) return
    let payload
    try { payload = JSON.parse(line.slice(PREFIX.length)) } catch { return }
    const rows = Array.isArray(payload?.batch) ? payload.batch : [payload]
    if (rows.length > 64) return
    for (const item of rows) {
      const row = sanitizeRecord(item)
      if (row?.source !== 'worker') continue
      stats.workerRows++
      if (row.event === 'summary') stats.droppedRows += row.dropped ?? 0
      if (row.event !== 'cache' || row.imageUploadCount !== 1 ||
          row.imageMipLevel === undefined || row.imageUploadWallMs === undefined) continue
      stats.observed++
      if (row.imageMipLevel > 0) stats.mip++
      stats.wallMs += row.imageUploadWallMs
    }
  }
  stream.on('data', data => {
    const lines = String(data).split('\n')
    for (let i = 0; i < lines.length - 1; i++) {
      append(lines[i])
      if (!oversized) record(tail)
      tail = ''
      oversized = false
    }
    append(lines.at(-1))
  })
  return stats
}
