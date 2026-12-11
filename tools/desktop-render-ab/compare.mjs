import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const median = data => {
  assert(data.length && data.every(n => Number.isFinite(n) && n >= 0), 'Missing measurement')
  const sorted = data.slice().sort((a, b) => a - b)
  return +((sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2).toFixed(2)
}
const total = data => data.reduce((sum, n) => sum + n, 0)
const end = run => run.phases.at(-1)
const time = (run, names) => total(run.phases.filter(r => names.includes(r.name)).map(r => r.ms))
const pan = ['pan', 'reverse'], zoom = ['out', 'in', 'return'], edit = ['nudge', 'undo']
const interaction = run => time(run, [...pan, ...zoom, ...edit])
const matched = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const counters = {
  cpu: ['replies', 'tiled', 'linear', 'batches', 'eligible', 'suppressed', 'serialWorkers'],
  gpu: ['frames', 'armed', 'candidates', 'scans', 'splits', 'writes', 'bytes', 'unsplit', 'maxBytes', 'curveBytes', 'withCurves'],
}

// The same interpolated quantile as the desktop gesture benchmark.
function p95(sorted) {
  const index = .95 * (sorted.length - 1)
  const floor = Math.floor(index)
  return +(sorted[floor] + (index - floor) * (sorted[Math.ceil(index)] - sorted[floor])).toFixed(2)
}

function workload(r) {
  const { inputs, commit, wasm, profile } = r.stamp
  return [r.key, r.mode, r.fixtureSha, r.inputBytes, inputs, commit, wasm, profile,
    r.stamp['design-prepare'], r.stamp['futureox-design-desktop-backend'], r.document, r.window]
}

function summarize(runs, cpu) {
  const intervals = runs.flatMap(r => r.phases.flatMap(p => p.intervals ?? [])).sort((a, b) => a - b)
  const releases = runs.flatMap(r => r.phases.filter(p => pan.includes(p.name)).map(p => p.releaseMs))
  const sum = key => total(runs.map(r => end(r)[cpu ? 'cpu' : 'gpu'][key]))
  return {
    openMs: median(runs.map(r => r.openMs)), interactionMs: median(runs.map(interaction)),
    panMs: median(runs.map(r => time(r, pan))), zoomMs: median(runs.map(r => time(r, zoom))),
    editMs: median(runs.map(r => time(r, edit))),
    panReleaseMs: median(releases), worstReleaseMs: +Math.max(...releases).toFixed(2),
    rafCount: intervals.length, rafP95Ms: p95(intervals), stalls: intervals.filter(n => n > 25).length,
    ...(cpu
      ? { replies: sum('replies'), tiled: sum('tiled'), linear: sum('linear'), batches: sum('batches'), serialWorkers: sum('serialWorkers'),
          eligible: sum('eligible'), suppressed: sum('suppressed') }
      : { frames: sum('frames'), armed: sum('armed'), candidates: sum('candidates'), scans: sum('scans'),
          splits: sum('splits'), writes: sum('writes'), bytes: sum('bytes'), unsplit: sum('unsplit'),
          curveBytes: sum('curveBytes'), withCurves: sum('withCurves'),
          maxBytes: Math.max(...runs.map(r => end(r).gpu.maxBytes)) }),
  }
}

export function compare(runs) {
  assert.equal(runs.length, 4, 'An independent ABBA quartet is required')
  assert.deepEqual(runs.map(r => r.bit), ['0', '1', '1', '0'])
  const [first] = runs
  const cpu = first.mode === 'cpu'
  assert(cpu || first.mode === 'gpu')
  assert(hash(first.fixtureSha) && hash(first.stamp.wasm) && hash(first.stamp.inputs))
  assert(hash(first.stamp['design-prepare']) && hash(first.stamp['futureox-design-desktop-backend']))
  assert(first.document.hasRoot && first.document.nodes > 0, 'Missing the edit workload')
  const names = ['open', 'warm', ...pan, ...zoom, ...edit]
  let previousEnd = 0
  for (const r of runs) {
    assert(Number.isSafeInteger(r.started) && Number.isSafeInteger(r.ended) &&
      r.started >= previousEnd && r.ended > r.started, 'Repeated or overlapping trial')
    previousEnd = r.ended
    assert(r.ok && !r.closeFailed && !r.errors && r.unchanged, 'Incomplete or failed trial')
    assert(matched(workload(r), workload(first)), 'Different build, file, viewport or policy')
    assert(r.window.visible && r.window.cpuOnly === cpu && (cpu || r.window.hardware))
    assert.equal(r.stamp.bit, cpu ? '0' : r.bit)
    assert(hash(r.stamp.worker))
    assert.deepEqual(r.phases.map(p => p.name), names)
    for (const [i, p] of r.phases.entries()) {
      const reference = first.phases[i]
      assert(hash(p.sha) && p.width > 0 && p.height > 0 && p.bytes === 4 * p.width * p.height)
      assert(p.camera.length === 3 && p.camera.every(Number.isFinite))
      assert.deepEqual([p.width, p.height, p.camera], [reference.width, reference.height, reference.camera],
        'Different backing dimensions or camera: ' + p.name)
      assert(p.sha === reference.sha, 'Pixel mismatch: ' + p.name)
      if (i) assert(Number.isFinite(p.ms) && p.ms >= 0)
      if (pan.includes(p.name)) {
        assert(Number.isFinite(p.releaseMs) && p.releaseMs >= 0 && p.releaseMs <= p.ms)
        assert(p.intervals.length > 0 && p.intervals.length < 4095 &&
          p.intervals.every(n => Number.isFinite(n) && n >= 0), 'Missing or truncated gesture samples')
      }
      const stats = p[r.mode]
      for (const key of counters[r.mode]) {
        assert(Number.isSafeInteger(stats[key]) && stats[key] >= (i ? r.phases[i - 1][r.mode][key] : 0),
          'Missing or reset counter: ' + key)
      }
      if (cpu) {
        assert(stats.tiled + stats.linear <= stats.replies)
        assert.equal(stats.suppressed, r.bit === '1' ? stats.eligible : 0)
      } else {
        assert.equal(stats.build, Number(r.bit))
        assert(stats.armed <= stats.frames && stats.candidates <= stats.frames && stats.withCurves <= stats.frames)
        assert(stats.splits <= stats.scans && stats.scans <= Math.min(stats.candidates, stats.armed))
        assert(stats.bytes <= stats.unsplit)
      }
    }
    const [, warm, forward, reverse, out, zoomed, returned, moved, restored] = r.phases
    const [x, y, scale] = warm.camera
    assert.equal(scale, 1)
    assert.deepEqual(forward.camera, [x + 96, y + 64, 1], 'Incorrect pan distance')
    for (const frame of [reverse, returned, moved, restored]) assert.deepEqual(frame.camera, warm.camera)
    assert.deepEqual([out.camera[2], zoomed.camera[2]], r.key === 'art-low' ? [.25, .5] : [.5, 2])
    assert(moved.revision > returned.revision && restored.revision > moved.revision, 'Stale edit frame')
    assert.equal(warm.sha, reverse.sha, 'Pan return changed pixels')
    assert.equal(warm.sha, returned.sha, 'Zoom return changed pixels')
    assert.notEqual(warm.sha, forward.sha, 'No visible pan')
    const last = end(r)
    assert.equal(warm.sha, restored.sha, 'Undo changed pixels')
    assert.notEqual(warm.sha, moved.sha, 'No visible edit')
    if (cpu) {
      const v = last.cpu
      assert(v.replies > 0)
      assert.equal(v.suppressed, r.bit === '1' ? v.eligible : 0)
      assert.equal(v.serialWorkers > 0, r.bit === '1' && v.batches > 0)
      assert(!v.eligible || v.batches > 0, 'No parallel batch for the nested work')
    } else {
      assert(last.gpu.frames > 0 && last.gpu.build === Number(r.bit))
      assert.equal(last.gpu.armed > 0, r.bit === '1')
      if (r.bit === '0') assert(!last.gpu.scans && !last.gpu.splits && last.gpu.bytes === last.gpu.unsplit)
    }
  }
  assert.equal(first.stamp.worker, runs[3].stamp.worker)
  assert.equal(runs[1].stamp.worker, runs[2].stamp.worker)
  assert.equal(first.stamp.worker === runs[1].stamp.worker, cpu)
  const a = [first, runs[3]], b = runs.slice(1, 3)
  const off = summarize(a, cpu), on = summarize(b, cpu)
  const hit = b.every(r => {
    const delta = k => end(r)[r.mode][k] - r.phases[1][r.mode][k]
    return cpu ? delta('suppressed') > 0 : delta('splits') > 0 && delta('bytes') < delta('unsplit')
  })
  const pairChanges = b.map((r, i) => +(interaction(r) - interaction(a[i])).toFixed(2))
  return { sample: first.key, mode: first.mode, bytes: first.inputBytes, nodes: first.document.nodes,
    checkpoints: names.length, matches: names.length * 3, off, on, pairChanges,
    observed: hit, bothPairsFaster: hit && pairChanges.every(n => n < 0) }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const rows = await Promise.all(process.argv.slice(2).map(async file => JSON.parse(await readFile(file, 'utf8'))))
  console.log(JSON.stringify(compare(rows), null, 2))
}
