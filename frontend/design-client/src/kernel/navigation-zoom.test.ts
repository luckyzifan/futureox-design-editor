/** Deterministic navigation scheduling contracts. These exercise the production
 * state machine, not a browser/GPU or a claim about rendered pixel quality. */
import { expect, test } from 'vitest'
import { navigationCoverageFlight } from './navigation-coverage'
import { RenderMailbox } from './render-mailbox'
import {
  NavigationZoom,
  NAVIGATION_ZOOM_DENSE_QUIET_MS,
  NAVIGATION_ZOOM_OCTAVE_RATIO,
  NAVIGATION_ZOOM_QUIET_MS,
  NAVIGATION_ZOOM_SAMPLE_MS,
  inFlightPreviewCancelRatio,
  navigationPreviewDensity,
  zoomDetailInsteadOfViewportPreview,
  type NavigationZoomSample,
} from './navigation-zoom'

const camera = (zoom: number, x = 0, y = 0) => ({ x, y, zoom })

test('normal zoom previews retain physical Retina density without experimental flags', () => {
  for (const zoom of [.26, .5, 1, 16, 32])
    expect(navigationPreviewDensity(2, 855, 888, false, zoom)).toBe(2)
  expect(navigationPreviewDensity(2, 855, 888, false, .25)).toBe(1)
})

function journal(owner: NavigationZoom) {
  const samples: { at: number; value: NavigationZoomSample }[] = []
  let sequence = owner.sample.sequence
  return {
    samples,
    record(at: number, value: NavigationZoomSample) {
      if (value.sequence !== sequence) {
        samples.push({ at, value })
        sequence = value.sequence
      }
    },
  }
}

test.each([60, 120])('one-second 0.1x to 32x zoom at %i Hz has bounded previews and one exact final target', hz => {
  const owner = new NavigationZoom(camera(.1)), log = journal(owner)
  const last = camera(32, -127.25, 63.125)
  for (let frame = 1; frame <= hz; frame++) {
    const at = frame * 1000 / hz, fraction = frame / hz
    const target = frame === hz ? last : camera(.1 * 320 ** fraction, last.x * fraction, last.y * fraction)
    log.record(at, owner.update(target, at))
    log.record(at, owner.frame(at))
    expect(owner.active).toBe(true)
  }
  for (let frame = 1; frame <= hz; frame++) {
    const at = 1000 + frame * 1000 / hz
    log.record(at, owner.frame(at))
  }
  const previews = log.samples.filter(sample => sample.value.active)
  const finals = log.samples.filter(sample => !sample.value.active)
  expect(previews.length).toBeGreaterThan(1)
  expect(previews.length).toBeLessThanOrEqual(8)
  for (let index = 1; index < previews.length; index++)
    expect(previews[index].at - previews[index - 1].at).toBeGreaterThanOrEqual(NAVIGATION_ZOOM_SAMPLE_MS - 1e-9)
  expect(finals).toHaveLength(1)
  expect(finals[0].at).toBeGreaterThanOrEqual(1000 + NAVIGATION_ZOOM_QUIET_MS)
  expect(finals[0].at).toBeLessThanOrEqual(1000 + NAVIGATION_ZOOM_QUIET_MS + 1000 / hz + 1e-8)
  expect(finals[0].value.view).toEqual(last)
  expect(owner.sample).toBe(finals[0].value)
  expect(owner.zoom).toBe(32)
  expect(owner.active).toBe(false)
  expect(owner.frame(10_000)).toBe(finals[0].value)
})

test('a dense inward overview starts exact work at the filtered floor, never a short resume', () => {
  const owner = new NavigationZoom(camera(.05), { adaptiveQuiet: 'filtered', includeTranslation: true })
  for (let n = 1; n <= 10; n++) owner.update(camera(.05 + n * .01), 25 * n)
  expect(owner.frame(290, 120).active).toBe(true)
  expect(owner.frame(297, 120).active).toBe(true)
  expect(owner.frame(298, 120)).toMatchObject({ active: false, view: camera(.05 + .1) })
  owner.update(camera(.2), 310)
  expect(owner.frame(360, 120).active).toBe(true)
  expect(owner.frame(380, 120).active).toBe(true)
  expect(owner.frame(470, 120).active).toBe(false)
})

test('an explicit wheel end finishes only the exact current camera, never an active pan', () => {
  const owner = new NavigationZoom(camera(.05), { adaptiveQuiet: 'filtered', includeTranslation: true })
  owner.update(camera(.1), 10)
  expect(owner.finishWheel(camera(.099), 11)).toBeUndefined()
  expect(owner.finishWheel(camera(.1, 1), 11)).toBeUndefined()
  expect(owner.finishWheel(camera(.1), 12)).toMatchObject({ active: false, view: camera(.1) })
  expect(owner.finishWheel(camera(.1), 13)).toBeUndefined()
  owner.update(camera(.2), 14, true)
  expect(owner.finishWheel(camera(.2), 15)).toBeUndefined()
  expect(owner.active).toBe(true)
})

test('80ms wheel bursts retain the conservative quiet window and two observed stable frames', () => {
  const owner = new NavigationZoom(camera(1)), log = journal(owner)
  for (let at = 0; at <= 720; at += 16) {
    if (at % 80 === 0) log.record(at, owner.update(camera(2 + at / 80), at))
    log.record(at, owner.frame(at))
    expect(owner.active).toBe(true)
  }
  log.record(879, owner.frame(879))
  expect(owner.active).toBe(true)
  log.record(880, owner.frame(880))
  expect(owner.active).toBe(false)
  expect(log.samples.filter(sample => !sample.value.active)).toHaveLength(1)
  expect(owner.sample.view).toEqual(camera(11))
})

test('reversal to the original scale retains the activity window and final latest camera', () => {
  const owner = new NavigationZoom(camera(.1)), log = journal(owner)
  log.record(0, owner.update(camera(32, -200, 20), 0))
  log.record(80, owner.update(camera(.1, 3.25, -4.5), 80))
  expect(owner.active).toBe(true)
  log.record(160, owner.frame(160))
  expect(owner.sample.view).toEqual(camera(.1, 3.25, -4.5))
  expect(owner.active).toBe(true)
  log.record(240, owner.frame(240))
  expect(owner.active).toBe(false)
  expect(log.samples.filter(sample => !sample.value.active)).toHaveLength(1)
  expect(owner.sample.view).toEqual(camera(.1, 3.25, -4.5))
})

test('sees inward reversal below the last exact scale and publishes it before the dense guard', () => {
  const owner = new NavigationZoom(camera(32))
  owner.update(camera(1), 0)
  expect(owner.isZoomingIn(camera(1))).toBe(false)

  const returning = camera(5.6)
  expect(owner.isZoomingIn(returning)).toBe(true)
  const reversed = owner.update(returning, 36)
  expect(reversed.active).toBe(true)
  expect(reversed.view).toEqual(returning)
  expect(owner.sample).toBe(reversed)
  expect(owner.isZoomingIn(returning)).toBe(true)

  owner.frame(195)
  owner.frame(196)
  expect(owner.active).toBe(false)
  expect(owner.isZoomingIn(returning)).toBe(false)
})

test.each([false, true])('same-scale wheel translation clears inward motion with pan preview=%s', includeTranslation => {
  const owner = new NavigationZoom(camera(32), { includeTranslation })
  owner.update(camera(1), 0)
  owner.update(camera(5.6), 36)
  expect(owner.isZoomingIn(camera(5.6))).toBe(true)

  const panned = camera(5.6, 17, -9)
  expect(owner.isZoomingIn(panned)).toBe(false)
  owner.update(panned, 72)
  expect(owner.isZoomingIn(panned)).toBe(false)
})

test.each([false, true])('outward preview deferral ends on pan and reversal with pan preview=%s', includeTranslation => {
  const owner = new NavigationZoom(camera(10.014159084591377), { includeTranslation })
  const outward = camera(7.508231860198289, -3740.789870899356, -6351.392210458063)
  expect(owner.isZoomingOut(outward)).toBe(true)
  owner.update(outward, 0)
  expect(owner.isZoomingOut(outward)).toBe(true)

  const panned = { ...outward, x: outward.x - 25 }
  expect(owner.isZoomingOut(panned)).toBe(false)
  owner.update(panned, 20)
  expect(owner.isZoomingOut(panned)).toBe(false)

  const inward = { ...panned, zoom: 9 }
  expect(owner.isZoomingOut(inward)).toBe(false)
  owner.update(inward, 40)
  expect(owner.isZoomingOut(inward)).toBe(false)
})

test('only actual translation in an active outward gesture can yield its old capture', () => {
  const owner = new NavigationZoom(camera(32), { includeTranslation: true })
  const outward = camera(1, -151.5, -507), moved = camera(1, -111.625, -507)
  owner.update(outward, 0)
  owner.update(outward, 68, true)
  expect(owner.isPanningAfterZoomOut(outward)).toBe(false)
  expect(owner.isPanningAfterZoomOut(moved)).toBe(true)
  owner.update(moved, 92, true)
  expect(owner.isPanningAfterZoomOut(moved)).toBe(true)
  expect(owner.isPanningAfterZoomOut(camera(2, moved.x, moved.y))).toBe(false)
  owner.update(moved, 170)
  expect(owner.isPanningAfterZoomOut(moved)).toBe(false)
  owner.update(camera(32), 200)
  owner.update(outward, 400)
  owner.frame(550)
  owner.frame(560)
  expect(owner.active).toBe(false)
  expect(owner.isPanningAfterZoomOut(moved)).toBe(false)
})

test('fixed-scale pans never enter the temporary zoom tier', () => {
  const owner = new NavigationZoom(camera(32)), original = owner.sample
  for (let index = 1; index <= 240; index++) {
    const now = index * 1000 / 120
    owner.update(camera(32, index * 2.25, -index * .75), now)
    owner.frame(now)
    expect(owner.active).toBe(false)
    expect(owner.sample).toBe(original)
  }
})

test('opted-in pointer pan stays provisional through pauses and releases the exact final camera immediately', () => {
  const owner = new NavigationZoom(camera(32), { includeTranslation: true })
  expect(owner.update(camera(32), 0, true).active).toBe(true)
  for (let index = 1; index <= 20; index++) {
    owner.update(camera(32, index * 12.25, index * -3.5), index * 16, true)
    expect(owner.frame(index * 16).active).toBe(true)
  }
  expect(owner.frame(5000).active).toBe(true)
  const final = camera(32, 250.375, -80.125)
  const released = owner.update(final, 5001, false)
  expect(released).toMatchObject({ active: false, view: final })
  expect(owner.frame(5010)).toBe(released)
  expect(owner.update(final, 5020)).toBe(released)
})

test('opted-in wheel translation waits for the existing quiet boundary and emits one latest exact camera', () => {
  const owner = new NavigationZoom(camera(32), { includeTranslation: true }), log = journal(owner)
  for (let at = 0; at <= 640; at += 80) {
    log.record(at, owner.update(camera(32, at + 1, -at), at))
    log.record(at + 16, owner.frame(at + 16))
    expect(owner.active).toBe(true)
  }
  log.record(799, owner.frame(799)); expect(owner.active).toBe(true)
  log.record(800, owner.frame(800)); expect(owner.active).toBe(false)
  const finals = log.samples.filter(sample => !sample.value.active)
  expect(finals).toHaveLength(1)
  expect(finals[0].value.view).toEqual(camera(32, 641, -640))
})

test('dense wheel pan after zoom-out starts exact repair after its measured cadence', () => {
  const owner = new NavigationZoom(camera(8), { includeTranslation: true, adaptiveQuiet: 'filtered' })
  owner.update(camera(.5), 0)
  for (let n = 1; n <= 9; n++) owner.update(camera(.5, n * 12), n * 32)
  const at = 9 * 32
  expect(owner.frame(at + 16).active).toBe(true)
  expect(owner.frame(at + 71).active).toBe(true)
  expect(owner.frame(at + 72)).toMatchObject({ active: false, view: camera(.5, 108) })

  const resumedAt = at + 80
  owner.update(camera(.5, 120), resumedAt)
  expect(owner.frame(resumedAt + 72).active).toBe(true)
  expect(owner.frame(resumedAt + NAVIGATION_ZOOM_QUIET_MS).active).toBe(false)
})

test.each(['in', 'out', 'pan'] as const)('filtered dense inward refinement followed by %s uses its current camera', direction => {
  const owner = new NavigationZoom(camera(1), { includeTranslation: true, adaptiveQuiet: 'filtered' })
  for (let n = 1; n <= 12; n++) owner.update(camera(n + 1), 8 * n)
  expect(owner.frame(104).active).toBe(true)
  expect(owner.frame(143).active).toBe(true)
  expect(owner.frame(144)).toMatchObject({ active: false, view: camera(13) })

  const resumedAt = 152
  const next = direction === 'in' ? camera(14) : direction === 'out' ? camera(12) : camera(13, 100)
  expect(owner.update(next, resumedAt).active).toBe(true)
  expect(owner.frame(resumedAt + 48).active).toBe(true)
  expect(owner.frame(resumedAt + NAVIGATION_ZOOM_QUIET_MS)).toMatchObject({ active: false, view: next })
})

test('a pan during zoom retains the most recent camera for the exact final sample', () => {
  const owner = new NavigationZoom(camera(1))
  owner.update(camera(32), 0)
  owner.update(camera(32, 99.25, -43.125), 80)
  owner.frame(160)
  expect(owner.active).toBe(true)
  owner.frame(176)
  expect(owner.active).toBe(false)
  expect(owner.sample.view).toEqual(camera(32, 99.25, -43.125))
})

test('published samples are detached from caller input and later updates', () => {
  const owner = new NavigationZoom(camera(1)), input = camera(4, 1, 2)
  const first = owner.update(input, 0)
  input.zoom = 99; input.x = 500
  expect(first.view).toEqual(camera(4, 1, 2))
  owner.update(camera(32, 7, 8), 160)
  expect(first.view).toEqual(camera(4, 1, 2))
  expect(owner.sample.sequence).toBe(first.sequence + 1)
})

test('unchanged cameras over 1200 frames do not publish preview or exact work', () => {
  const view = camera(32, 10.25, -70.125), owner = new NavigationZoom(view), initial = owner.sample
  for (let frame = 1; frame <= 1200; frame++) {
    const now = frame * 1000 / 120
    expect(owner.update({ ...view }, now)).toBe(initial)
    expect(owner.frame(now)).toBe(initial)
  }
  expect(owner.sample.sequence).toBe(0)
  expect(owner.active).toBe(false)
})

test('identical target updates cannot spend the preview cadence on duplicate pixels', () => {
  const owner = new NavigationZoom(camera(1)), target = camera(32, -50, 20)
  const first = owner.update(target, 0)
  for (let now = 16; now < 160; now += 16) {
    expect(owner.update({ ...target }, now)).toBe(first)
    expect(owner.frame(now)).toBe(first)
  }
  const final = owner.frame(160)
  expect(final.active).toBe(false)
  expect(final.sequence).toBe(first.sequence + 1)
  expect(final.view).toEqual(target)
})

test('settled cameras emit neither repeated exact work nor later previews from periodic frames', () => {
  const owner = new NavigationZoom(camera(.1)), target = camera(32, -20.5, 80.25)
  owner.update(target, 0)
  owner.frame(160)
  const final = owner.frame(176)
  expect(final.active).toBe(false)
  for (let frame = 1; frame <= 1200; frame++) {
    const now = 176 + frame * 1000 / 120
    expect(owner.update({ ...target }, now)).toBe(final)
    expect(owner.frame(now)).toBe(final)
  }
  expect(owner.sample.sequence).toBe(final.sequence)
})

test.each([
  [1, 800, 600], [2, 800, 600], [3, 1920, 1080],
  [2, 3840, 2160], [1.25, 5000, 64], [.75, 640, 480],
])('temporary preview density stays bounded for DPR %s and %s by %s viewport', (dpr, width, height) => {
  const density = navigationPreviewDensity(dpr, width, height)
  expect(density).toBeGreaterThan(0)
  expect(density).toBeLessThanOrEqual(Math.min(dpr, 1))
  expect(width * height * density * density).toBeLessThanOrEqual(1_048_576 + 1e-6)
  expect(Math.max(width, height) * density).toBeLessThanOrEqual(2048 + 1e-9)
})

test('small viewports keep available density and zero layout dimensions remain finite', () => {
  expect(navigationPreviewDensity(2, 800, 600)).toBe(1)
  expect(navigationPreviewDensity(.75, 640, 480)).toBe(.75)
  expect(navigationPreviewDensity(2, 0, 0)).toBe(1)
})

test.each([60, 90, 120, 144, 240])('experimental dense %i Hz zoom admits exact work within its measured quiet window', hz => {
  const owner = new NavigationZoom(camera(1), { adaptiveQuiet: true }), step = 1000 / hz
  let now = 0
  for (let index = 0; index < hz; index++) {
    now = index * step
    owner.update(camera(1 + index / hz * 31, index, -index), now)
    owner.frame(now)
    expect(owner.active).toBe(index > 0)
  }
  const lastAt = now, expected = { ...owner.sample.view }
  const finalCamera = camera(32, 127.25, -91.125)
  owner.update(finalCamera, now)
  while (owner.active && now - lastAt < 200) owner.frame(now += step)
  expect(owner.active).toBe(false)
  expect(now - lastAt).toBeLessThanOrEqual(Math.max(48, 3 * step) + step + 1e-8)
  expect(owner.sample.view).toEqual(finalCamera)
  expect(owner.sample.view).not.toEqual(expected)
})

test('only sustained high-rate unfiltered zoom begins exact repair after four missed inputs', () => {
  for (const adaptiveQuiet of [false, true, 'filtered'] as const) {
    for (const step of [9, 16]) {
      const owner = new NavigationZoom(camera(1), { adaptiveQuiet })
      for (let i = 0; i <= 8; i++) owner.update(camera(2 + i), i * step)
      const end = 8 * step
      expect(owner.frame(end + 18).active).toBe(true)
      expect(owner.frame(end + 35).active).toBe(true)
      expect(owner.frame(end + 36).active).toBe(!(adaptiveQuiet === true && step === 9))
      expect(owner.frame(end + 48).active).toBe(!adaptiveQuiet)
      expect(owner.frame(end + 160)).toMatchObject({ active: false, view: camera(10) })
    }
  }
})

test('experimental one isolated change and short bursts cannot learn a fast cadence', () => {
  for (const changes of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const owner = new NavigationZoom(camera(1), { adaptiveQuiet: true })
    for (let index = 0; index < changes; index++) owner.update(camera(2 + index), index * 8)
    const last = (changes - 1) * 8
    for (let elapsed = 8; elapsed < 160; elapsed += 8) {
      owner.frame(last + elapsed)
      expect(owner.active).toBe(true)
    }
    owner.frame(last + 160)
    expect(owner.active).toBe(false)
  }
})

test('experimental a recent slow interval protects irregular gestures instead of using the fastest sample', () => {
  const owner = new NavigationZoom(camera(1), { adaptiveQuiet: true })
  for (const [index, at] of [0, 8, 16, 96, 104, 112].entries()) owner.update(camera(2 + index), at)
  for (let at = 120; at < 272; at += 8) {
    owner.frame(at)
    expect(owner.active).toBe(true)
  }
  owner.frame(272)
  expect(owner.active).toBe(false)
})

test('experimental a later isolated gesture does not inherit a previous dense cadence', () => {
  const owner = new NavigationZoom(camera(1), { adaptiveQuiet: true })
  for (let index = 0; index < 20; index++) owner.update(camera(2 + index), index * 8)
  owner.frame(192); owner.frame(200)
  expect(owner.active).toBe(false)
  owner.update(camera(32), 1000)
  for (let at = 1008; at < 1160; at += 8) {
    owner.frame(at)
    expect(owner.active).toBe(true)
  }
  owner.frame(1160)
  expect(owner.active).toBe(false)
})

test('long frame suspension still needs two observed frames before exact admission', () => {
  const owner = new NavigationZoom(camera(1))
  for (let index = 0; index < 20; index++) owner.update(camera(2 + index), index * 8)
  owner.frame(1000)
  expect(owner.active).toBe(true)
  owner.frame(1016)
  expect(owner.active).toBe(false)
})

test('experimental an unexpected long gap after a dense burst starts a fresh gesture with the newest target', () => {
  const owner = new NavigationZoom(camera(1), { adaptiveQuiet: true })
  for (let index = 0; index < 20; index++) {
    owner.update(camera(2 + index), index * 8)
    owner.frame(index * 8)
  }
  for (let at = 160; at <= 200; at += 8) owner.frame(at)
  expect(owner.active).toBe(false)
  const sequence = owner.sample.sequence
  const resumed = camera(32, -53.125, 22.25)
  owner.update(resumed, 240)
  expect(owner.active).toBe(true)
  expect(owner.sample.sequence).toBe(sequence + 1)
  // The new gesture does not inherit the old fast cadence.
  for (let at = 248; at < 400; at += 8) {
    owner.frame(at)
    expect(owner.active).toBe(true)
  }
  owner.frame(400)
  expect(owner.active).toBe(false)
  expect(owner.sample.view).toEqual(resumed)
})

test('experimental pause/resume refinement keeps one running job plus the latest request and commits only the latest camera', async () => {
  const owner = new NavigationZoom(camera(.1), { adaptiveQuiet: true }), mailbox = new RenderMailbox()
  const calls: number[] = [], published: NavigationZoomSample[] = [], jobs: Promise<void>[] = []
  let release!: () => void, cancelled = 0, active = 0, peak = 0
  const submit = (sample: NavigationZoomSample, hold = false) => {
    const current = () => owner.sample === sample
    jobs.push(mailbox.run(current, async () => {
      calls.push(sample.sequence); peak = Math.max(peak, ++active)
      if (hold) await new Promise<void>(resolve => { release = resolve })
      active--
      // The production surface also rechecks current ownership before its
      // completed plan commits. A running render may retain useful world
      // pixels without publishing the obsolete camera as the final view.
      if (current()) published.push(sample)
    }).catch(error => {
      expect(String(error)).toContain('PREVIEW_CANCELLED'); cancelled++
    }))
  }
  owner.update(camera(2), 0)
  owner.frame(160); owner.frame(176)
  expect(owner.active).toBe(false)
  submit(owner.sample, true)
  await Promise.resolve()
  const first = owner.sample.sequence
  let scheduled = 1
  for (let burst = 1; burst <= 320; burst++) {
    const base = burst * 240
    for (let input = 0; input < 10; input++) {
      const before = owner.sample
      owner.update(camera(3 + input + burst / 1000, burst / 8, -burst / 16), base + input * 8)
      if (owner.sample !== before) { submit(owner.sample); scheduled++ }
    }
    for (let at = base + 80; at <= base + 120; at += 8) owner.frame(at)
    expect(owner.active).toBe(false)
    submit(owner.sample); scheduled++
  }
  const finalView = camera(32, -53.125, 22.25)
  owner.update(finalView, 200_000)
  owner.frame(200_160); owner.frame(200_176)
  submit(owner.sample); scheduled++
  await Promise.resolve(); await Promise.resolve()
  expect(cancelled).toBe(scheduled - 2)
  expect(calls).toEqual([first])
  expect(published).toEqual([])
  release()
  await Promise.all(jobs)
  expect(peak).toBe(1)
  expect(calls).toEqual([first, owner.sample.sequence])
  expect(published).toEqual([owner.sample])
  expect(published[0].active).toBe(false)
  expect(published[0].view).toEqual(finalView)
})

function shortResumeTrace(hz: number, bursts: number, changes: number, period: number, adaptiveQuiet = false) {
  const owner = new NavigationZoom(camera(1), { adaptiveQuiet }), mailbox = new RenderMailbox()
  const inputs = Array.from({ length: bursts }, (_, burst) =>
    Array.from({ length: changes }, (_, index) => ({ at: burst * period + index * 8,
      view: camera(2 + (burst * changes + index) / 100, burst + .125, -index - .25) }))).flat()
  const completed: { at: number; sample: NavigationZoomSample }[] = []
  let sequence = 0, input = 0
  const accept = async (at: number, sample: NavigationZoomSample) => {
    if (sample.sequence === sequence) return
    sequence = sample.sequence
    // Every admitted render completes before the next input. Backlog pruning
    // cannot conceal repeated completed exact refinement in this regression.
    await mailbox.run(() => owner.sample === sample, async () => { completed.push({ at, sample }) })
  }
  return (async () => {
    const end = inputs.at(-1)!.at
    for (let frame = 0; frame * 1000 / hz <= end + 400; frame++) {
      const at = frame * 1000 / hz
      while (input < inputs.length && inputs[input].at <= at + 1e-8) {
        const next = inputs[input++]
        await accept(next.at, owner.update(next.view, next.at))
      }
      await accept(at, owner.frame(at))
    }
    return { owner, completed, finalView: inputs.at(-1)!.view, end }
  })()
}

test.each([60, 120, 144])('fast-completing %i Hz renderer cannot refine once per short wheel burst', async hz => {
  const { owner, completed, finalView, end } = await shortResumeTrace(hz, 13, 5, 96)
  const exact = completed.filter(row => !row.sample.active), previews = completed.filter(row => row.sample.active)
  expect(exact).toHaveLength(1)
  expect(previews.length).toBeLessThanOrEqual(Math.ceil((end + 160) / 160) + 1)
  expect(exact.at(-1)!.sample.view).toEqual(finalView)
  expect(exact.at(-1)!.at - end).toBeGreaterThanOrEqual(160 - 1e-8)
  expect(owner.active).toBe(false)
})

test('experimental short-resume fallback cannot be forgotten by long dense bursts or ten seconds of continued input', async () => {
  for (const [bursts, changes, period] of [[101, 5, 96], [20, 20, 224]]) {
    const { completed, finalView, end } = await shortResumeTrace(120, bursts, changes, period, true)
    const exact = completed.filter(row => !row.sample.active)
    expect(exact).toHaveLength(changes === 5 ? 1 : 2)
    expect(exact.at(-1)!.at - end).toBeGreaterThanOrEqual(160 - 1e-8)
    expect(exact.at(-1)!.sample.view).toEqual(finalView)
  }
})

test('experimental mode: a genuine 160ms input gap restores fast dense settling after a short-resume fallback', async () => {
  const { owner, end } = await shortResumeTrace(120, 20, 20, 224, true)
  const start = end + 500
  for (let index = 0; index < 20; index++) {
    owner.update(camera(10 + index), start + index * 8)
    owner.frame(start + index * 8)
  }
  const last = start + 19 * 8
  for (let at = last + 8; at <= last + 48; at += 8) owner.frame(at)
  expect(owner.active).toBe(false)
  expect(owner.sample.view).toEqual(camera(29))
})

test('default conservative scheduling never enables adaptive refinement for long repeated dense bursts', async () => {
  for (const [bursts, changes, period] of [[101, 5, 96], [20, 20, 224]]) {
    const { completed, finalView, end } = await shortResumeTrace(120, bursts, changes, period)
    const exact = completed.filter(row => !row.sample.active)
    expect(exact).toHaveLength(1)
    expect(exact[0].sample.view).toEqual(finalView)
    expect(exact[0].at - end).toBeGreaterThanOrEqual(160 - 1e-8)
  }
})

test('pending-age diagnostics do not sample or settle navigation', () => {
  const owner = new NavigationZoom({ x: 0, y: 0, zoom: 1 })
  expect(owner.pendingAge(0)).toBe(0)
  owner.update({ x: 0, y: 0, zoom: 2 }, 10)
  expect(owner.pendingAge(20)).toBe(0)
  owner.update({ x: 0, y: 0, zoom: 3 }, 30)
  const sample = owner.sample
  expect(owner.pendingAge(70)).toBe(60)
  expect(owner.sample).toBe(sample)
  expect(owner.active).toBe(true)
  owner.frame(170)
  expect(owner.pendingAge(170)).toBe(0)
})

test('opt-in frame sampling publishes first input immediately, then only the latest target once per frame', () => {
  const owner = new NavigationZoom(camera(1), { sampleOnFrame: true })
  const first = owner.update(camera(2), 0)
  expect(first.active).toBe(true); expect(first.view).toEqual(camera(2))
  for (let i = 1; i <= 200; i++) expect(owner.update(camera(2 + i, i, -i), i / 100)).toBe(first)
  const frame = owner.frame(8)
  expect(frame.sequence).toBe(first.sequence + 1); expect(frame.view).toEqual(camera(202, 200, -200))
  expect(owner.frame(16)).toBe(frame) // no identical old pixel submissions.
  expect(owner.frame(161).active).toBe(true)
  const final = owner.frame(162)
  expect(final.active).toBe(false); expect(final.view).toEqual(frame.view)
})

test('native frame policy retains flushed pointer release and conservative quiet ownership', () => {
  const owner = new NavigationZoom(camera(4), { sampleOnFrame: true, includeTranslation: true })
  owner.update(camera(4, .125, -.375), 0, true)
  owner.update(camera(4, 20.125, -.375), 1, true)
  expect(owner.frame(8).view).toEqual(camera(4, 20.125, -.375))
  const release = owner.update(camera(4, 21.25, -.625), 9, false)
  expect(release.active).toBe(false); expect(release.view).toEqual(camera(4, 21.25, -.625))
  expect(owner.frame(1000)).toBe(release)
})

test('a fit bitmap stretched past the preview ratio yields the viewport capture to closer tiles', () => {
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, displayedZoom: 0.403, requestedZoom: 3.942 })).toBe(true)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, displayedZoom: 0.377, requestedZoom: 1.589 })).toBe(true)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, displayedZoom: 0.403, requestedZoom: 0.7 })).toBe(false)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, displayedZoom: 1, requestedZoom: 2 })).toBe(false)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, displayedZoom: 3.942, requestedZoom: 0.88 })).toBe(false)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: false, displayedZoom: 0.403, requestedZoom: 3.942 })).toBe(false)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, displayedZoom: 0.403, requestedZoom: 0.9 })).toBe(false)
  expect(zoomDetailInsteadOfViewportPreview({ navigating: true, requestedZoom: 3.942 })).toBe(false)
})

test('a stretched fit bitmap yields an undelivered mid-zoom capture so current-density tiles can run', () => {
  const stretched = { navigating: true, displayedZoom: 0.403, requestedZoom: 3.942 }
  expect(inFlightPreviewCancelRatio(stretched)).toBe(1)
  let cancelled = 0
  const flight = navigationCoverageFlight({}, 1, {
    zoom: 2, bounds: { x: 0, y: 0, width: 1000, height: 640 }, cancel: () => { cancelled++ },
  })
  // 3.942 is within 2× of this capture, so the ordinary preview ratio keeps it.
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: 3.942 })).toBe(false)
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: 3.942 }, inFlightPreviewCancelRatio(stretched))).toBe(true)
  expect(cancelled).toBe(1)
  const live = navigationCoverageFlight({}, 1, {
    zoom: 3.942, bounds: { x: 0, y: 0, width: 1000, height: 640 }, cancel: () => { throw Error('live capture cancelled') },
  })
  expect(live.cancelStaleZoomIn({ x: 0, y: 0, zoom: 3.942 }, inFlightPreviewCancelRatio(stretched))).toBe(false)
  const near = { navigating: true, displayedZoom: 1, requestedZoom: 1.8 }
  expect(inFlightPreviewCancelRatio(near)).toBe(2)
  const nearer = navigationCoverageFlight({}, 1, {
    zoom: 1.2, bounds: { x: 0, y: 0, width: 10, height: 10 }, cancel: () => { throw Error('near capture cancelled') },
  })
  expect(nearer.cancelStaleZoomIn({ x: 0, y: 0, zoom: 1.8 }, inFlightPreviewCancelRatio(near))).toBe(false)
})

test.each([1, 1.25, 2, 3])('native navigation keeps real DPR %s without changing the default or startup density', dpr => {
  const width = 855, height = 888
  expect(navigationPreviewDensity(dpr, width, height, true)).toBe(dpr)
  expect(navigationPreviewDensity(dpr, width, height)).toBe(Math.min(dpr, 1))
  // Native output is not silently lowered to evade the ordinary size gate.
  expect(navigationPreviewDensity(dpr, 9000, 9000, true)).toBe(dpr)
  expect(navigationPreviewDensity(dpr, 9000, 9000)).toBeLessThan(1)
})

test.each([true, 'filtered'] as const)(
  '48-step 8ms wheel zoom-in (1x -> 31.69x) and immediate reversal (31.69x -> 1x) promote octave samples and settle fast (%s)',
  adaptiveQuiet => {
    const owner = new NavigationZoom(camera(1), { adaptiveQuiet, includeTranslation: true })
    const log = journal(owner)
    const stepFactor = Math.exp(0.072) // 48 steps of deltaY = -24 -> ~31.69x

    // 1. 48 inward wheel events at 8ms intervals (1.0x -> ~31.69x over 384ms).
    let zoom = 1
    for (let step = 1; step <= 48; step++) {
      const at = step * 8
      zoom *= stepFactor
      const target = camera(zoom, (640 + 31) * (1 - zoom), (410 + 17) * (1 - zoom))
      log.record(at, owner.update(target, at))
      if (step % 2 === 0) log.record(at, owner.frame(at))
      expect(owner.active).toBe(true)
    }

    const inwardPreviews = log.samples.filter(entry => entry.value.active)
    // Fixed 160ms cadence only emitted 3 samples (4.2x jumps); octave pacing emits 5.
    expect(inwardPreviews.length).toBeGreaterThanOrEqual(5)
    for (let i = 1; i < inwardPreviews.length; i++) {
      expect(inwardPreviews[i].at - inwardPreviews[i - 1].at).toBeGreaterThanOrEqual(NAVIGATION_ZOOM_DENSE_QUIET_MS - 1e-9)
      const ratio = inwardPreviews[i].value.view.zoom / inwardPreviews[i - 1].value.view.zoom
      expect(ratio).toBeGreaterThan(NAVIGATION_ZOOM_OCTAVE_RATIO)
      expect(ratio).toBeLessThan(2.25)
    }
    const lastInwardSampleZoom = owner.sample.view.zoom

    // 2. Immediate 48 outward wheel events at 8ms intervals (~31.69x -> 1.0x over 384ms).
    const beforeReversalCount = log.samples.length
    for (let step = 1; step <= 48; step++) {
      const at = 384 + step * 8
      zoom = step === 48 ? 1 : zoom / stepFactor
      const target = camera(zoom, (640 + 31) * (1 - zoom), (410 + 17) * (1 - zoom))
      log.record(at, owner.update(target, at))
      if (step % 2 === 0) log.record(at, owner.frame(at))
      expect(owner.active).toBe(true)
    }

    const outwardPreviews = log.samples.slice(beforeReversalCount).filter(entry => entry.value.active)
    expect(outwardPreviews.length).toBeGreaterThanOrEqual(4)
    // Outward reversal must never promote a higher zoom than the last inward sample.
    expect(outwardPreviews[0].value.view.zoom).toBeLessThan(lastInwardSampleZoom)
    for (let i = 1; i < outwardPreviews.length; i++) {
      expect(outwardPreviews[i].at - outwardPreviews[i - 1].at).toBeGreaterThanOrEqual(NAVIGATION_ZOOM_DENSE_QUIET_MS - 1e-9)
      expect(outwardPreviews[i].value.view.zoom).toBeLessThan(outwardPreviews[i - 1].value.view.zoom)
    }

    // 3. Sustained dense outward burst settles in 48ms (not 160ms), even on filtered pages.
    const reversedEndAt = 384 + 48 * 8
    log.record(reversedEndAt + 16, owner.frame(reversedEndAt + 16))
    log.record(reversedEndAt + 32, owner.frame(reversedEndAt + 32))
    expect(owner.active).toBe(true)
    log.record(reversedEndAt + NAVIGATION_ZOOM_DENSE_QUIET_MS, owner.frame(reversedEndAt + NAVIGATION_ZOOM_DENSE_QUIET_MS))
    expect(owner.active).toBe(false)
    expect(owner.sample).toMatchObject({ active: false, view: camera(1, 0, 0) })
  },
)

test('a short hesitant reversal after a dense inward burst resets cadence and keeps the 160ms outward guard', () => {
  const owner = new NavigationZoom(camera(1), { adaptiveQuiet: 'filtered', includeTranslation: true })
  for (let step = 1; step <= 12; step++) owner.update(camera(1 + step), step * 8)
  // Only 3 reverse wheel ticks (< 8 required intervals): must not inherit the inward 8ms cadence.
  owner.update(camera(11), 104)
  owner.update(camera(9), 112)
  owner.update(camera(7), 120)
  for (let at = 128; at < 120 + NAVIGATION_ZOOM_QUIET_MS; at += 16) {
    expect(owner.frame(at).active).toBe(true)
  }
  expect(owner.frame(120 + NAVIGATION_ZOOM_QUIET_MS)).toMatchObject({ active: false, view: camera(7) })
})

test('camera-dependent dense zoom settles early at low zoom without moving the preview deadline', () => {
  const dense = new NavigationZoom(camera(1), { adaptiveQuiet: 'camera-dependent' })
  const original = new NavigationZoom(camera(1))
  for (let i = 1; i <= 12; i++) {
    const target = camera(1 + i / 16)
    expect(dense.update(target, i * 8)).toEqual(original.update(target, i * 8))
  }
  expect(dense.frame(112).active).toBe(true)
  expect(dense.frame(143).active).toBe(true)
  expect(dense.frame(144)).toMatchObject({ active: false, view: camera(1.75) })
  expect(original.frame(144).active).toBe(true)
  dense.update(camera(1.72), 152)
  expect(dense.frame(168).active).toBe(true)
  expect(dense.frame(200).active).toBe(true)
  expect(dense.frame(312).active).toBe(false)
})

test('one dropped wheel callback does not triple the settle delay after cadence recovers', () => {
  const run = (gaps: number[], hz?: number) => {
    const owner = new NavigationZoom(camera(1), { adaptiveQuiet: 'filtered', includeTranslation: true })
    let now = 0
    owner.update(camera(1.01), now)
    for (const gap of gaps) owner.update(camera(1.01 + (now += gap) / 1000), now)
    owner.frame(now + 24, hz)
    return owner.frame(now + 80, hz)
  }
  const recovered = [16, 16, 50, 16, 16, 16, 16, 16]
  expect(run(recovered, 60)).toMatchObject({ active: false, view: camera(1.01 + 162 / 1000) })
  expect(run(recovered).active).toBe(true)
  expect(run([16,16,16,16,16,16,16,50], 120).active).toBe(true)
  expect(run([16,16,50,16,50,16,16,16], 120).active).toBe(true)
})

test('camera-dependent high zoom keeps its original preview cadence and quiet guard', () => {
  const paced = new NavigationZoom(camera(1), { adaptiveQuiet: 'camera-dependent' })
  const control = new NavigationZoom(camera(1))
  for (let i = 1; i <= 12; i++) {
    const target = camera(1 + i / 2)
    expect(paced.update(target, i * 8)).toEqual(control.update(target, i * 8))
  }
  for (const time of [112, 144, 192, 255, 256]) expect(paced.frame(time)).toEqual(control.frame(time))
  expect(paced.active).toBe(false)
})

test.each([120,144,240])('an active %d Hz zoom samples the latest drifting target before the long preview timeout', hz => {
  const start = { x:0,y:0,zoom:1 }
  const sample = { ...start,zoom:1.02 }
  const newest = { ...start,zoom:1.25 }
  for (const frequency of [undefined,60,hz]) {
    const owner = new NavigationZoom(start)
    owner.update(sample,0)
    owner.update({ ...start,zoom:1.14 },5)
    owner.update(newest,10)
    expect(owner.frame(11,frequency).view).toEqual(sample)
    expect(owner.frame(40,frequency).view).toEqual(frequency === hz ? newest : sample)
    expect(owner.frame(190,frequency)).toMatchObject({ active:false,view:newest })
  }
})

test('early viewport repair requires sustained unfiltered zoom and backs off after a short resume', () => {
  const burst = (adaptiveQuiet: true | 'filtered' = true, length = 9) => {
    const nav = new NavigationZoom(camera(1), { adaptiveQuiet })
    for (let i = 0; i < length; i++) nav.update(camera(1.01 + i / 100), 80 - (length - i - 1) * 10)
    nav.frame(88)
    return nav
  }
  const nav = burst()
  expect(nav.frame(104, undefined, 120).active).toBe(true)
  expect(nav.frame(105, undefined, 120).active).toBe(false)
  for (let i = 0; i < 9; i++) nav.update(camera(1.11 + i / 100), 110 + 10 * i)
  nav.frame(198)
  expect(nav.frame(240, undefined, 120).active).toBe(true)
  expect(nav.frame(350, undefined, 120).active).toBe(false)
  const next = burst()
  next.frame(105, undefined, 120)
  for (let i = 0; i < 9; i++) next.update(camera(1.11 + i / 100), 180 + 10 * i)
  next.frame(268, undefined, 120)
  expect(next.frame(285, undefined, 120).active).toBe(false)
  for (const hz of [undefined, 60, NaN, Infinity]) expect(burst().frame(105, undefined, hz).active).toBe(true)
  expect(burst('filtered').frame(105, undefined, 120).active).toBe(true)
  expect(burst(true, 8).frame(105, undefined, 120).active).toBe(true)
})

test('a slower verified wheel burst does not start exact work after one display-sized gap',()=>{
  const nav=new NavigationZoom(camera(1),{adaptiveQuiet:true})
  for(let i=0;i<10;i++) nav.update(camera(1.01+i*.01),25*i)
  nav.frame(234,undefined,120)
  expect(nav.frame(251,undefined,120).active).toBe(true)
  expect(nav.frame(275,undefined,120).active).toBe(false)
})

test('adaptive zoom-out keeps 2x octave sampling instead of over-sampling at 20% shrink', () => {
  const nav = new NavigationZoom(camera(4), { adaptiveQuiet: true })
  expect(nav.update(camera(3.6), 0).view).toEqual(camera(3.6))
  nav.update(camera(2.8), 40) // 2.8 / 3.6 = 0.778 (inside 2x preview ratio)
  expect(nav.frame(NAVIGATION_ZOOM_DENSE_QUIET_MS).view).toEqual(camera(3.6))
  // Once zoom-out exceeds the 2x preview ratio, sample immediately past the dense guard.
  nav.update(camera(1.5), 50)
  expect(nav.frame(50).view).toEqual(camera(1.5))
})


test.each([120, 144])('dense %i Hz reversal crossing the sampled camera publishes immediately without extra samples', hz => {
  const step = 1000 / hz
  const owner = new NavigationZoom(camera(1))

  // First input publishes immediately at t=0 (zoom=2, inward).
  const first = owner.update(camera(2), 0)
  expect(first).toMatchObject({ active: true, view: camera(2) })

  // Forward updates inside the 160 ms preview cadence must not add samples.
  for (let index = 1; index * step < NAVIGATION_ZOOM_SAMPLE_MS - 1e-9; index++) {
    const at = index * step
    expect(owner.update(camera(2 + index * 0.01), at)).toBe(first)
    if (index % 2 === 0) expect(owner.frame(at)).toBe(first)
  }
  const forward = owner.update(camera(4), NAVIGATION_ZOOM_SAMPLE_MS)
  expect(forward).toMatchObject({ active: true, view: camera(4) })
  expect(forward.sequence).toBe(first.sequence + 1)

  // Reverse one display frame later, well inside the 48 ms dense guard.
  // The target crossed below the last sampled zoom, so this is a genuine
  // reversal and must not wait for the guard or the 160 ms cadence.
  const reversalAt = NAVIGATION_ZOOM_SAMPLE_MS + step
  const reversed = owner.update(camera(3.5), reversalAt)
  expect(reversed).toMatchObject({ active: true, view: camera(3.5) })
  expect(reversed.sequence).toBe(forward.sequence + 1)
  expect(owner.sample).toBe(reversed)

  // Continued outward input remains paced: no extra forward/reversal samples
  // inside the dense guard, and display-frequency pacing does not add one.
  for (let index = 1; index <= 4; index++) {
    const at = reversalAt + index * step
    expect(owner.update(camera(3.5 - index * 0.02), at)).toBe(reversed)
    if (index % 2 === 0) expect(owner.frame(at, hz)).toBe(reversed)
  }
  expect(owner.sample).toBe(reversed)
  const lastInput = reversalAt + 4 * step
  const cadenceSample = owner.frame(lastInput + 160)
  expect(cadenceSample).toMatchObject({ active: true, view: camera(3.42) })
  expect(cadenceSample.sequence).toBe(reversed.sequence + 1)
  const settled = owner.frame(lastInput + 160 + step)
  expect(settled).toMatchObject({ active: false, view: camera(3.42) })
})

test('repeated crossing reversals publish once each and same-direction input adds no sample', () => {
  const owner = new NavigationZoom(camera(1))
  const start = owner.update(camera(10), 0)
  expect(start.view).toEqual(camera(10))

  const out = owner.update(camera(9), 10)
  expect(out).toMatchObject({ active: true, view: camera(9) })
  expect(out.sequence).toBe(start.sequence + 1)

  const backIn = owner.update(camera(9.5), 20)
  expect(backIn).toMatchObject({ active: true, view: camera(9.5) })
  expect(backIn.sequence).toBe(out.sequence + 1)

  // Same-direction input inside the dense guard stays on the sample.
  expect(owner.update(camera(9.6), 30)).toBe(backIn)
  expect(owner.frame(30, 120)).toBe(backIn)

  const outAgain = owner.update(camera(9.4), 40)
  expect(outAgain).toMatchObject({ active: true, view: camera(9.4) })
  expect(outAgain.sequence).toBe(backIn.sequence + 1)
})

test('pan after zoom-out keeps the sampled zoom direction so an inward reversal stays immediate', () => {
  const owner = new NavigationZoom(camera(8), { includeTranslation: true })
  const outward = owner.update(camera(1), 0)
  expect(outward).toMatchObject({ active: true, view: camera(1) })

  const panned = camera(1, 10, 0)
  owner.update(panned, 20)
  expect(owner.isPanningAfterZoomOut(panned)).toBe(true)
  const panSample = owner.frame(160)
  expect(panSample).toMatchObject({ active: true, view: panned })
  expect(panSample.sequence).toBe(outward.sequence + 1)

  // A pan sample must not erase the outward zoom direction: reversing inward
  // within 48 ms of that sample publishes immediately.
  const inward = camera(2, 10, 0)
  const reversed = owner.update(inward, 168)
  expect(reversed).toMatchObject({ active: true, view: inward })
  expect(reversed.sequence).toBe(panSample.sequence + 1)
})

test('reversal sampling does not defeat display-frequency pacing at 120 and 144 Hz', () => {
  for (const hz of [120, 144]) {
    const step = 1000 / hz
    const owner = new NavigationZoom(camera(0.5))
    const first = owner.update(camera(1), 0)
    // Forward display-paced sample after the display interval (>=33.34 ms at 120 Hz).
    const forwardAt = 4000 / hz
    expect(owner.update(camera(1.2), forwardAt - step)).toBe(first)
    expect(owner.frame(forwardAt - step, hz)).toBe(first)
    const forward = owner.frame(forwardAt, hz)
    expect(forward).toMatchObject({ active: true, view: camera(1.2) })
    expect(forward.sequence).toBe(first.sequence + 1)

    // One display frame later the target reverses across that sampled zoom.
    // The reversal publishes immediately despite the display pacing interval.
    const reversalAt = forwardAt + step
    const reversed = owner.update(camera(1.1), reversalAt)
    expect(reversed).toMatchObject({ active: true, view: camera(1.1) })
    expect(reversed.sequence).toBe(forward.sequence + 1)
    expect(owner.frame(reversalAt, hz)).toBe(reversed)
  }
})

test('a full high-rate wheel window can settle without replay, but not slow, filtered or reversed samples',()=>{
 const nav = new NavigationZoom(camera(1), {adaptiveQuiet:true})
 const filtered = new NavigationZoom(camera(1), {adaptiveQuiet:'filtered'})
 for(let i=0;i<9;i++){
   expect(nav.denseWheelReady()).toBe(false)
   nav.update(camera(1.01+i/100),10*i)
   filtered.update(camera(1.01+i/100),10*i)
 }
 expect(filtered.denseWheelReady()).toBe(false)
 expect(nav.denseWheelReady()).toBe(true)
 nav.update(camera(1.12),100)
 expect(nav.denseWheelReady()).toBe(false)
 for(let i=1;i<=8;i++) nav.update(camera(1.12+i/100),100+10*i)
 expect(nav.denseWheelReady()).toBe(true)
 nav.update(camera(1.15),190)
 expect(nav.denseWheelReady()).toBe(false)
})

test('Windows AC discrete preference can sample a dense 240 Hz wheel without changing exact repair', () => {
  for (const [onAc, hz, filtered, discrete, early] of [
    [true, 240, false, true, true], [false, 240, false, true, false], [true, 144, false, true, false],
    [true, 240, true, true, false], [true, 1001, false, true, false],
    [true, 240, false, false, false], [true, 240, false, undefined, false],
  ] as const) {
    const nav = new NavigationZoom(camera(1), { adaptiveQuiet: filtered ? 'filtered' : true })
    const initial = nav.update(camera(1.01), 0)
    for (let i = 1; i <= 8; i++) {
      nav.update(camera(1.01 + i / 100), i * 2)
      expect(nav.frame(i * 2, hz, undefined, onAc, discrete)).toBe(initial)
    }
    const sampled = nav.frame(1000 / 60, hz, undefined, onAc, discrete)
    expect(sampled === initial).toBe(!early)
    expect(sampled.active).toBe(true)
    if (early) expect(sampled.view).toEqual(camera(1.09))
    expect(nav.frame(400, hz, undefined, onAc, discrete)).toMatchObject({ active: false, view: camera(1.09) })
  }
})
