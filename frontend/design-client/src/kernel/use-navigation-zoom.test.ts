import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { useNavigationZoom } from './use-navigation-zoom'

const owners: (() => void)[] = []
afterEach(() => { owners.splice(0).forEach(dispose => dispose()); vi.restoreAllMocks(); vi.unstubAllGlobals() })
/** Executes the real hook with a deterministic React dispatcher/RAF clock.
 * No canvas/GPU is created; lifecycle and scheduling are the assertions. */
function harness() {
  const states: any[] = [], refs: any[] = [], effects: any[] = [], frames = new Map<number, FrameRequestCallback>()
  const listeners = new Set<() => void>()
  let state = 0, ref = 0, effect = 0, next = 0, time = 0, layouts: (() => void)[] = []
  const page = { hidden: false, addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener) }
  vi.stubGlobal('document', page)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++next, callback); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => time)
  const dispatcher = {
    useState(initial: any) { const i = state++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], (value: any) => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
    useRef(initial: any) { return refs[ref++] ??= { current: initial } },
    useLayoutEffect(callback: () => any, deps: any[]) {
      const i = effect++, old = effects[i]
      if (!old || deps.some((value, j) => !Object.is(value, old.deps[j]))) layouts.push(() => {
        old?.cleanup?.(); effects[i] = { deps, cleanup: callback() }
      })
    },
  }
  const dispose = () => effects.forEach(value => value.cleanup?.())
  owners.push(dispose)
  return {
    render(zoom: number, identity = 'document', enabled = true,
      pan: { enabled?: boolean; held?: boolean; x?: number; y?: number; sampleOnFrame?: boolean; adaptiveQuiet?: boolean; settleAtMaximumZoom?: boolean;
        outwardWheelEnd?: { x: number; y: number; zoom: number } } = {}) {
      state = ref = effect = 0; layouts = []
      const internal = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
      const previous = internal.H
      let value: ReturnType<typeof useNavigationZoom>
      try { internal.H = dispatcher; value = useNavigationZoom({ x: pan.x || 0, y: pan.y || 0, zoom },
        identity, enabled, pan.enabled === true, pan.held === true, pan.sampleOnFrame === true,
        { adaptiveQuiet: pan.adaptiveQuiet === true, settleAtMaximumZoom: pan.settleAtMaximumZoom, outwardWheelEnd: pan.outwardWheelEnd }) }
      finally { internal.H = previous }
      layouts.forEach(run => run()); return value!
    },
    frame(at: number) { time = at; const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(at)) },
    visibility(hidden: boolean) { page.hidden = hidden; listeners.forEach(listener => listener()) },
    pendingCallbacks() { return [...frames.values()] },
    get pending() { return frames.size }, get listeners() { return listeners.size }, dispose,
  }
}

test('first changed input suppresses exact work before the sampled preview layout publication', () => {
  const h = harness()
  expect(h.render(.1).active).toBe(false)
  const changed = h.render(32)
  expect(changed.active).toBe(true)
  expect(changed.sample).toBeUndefined()
  expect(h.render(32).sample?.view.zoom).toBe(32)
  h.frame(160); expect(h.render(32).active).toBe(true)
  h.frame(176); expect(h.render(32).active).toBe(false)
  expect(h.pending).toBe(0)
})

test('the inward maximum starts exact work immediately and a reversal still enters motion', () => {
  const h = harness(), options = { enabled: true, settleAtMaximumZoom: true }
  h.render(128, 'document', true, options)
  expect(h.render(240, 'document', true, options).active).toBe(true)
  expect(h.render(256, 'document', true, { ...options, x: .375 }).active).toBe(false)
  expect(h.pending).toBe(0)
  expect(h.render(256, 'document', true, { ...options, x: .375 }).active).toBe(false)
  expect(h.render(240, 'document', true, options).active).toBe(true)
})

test('a physical release admits the matching outward camera and later input supersedes it', () => {
  const h = harness()
  h.render(256)
  expect(h.render(1.25).active).toBe(true)
  expect(h.render(1, 'document', true, { x: .25 }).active).toBe(true)
  const ended = { x: .25, y: 0, zoom: 1 }
  expect(h.render(1, 'document', true, { x: .25, outwardWheelEnd: ended }).active).toBe(false)
  expect(h.pending).toBe(0)
  // A wheel task generated before physical release can still arrive later.
  expect(h.render(.99, 'document', true, { x: .5, outwardWheelEnd: ended }).active).toBe(true)
  expect(h.render(.99, 'document', true, { x: .5, outwardWheelEnd: { x: .5, y: 0, zoom: .99 } }).active).toBe(false)
  expect(h.pending).toBe(0)
})

test('a stale outward release cannot settle another camera or owner', () => {
  const h = harness(), ended = { x: .25, y: 0, zoom: 1 }
  h.render(256)
  expect(h.render(1, 'document', true, { x: .5, outwardWheelEnd: ended }).active).toBe(true)
  h.render(2, 'document', true, { outwardWheelEnd: ended })
  expect(h.render(1, 'document', true, { x: .25, outwardWheelEnd: ended }).active).toBe(true)
  h.render(1, 'replacement', true, { x: .25, outwardWheelEnd: ended })
  expect(h.render(.99, 'replacement', true, { x: .56, outwardWheelEnd: ended }).active).toBe(true)
})

test('dense opt-in input begins final refinement after measured cadence without the fixed 160ms tail',()=>{
 const h=harness(),options={adaptiveQuiet:true}
 h.render(1,'document',true,options)
 for(let i=1;i<=9;i++){h.frame(i*20);h.render(1+i/10,'document',true,options)}
 h.frame(239);expect(h.render(1.9,'document',true,options).active).toBe(true)
 h.frame(240);expect(h.render(1.9,'document',true,options).active).toBe(false)
 expect(h.pending).toBe(0)
})

test('changing quiet policy retires the old scheduled callback',()=>{
 const h=harness();h.render(1,'document',true,{adaptiveQuiet:true});h.render(2,'document',true,{adaptiveQuiet:true})
 const old=h.pendingCallbacks()
 h.render(2,'document',true,{adaptiveQuiet:false})
 old.forEach(fn=>fn(1000))
 expect(h.render(2,'document',true,{adaptiveQuiet:false}).active).toBe(false)
 expect(h.pending).toBe(0)
})

test('pointer pan blocks exact admission from pointerdown and admits final camera on release without quiet delay', () => {
  const h = harness(), pan = { enabled: true, held: true, x: 10.375 }
  h.render(32, 'document', true, { enabled: true })
  expect(h.render(32, 'document', true, pan).active).toBe(true)
  expect(h.render(32, 'document', true, pan).sample?.view.x).toBe(10.375)
  h.frame(5000)
  expect(h.render(32, 'document', true, pan).active).toBe(true)
  const released = h.render(32, 'document', true, { enabled: true, held: false, x: 30.125 })
  expect(released.active).toBe(false)
  expect(released.panEnabled).toBe(true)
  expect(h.render(32, 'document', true, { enabled: true, x: 30.125 }).active).toBe(false)
  expect(h.pending).toBe(0)
})

test('first opted-in wheel-pan input suppresses exact work before the preview layout effect', () => {
  const h = harness()
  h.render(32, 'document', true, { enabled: true })
  const first = h.render(32, 'document', true, { enabled: true, x: 1 })
  expect(first.active).toBe(true); expect(first.sample).toBeUndefined()
  expect(h.render(32, 'document', true, { enabled: true, x: 1 }).sample?.view.x).toBe(1)
  h.frame(160); h.frame(176)
  expect(h.render(32, 'document', true, { enabled: true, x: 1 }).active).toBe(false)
})

test('identity replacement cancels old gesture timers and starts exact at its own camera', () => {
  const h = harness(); h.render(1); h.render(32); h.render(32)
  expect(h.pending).toBe(1)
  expect(h.render(2, 'replacement').active).toBe(false)
  expect(h.pending).toBe(0)
  h.frame(200)
  expect(h.render(2, 'replacement').active).toBe(false)
})

test('object drag or hidden surfaces disable navigation previews and cancel their timer', () => {
  const h = harness(); h.render(1); h.render(32); h.render(32)
  expect(h.render(32, 'document', false).active).toBe(false)
  expect(h.pending).toBe(0)
  expect(h.render(32).active).toBe(false)
})

test('page visibility suspends the gesture and resumes with a final exact target', () => {
  const h = harness(); h.render(1); h.render(32); h.render(32)
  h.visibility(true)
  const hidden = h.render(32)
  expect(hidden.suspended).toBe(true); expect(hidden.active).toBe(false); expect(h.pending).toBe(0)
  h.visibility(false)
  const visible = h.render(32)
  expect(visible.suspended).toBe(false); expect(visible.active).toBe(false)
})

test('unmount removes all gesture frame callbacks and visibility subscriptions', () => {
  const h = harness(); h.render(1); h.render(32)
  expect(h.pending).toBe(1); expect(h.listeners).toBe(1)
  h.dispose()
  expect(h.pending).toBe(0); expect(h.listeners).toBe(0)
})

test('the normal hook keeps conservative 160ms settling with one live RAF subscription', () => {
  const h = harness()
  h.render(1)
  for (let index = 1; index <= 20; index++) {
    h.frame(index * 8)
    expect(h.render(1 + index).active).toBe(true)
    h.render(1 + index)
    expect(h.pending).toBe(1)
  }
  for (let at = 168; at < 320; at += 8) {
    h.frame(at)
    expect(h.render(21).active).toBe(true)
    expect(h.pending).toBe(1)
  }
  h.frame(320)
  expect(h.render(21).active).toBe(false)
  expect(h.pending).toBe(0)
})

test('native hook coalesces all raw targets until RAF without losing the immediate first sample', () => {
  const h = harness(), policy = { sampleOnFrame: true }
  h.render(1, 'document', true, policy); h.render(2, 'document', true, policy)
  const first = h.render(2, 'document', true, policy).sample!
  expect(first.view.zoom).toBe(2)
  for (let zoom = 3; zoom <= 100; zoom++)
    expect(h.render(zoom, 'document', true, policy).sample).toBe(first)
  expect(h.pending).toBe(1)
  h.frame(8)
  const latest = h.render(100, 'document', true, policy).sample!
  expect(latest.view.zoom).toBe(100); expect(latest.sequence).toBe(first.sequence + 1)
  h.frame(159); expect(h.render(100, 'document', true, policy).active).toBe(true)
  h.frame(160); expect(h.render(100, 'document', true, policy).active).toBe(false)
})

test.each(['document', 'policy', 'disabled', 'visibility'] as const)('an already queued native RAF callback cannot publish after %s ownership is revoked', change => {
  const h = harness(), policy = { sampleOnFrame: true }
  h.render(1, 'document', true, policy); h.render(2, 'document', true, policy)
  const stale = h.pendingCallbacks()[0]
  if (change === 'visibility') { h.visibility(true); h.render(2, 'document', true, policy) }
  else h.render(2, change === 'document' ? 'replacement' : 'document', change !== 'disabled',
    change === 'policy' ? {} : policy)
  expect(h.pending).toBe(0)
  stale(500)
  expect(h.pending).toBe(0)
})
