import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { compare } from './compare.mjs'
import { collectFrameWindows } from './frame-windows.mjs'

function capture() {
  const open = { hash:'a'.repeat(64), width: 400, height: 240, ink: 9000, edges: 350 }
  return { open, fixtureSha256:'b'.repeat(64), openMs: 100, gpu:{vendor:'apple'}, screen:{webgpu:'enabled'},
    idle:{changedMs:[]}, trials: ['pan','zoom','pan','zoom'].map((kind, i) => ({
      kind, warmup:false, begin:i*1000, durationMs:1000, settleMs:24, frame:{...open}, sampleCount:5184,
      changedMs:Array.from({length:59}, (_,j) => (j+1)*16.67), captured:60, camera:{intervals:[8, 9]},
    })) }
}

test('independent window changes, UI callbacks and bounded worker observations', () => {
  const page = new EventEmitter()
  const windows = collectFrameWindows(page, 100)
  const emit = row => page.emit('console',{text:()=> '[render-diag] '+JSON.stringify(row)})
  for (let i=0; i<200; ++i) emit({ batch: [{event:'frame-window',source:'main',at:100+(i+1)*1000,
    windowMs:1000, path:'private', softwareSubmits:90, changedCameraSubmits:80, sameCameraSubmits:10,
    staleCameraSubmits:1, transformMismatch:0, inputToSubmitCount:0, inputToSubmitP95Ms:999}] })
  assert.equal(windows.length,180)
  assert.ok(!('path' in windows[0]))
  const sample = {...capture(), windows}
  const report = compare([[sample,sample]])
  assert.deepEqual(report.regressions,[])
  assert.equal(report.pan.base.changingFps,59)
  assert.equal(report.pan.base.capturedFps,60)
  assert.equal(report.pan.base.uiRafHz,1000/8.5)
  assert.equal(report.pan.base.worker.seconds,2)
  assert.equal(report.pan.base.worker.submitsPerSecond,90)
  assert.equal(report.pan.base.worker.medianWindowP95Ms,null)
})

test('missing trials, mixed fixtures, changed pixels or invalid counters fail closed', () => {
  const base=capture()
  for (const mutate of [
    b=>{b.trials.pop()}, b=>{b.fixtureSha256='c'.repeat(64)}, b=>{b.trials[0].frame.hash='d'.repeat(64)},
    b=>{b.idle.changedMs=[1,2,3]}, b=>{b.trials[1].changedMs[1]=0}, b=>{b.windows=[{}]},
    b=>{b.screen.webgpu='disabled'}, b=>{b.trials[2].camera.intervals=[]},
  ]) {
    const candidate = capture()
    mutate(candidate)
    assert.throws(()=>compare([[base,candidate]]))
  }
})

test('a long zoom stall, slower window cadence and tail latency fail the comparison', () => {
  const candidate=capture()
  for (const trial of candidate.trials.filter(t=>t.kind==='zoom')) {
    trial.changedMs=[45,70,95,120,450,475,500]
    trial.settleMs=85
  }
  assert.deepEqual(compare([[capture(),candidate]]).regressions,
    ['zoom changing FPS','zoom p95','zoom stalls','zoom latency'])
})

test('recurrent long frames are detected even when the p95 and count of changed frames hold', () => {
  const base = capture(), candidate = capture()
  for (const t of candidate.trials.filter(row => row.kind === 'zoom')) {
    // Keep the same frame count by drawing the following three frames sooner.
    t.changedMs[12] += 34
    t.changedMs[13] += 23
    t.changedMs[14] += 12
  }
  const comparison = compare([[base, candidate]])
  assert.equal(comparison.zoom.fpsChangePercent, 0)
  assert.equal(comparison.zoom.candidate.trialsOver50ms, 2)
  assert.deepEqual(comparison.regressions, ['zoom stalls'])
})

test('native camera comparisons require the same warmup and visible projections with intact chrome', () => {
  const baseline = capture(), active = capture()
  active.nativeMotion = {requests:1,cached:1,rejected:0}
  assert.throws(()=>compare([[baseline,active]]), /missing native movement/)
  for (const t of active.trials) {
    t.camera.intervals = [8,8,8,8]
    t.camera.motion = {visibleSamples:5, changingSamples:4, missingTitles:0}
  }
  assert.deepEqual(compare([[baseline,active]]).regressions,[])
  assert.throws(()=>compare([[baseline,active],[baseline,baseline]]), /mixed presentation/)
  active.trials[0].camera.motion.missingTitles = 1
  assert.throws(()=>compare([[baseline,active]]), /hidden title/)
  active.quietMs = 8000
  assert.throws(()=>compare([[baseline,active]]), /different pre-gesture/)
})

test('independent Chromium regression gate detects gaps hidden by a slower capture stream',()=>{
  const traced = (hz=120) => {
    const run=capture()
    for (const t of run.trials) {
      const signal = {events:hz,times:Array.from({length:hz},(_,i)=>i*1000/hz)}
      t.presentation = {durationMs:1000,display:signal,link:signal,commit:signal,draw:signal}
    }
    return run
  }
  const r = compare([[traced(),traced(80)]])
  assert.equal(r.pan.base.presentation.displayedHz,120)
  assert.equal(r.pan.base.changingFps,r.pan.candidate.changingFps)
  assert.ok(r.regressions.includes('zoom Chromium p95'))
  assert.ok(r.regressions.includes('pan Chromium display feedback'))
  assert.throws(()=>compare([[traced(),capture()]]), /mixed Chromium/)
  assert.throws(()=>compare([[capture(),{...capture(),displayClock:true}]]),/mixed window capture clocks/)
  assert.throws(()=>compare([[capture(),{...capture(),stages:[]}]]),/separately/)
  const stale=traced()
  stale.trials[1].presentation.display.times[1]=0
  assert.throws(()=>compare([[traced(),stale]]),/invalid Chromium/)
})
