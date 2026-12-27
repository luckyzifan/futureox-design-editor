import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'

// Count long Viz intervals without inferring a missed scanout or which
// surface was displayed. A refresh period comes only from the host display.
export function refreshGaps(gaps, hz) {
  if (!Number.isFinite(hz) || hz <= 0 || hz > 1000) return undefined
  assert.ok(gaps.length > 0 && gaps.every(ms => Number.isFinite(ms) && ms > 0))
  const periodMs = 1000 / hz
  return {
    periodMs,
    overTwoPeriods: gaps.filter(ms => ms > 2 * periodMs).length,
    overFourPeriods: gaps.filter(ms => ms > 4 * periodMs).length,
  }
}

// Only compare feedback within a single active input window. A feedback
// timestamp is not a claim that this input has already changed the pixels.
export function activeWindows(times, wheels, starts, ends) {
  assert.ok(starts.length > 0 && starts.length === ends.length)
  const gaps = [], feedback = [], firstFeedback = []
  let dense = 0, delivered = 0
  for (let i = 0; i < starts.length; i++) {
    const a = starts[i], b = ends[i]
    assert.ok(a < b && b < (starts[i+1] ?? Infinity))
    const events = wheels.filter(t => a <= t && t <= b)
    assert.ok(events.length, 'No wheel delivered during burst')
    delivered += events.length
    let run = 0, best = 0
    for (let j = 1; j < events.length; j++) {
      run = events[j] - events[j-1] <= 12000 ? run+1 : 0
      best = Math.max(best, run)
    }
    if (best >= 8) dense++
    const frames = times.filter(t => t >= events[0] && t <= Math.min(b, events.at(-1) + 20000))
    assert.ok(frames.length > 1, 'Insufficient presentation feedback')
    for (let j = 1; j < frames.length; j++) gaps.push((frames[j] - frames[j-1]) / 1000)
    const after = times.find(t => t > events.at(-1) && t <= b)
    assert.ok(after, 'No presentation after final wheel')
    const first = times.find(t => t > events[0] && t <= b)
    firstFeedback.push((first - events[0]) / 1000)
    feedback.push((after - events.at(-1)) / 1000)
  }
  assert.equal(delivered, wheels.length, 'Wheel escaped input window')
  return { gaps, feedback, firstFeedback, dense, delivered }
}

// Test-only OS counters, bounded to the input loop. Do not emit counter
// paths, process identifiers or tool errors. Package includes CPU and iGPU.
export function samplePower(discrete) {
  const samples = { packageMilliwatts: [], nvidiaWatts: [] }
  const tools = []
  const launch = (name, args, target, parse) => {
    const child = spawn(path.join(process.env.SystemRoot, 'System32', name), args,
      { windowsHide: true, stdio: ['ignore','pipe','ignore'], timeout: 90000 })
    let tail = ''
    const closed = new Promise(resolve => child.once('close', resolve))
    child.once('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      const lines = (tail + chunk).split(/\r?\n/)
      tail = lines.pop().slice(0,512)
      for (const line of lines) {
        const n = parse(line)
        if (Number.isFinite(n) && n > 0 && target.length < 128) target.push(n)
      }
    })
    tools.push(async () => { if (child.exitCode == null) child.kill(); await closed })
  }
  launch('typeperf.exe', ['\\Energy Meter(RAPL_Package0_PKG)\\Power','-sc','60'], samples.packageMilliwatts,
    line => Number(/,"([0-9.]+)"\s*$/.exec(line)?.[1]))
  if (discrete) launch('nvidia-smi.exe', ['--query-gpu=power.draw','--format=csv,noheader,nounits','-lms','200','-i','0'],
    samples.nvidiaWatts, line => Number(line.trim()))
  return async () => {
    await Promise.all(tools.map(stop => stop()))
    return Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, values.length
      ? { count:values.length, mean:values.reduce((a,b) => a+b,0)/values.length, max:Math.max(...values) }
      : null]))
  }
}
