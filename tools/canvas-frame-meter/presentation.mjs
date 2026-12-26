// Isolated Electron target only. No raw traces, payloads or process IDs leave
// the collector. A Chromium display acknowledgement is not proof that the
// panel scanned out different canvas pixels.
import assert from 'node:assert/strict'

const markers = new Map([
  ['Display::FrameDisplayed', ['display', 'I']],
  ['CommitPresentedFrameToCA', ['commit', 'X']],
  ['Display::DrawAndSwap', ['draw', 'X']],
  ['ExternalBeginFrameSourceMac::OnDisplayLinkCallback', ['link', 'X']],
])

export function collectPresentation() {
  const samples = { display: [], commit: [], draw: [], link: [] }
  let overflow = false
  return {
    receive({value}) {
      for (const {name, ph, ts, dur} of value) {
        const signal = markers.get(name)
        if (!signal || ph !== signal[1] || !Number.isFinite(ts)) continue
        const series = samples[signal[0]]
        if (series.length === 4096) { overflow = true; continue }
        series.push([ts, Number.isFinite(dur) && dur >= 0 ? dur : null])
      }
    },
    finish(start, end) {
      assert.ok(!overflow && Number.isFinite(start) && Number.isFinite(end) && end > start, 'invalid presentation interval')
      const result = { durationMs: (end-start)/1000 }
      for (const [key, values] of Object.entries(samples)) {
        const ordered = values.filter(([ts]) => ts >= start && ts < end).sort(([a],[b])=>a-b)
        const stamps = ordered.map(([stamp]) => (stamp-start)/1000)
        // A single feedback callback can acknowledge multiple submissions.
        // Retain the raw count, but count a timestamp only once for cadence.
        const times = [...new Set(stamps)]
        const cpu = ordered.flatMap(([,duration]) => duration === null ? [] : [duration/1000])
        result[key] = { events: stamps.length, times, ...(cpu.length ? { cpuMs:cpu } : {}) }
      }
      assert.ok(result.display.times.length > 3 && result.commit.times.length > 3 &&
        result.link.times.length > 3, `missing Chromium macOS presentation data`)
      return result
    },
  }
}

async function clock(session) {
  const {metrics} = await session.send('Performance.getMetrics')
  const stamp = metrics.find(m=>m.name === 'Timestamp')?.value
  assert.ok(Number.isFinite(stamp), 'missing Chromium monotonic clock')
  return stamp*1e6
}

export async function startPresentation(session) {
  const c = collectPresentation()
  await session.send('Performance.enable')
  session.on('Tracing.dataCollected', c.receive)
  try {
    await session.send('Tracing.start', {categories:'-*,viz,gpu,cc,benchmark', transferMode:'ReportEvents', options:'record-until-full'})
    const start = await clock(session)
    return async () => {
      try {
        const end = await clock(session)
        const complete = new Promise(resolve => session.once('Tracing.tracingComplete', resolve))
        await session.send('Tracing.end')
        const {dataLossOccurred} = await complete
        assert.ok(!dataLossOccurred,'incomplete Chromium trace')
        return c.finish(start,end)
      } finally {
        session.off('Tracing.dataCollected',c.receive)
        await session.send('Performance.disable')
      }
    }
  } catch (e) {
    session.off('Tracing.dataCollected',c.receive)
    await session.send('Performance.disable')
    throw e
  }
}
