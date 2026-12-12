import test from 'node:test'
import assert from 'node:assert/strict'
import { compare } from './compare.mjs'

function quartet(mode = 'gpu') {
  const hash = 'a'.repeat(64)
  const names = ['open', 'warm', 'pan', 'reverse', 'out', 'in', 'return', 'nudge', 'undo']
  return ['0', '1', '1', '0'].map((bit, index) => {
    const cpu = mode === 'cpu', on = bit === '1'
    return {
      ok: true, errors: 0, unchanged: true, inputBytes: 100, fixtureSha: hash,
      mode, bit, key: 'fixture', openMs: 50, started: index * 10 + 1, ended: index * 10 + 6,
      stamp: { commit: 'same', inputs: hash, wasm: hash, bit: cpu ? '0' : bit, worker: cpu || !on ? hash : 'b'.repeat(64),
        'design-prepare': hash, 'futureox-design-desktop-backend': hash },
      window: { visible: true, cpuOnly: cpu, hardware: !cpu, dpr: 2 }, document: { nodes: 3, hasRoot: true },
      phases: names.map((name, i) => ({
        name, ms: on ? 10 : 20, releaseMs: 4, intervals: ['pan', 'reverse'].includes(name) ? [5, 10] : undefined,
        camera: name === 'pan' ? [96, 64, 1] : [0, 0, name === 'out' ? .5 : name === 'in' ? 2 : 1],
        revision: i < 7 ? 1 : i - 5, width: 64, height: 64, bytes: 16384,
        sha: (name === 'pan' ? 'b' : name === 'nudge' ? 'c' : 'a').repeat(64),
        cpu: { replies: i+1, tiled: i, linear: 0, batches: i, serialWorkers: on ? i : 0, eligible: i, suppressed: on ? i : 0 },
        gpu: { build: Number(bit), frames: i+1, armed: on ? i : 0, scans: on ? i : 0, splits: on ? i : 0,
          bytes: (on ? 8 : 65536) * i, unsplit: 65536 * i, curveBytes: 1024, withCurves: 1, writes: on ? 2*i : i, candidates: i, maxBytes: 65536 },
      })),
    }
  })
}

test('paired timing needs observed work in both experimental runs', () => {
  for (const mode of ['gpu', 'cpu']) {
    const rows = quartet(mode)
    assert(compare(rows).bothPairsFaster)
    for (const p of rows[2].phases.slice(2)) {
      if (mode === 'gpu') p.gpu.splits = 1
      else p.cpu.suppressed = p.cpu.eligible = 1
    }
    assert.equal(compare(rows).observed, false)
    assert.equal(compare(rows).bothPairsFaster, false)
  }
})

test('a faster median cannot conceal a slower pair', () => {
  const rows = quartet()
  rows[1].phases[2].ms = 100
  assert.equal(compare(rows).bothPairsFaster, false)
})

test('a warmed mirror or an armed worker alone cannot establish savings', () => {
  const rows = quartet()
  for (const r of rows.filter(r => r.bit === '1')) {
    for (const [i, p] of r.phases.entries()) {
      if (i > 1) p.gpu.bytes = p.gpu.unsplit - (65536 - 8)
    }
  }
  assert.equal(compare(rows).observed, false)
})

test('an exact CPU frame without outer workers cannot establish nested parallelism', () => {
  const rows = quartet('cpu')
  for (const r of rows) {
    for (const p of r.phases) Object.assign(p.cpu, { tiled: 0, serialWorkers: 0, batches: 0, eligible: 0, suppressed: 0 })
  }
  assert.equal(compare(rows).observed, false)
  rows[1].phases.at(-1).cpu.eligible = 1
  assert.throws(() => compare(rows))
})

test('never compare mismatched builds, frames, sessions or stale data', () => {
  for (const change of [
    r => { r.ok = false }, r => { r.closeFailed = true }, r => { r.window.hardware = false },
    r => { r.window.dpr = 1 }, r => { r.started = 0 }, r => { r.unchanged = false },
    r => { r.stamp.wasm = 'f'.repeat(64) }, r => { r.stamp.worker = 'a'.repeat(64) },
    r => { r.phases.pop() }, r => { r.phases[2].sha = 'd'.repeat(64) },
    r => { r.phases[2].camera[0]++ }, r => { r.phases[1].ms = NaN },
    r => { r.phases[3].intervals = [] }, r => { r.phases[4].gpu.bytes = 0 },
    r => { delete r.phases[5].gpu.curveBytes },
    r => { r.phases[8].revision = 2 },
  ]) {
    const rows = quartet()
    change(rows[1])
    assert.throws(() => compare(rows))
  }
  const rows = quartet()
  assert.throws(() => compare([rows[0], rows[1], rows[1], rows[0]]))
})
