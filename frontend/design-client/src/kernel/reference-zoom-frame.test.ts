import { expect, test } from 'vitest'
import { acceptFinishedReferenceFrame, coveringReferenceIndex, nextReferenceSlot, referenceFrameCoveragePx, referenceOverlayCamera, retainMovedReferenceFrame } from './reference-zoom-frame'

const view = { width: 800, height: 600 }

test('a finished zoom-out still covers the viewport and is kept', () => {
  const finished = { x: 0, y: 0, zoom: 0.5 }
  const requested = { x: 0, y: 0, zoom: 0.5 }
  expect(referenceFrameCoveragePx(requested, finished, view.width, view.height, view.width, view.height)).toBe(800 * 600)
  expect(retainMovedReferenceFrame({
    finished, requested, displayed: { view: { x: 0, y: 0, zoom: 1 }, width: 800, height: 600 },
    frameWidth: 800, frameHeight: 600, viewportWidth: 800, viewportHeight: 600,
  })).toBe(true)
})

test('an intermediate zoom-out replaces a tighter crop and a later zoom-in does not', () => {
  const requested = { x: 0, y: 0, zoom: 0.25 }
  const tight = { view: { x: 0, y: 0, zoom: 1 }, width: 800, height: 600 }
  const wider = { x: 0, y: 0, zoom: 0.5 }
  expect(retainMovedReferenceFrame({
    finished: wider, requested, displayed: tight,
    frameWidth: 800, frameHeight: 600, viewportWidth: 800, viewportHeight: 600,
  })).toBe(true)
  expect(referenceFrameCoveragePx(requested, wider, 800, 600, 800, 600))
    .toBeGreaterThan(referenceFrameCoveragePx(requested, tight.view, 800, 600, 800, 600))
  expect(retainMovedReferenceFrame({
    finished: { x: 0, y: 0, zoom: 2 }, requested, displayed: { view: wider, width: 800, height: 600 },
    frameWidth: 800, frameHeight: 600, viewportWidth: 800, viewportHeight: 600,
  })).toBe(false)
})

test('a zoom-out after rotation does not publish a tighter crop over the wide frame', () => {
  const wide = { view: { x: 0, y: 0, zoom: 1.25 }, width: 900, height: 700 }
  const tight = { x: 12, y: -8, zoom: 8 }
  const live = { x: 4, y: -2, zoom: 0.2 }
  expect(acceptFinishedReferenceFrame({
    live, finished: tight, displayed: wide,
    frameWidth: 900, frameHeight: 700, viewportWidth: 900, viewportHeight: 700,
    renderViewCurrent: true,
  })).toBe(false)
  expect(acceptFinishedReferenceFrame({
    live, finished: { x: 0, y: 0, zoom: 0.5 }, displayed: wide,
    frameWidth: 900, frameHeight: 700, viewportWidth: 900, viewportHeight: 700,
    renderViewCurrent: false,
  })).toBe(true)
  expect(acceptFinishedReferenceFrame({
    live: { x: 0, y: 0, zoom: 8 }, finished: tight, displayed: wide,
    frameWidth: 900, frameHeight: 700, viewportWidth: 900, viewportHeight: 700,
    renderViewCurrent: true,
  })).toBe(true)
})

test('cpu overlay chrome follows the live zoom instead of the pre-rotation frame', () => {
  const live = { x: 4, y: -2, zoom: 0.2 }
  const presented = { x: 0, y: 0, zoom: 1.25 }
  expect(referenceOverlayCamera({ cpu: true, live, presented, scopeMatches: true, editPreview: false })).toEqual(live)
  expect(referenceOverlayCamera({ cpu: false, live, presented, scopeMatches: true, editPreview: false })).toEqual(presented)
  const held = { x: 12, y: -4, zoom: 24 }
  const page = { x: 0, y: 0, zoom: 1 }
  expect(referenceOverlayCamera({
    cpu: false, live: held, presented: page, scopeMatches: true, editPreview: false,
    viewport: { width: 800, height: 600 },
  })).toEqual(held)
  expect(referenceOverlayCamera({ cpu: false, live, presented: null, scopeMatches: false, editPreview: false })).toEqual(live)
})

test('zooming from 3200% back to 100% shows the wider retained frame instead of the tight crop', () => {
  const viewport = { width: 900, height: 700 }
  const fit = { view: { x: 181.65, y: 82.18, zoom: 0.3454815946930281 }, width: viewport.width, height: viewport.height }
  const tight = { view: { x: -17260, y: -28344, zoom: 32 }, width: viewport.width, height: viewport.height }
  const liveIn = { x: -17260, y: -28344, zoom: 32 }
  const liveOut = { x: -179, y: -506, zoom: 1 }
  const panned = { x: 381, y: -218, zoom: 1 }
  expect(coveringReferenceIndex(liveIn, [fit, tight], viewport.width, viewport.height, 1)).toBe(1)
  expect(coveringReferenceIndex(liveOut, [fit, tight], viewport.width, viewport.height, 1)).toBe(0)
  expect(coveringReferenceIndex(panned, [fit, tight], viewport.width, viewport.height, 1)).toBe(0)
  expect(referenceFrameCoveragePx(liveOut, fit.view, viewport.width, viewport.height, viewport.width, viewport.height))
    .toBeGreaterThan(referenceFrameCoveragePx(liveOut, tight.view, viewport.width, viewport.height, viewport.width, viewport.height) * 20)
})

test('the first finished frame is shown when nothing is on screen', () => {
  expect(retainMovedReferenceFrame({
    finished: { x: 10, y: -4, zoom: 1 }, requested: { x: 40, y: 12, zoom: 0.2 }, displayed: null,
    frameWidth: 400, frameHeight: 300, viewportWidth: 400, viewportHeight: 300,
  })).toBe(true)
})


test('a third retained reference slot keeps the fit view across rapid zoom-in and zoom-out', () => {
  const fit = { width: 900, height: 700, view: { x: 120, y: 80, zoom: 0.707 } }
  const hundred = { width: 900, height: 700, view: { x: 20, y: 10, zoom: 1 } }
  const tight = { width: 900, height: 700, view: { x: -200, y: -100, zoom: 4 } }
  const frames: (typeof fit | null)[] = [null, null, null]
  let displayed = -1
  for (const frame of [fit, hundred, tight, { ...tight, view: { x: -300, y: -200, zoom: 8 } }]) {
    const slot = nextReferenceSlot(frames, displayed)
    expect(slot).toBeGreaterThanOrEqual(0)
    expect(slot).not.toBe(displayed)
    frames[slot] = frame
    displayed = slot
  }
  expect(frames.filter(frame => frame?.view.zoom === fit.view.zoom)).toHaveLength(1)
  const liveOut = { x: 60, y: 30, zoom: 0.67 }
  expect(coveringReferenceIndex(liveOut, frames, 900, 700, displayed)).toBe(frames.indexOf(fit))
})
