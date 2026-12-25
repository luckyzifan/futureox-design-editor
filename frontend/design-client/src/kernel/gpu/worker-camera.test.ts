import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import { CameraSeqlockMailbox, deferWorkerPan, directWorkerCanvas, newWorkerCamera, publishWorkerPan } from './worker-offscreen-presenter'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const pan = { panGesture: true, width: 320, height: 240, dpr: 2, view: { x: 1, y: 0, zoom: 1 } }
test.each([undefined, '0', '1'])('direct presentation defaults ON with "0" kill switch and transferable canvas (%s)', flag => {
  vi.stubEnv('VITE_DESIGN_WORKER_OFFSCREEN_PRESENT', flag)
  const { presenter } = descriptorPresenter(() => {})
  const enabled = flag !== '0'
  expect(directWorkerCanvas({} as HTMLCanvasElement)).toBe(false)
  expect(directWorkerCanvas({ transferControlToOffscreen() {} } as unknown as HTMLCanvasElement)).toBe(enabled)
  expect(newWorkerCamera(true)).toBeUndefined()
  expect(!!newWorkerCamera(false)).toBe(enabled && !!globalThis.crossOriginIsolated)
  presenter.dispose()
})
test('mailbox coalesces obsolete pan and zoomSample previews, never terminal or edited pixels', () => {
  const writer = new CameraSeqlockMailbox()
  const reader = new CameraSeqlockMailbox(writer.buffer)
  publishWorkerPan(writer, pan)
  expect(deferWorkerPan(reader, pan)).toBe(false)
  const prior = { ...pan, view: { ...pan.view, x: 0 } }
  expect(deferWorkerPan(reader, prior)).toBe(true)
  expect(deferWorkerPan(reader, { ...prior, terminalQuality: {} })).toBe(false)
  expect(deferWorkerPan(reader, { ...prior, interaction: true })).toBe(false)
  expect(deferWorkerPan(reader, { ...prior, dpr: 1 })).toBe(false)
  expect(deferWorkerPan(reader, { ...prior, view: { ...pan.view, zoom: 2 } })).toBe(false)
  // Continuous zoomSample previews also coalesce across zoom changes.
  const zoomNext = { zoomSample: true, width: 320, height: 240, dpr: 2, view: { x: 4, y: -2, zoom: 1.4 } }
  const zoomPrior = { zoomSample: true, width: 320, height: 240, dpr: 2, view: { x: 2, y: -1, zoom: 1.2 } }
  publishWorkerPan(writer, zoomNext)
  expect(deferWorkerPan(reader, zoomNext)).toBe(false)
  expect(deferWorkerPan(reader, zoomPrior)).toBe(true)
  expect(deferWorkerPan(reader, { ...zoomPrior, terminalQuality: {} })).toBe(false)
  expect(() => writer.publish({ ...pan, generation: 2 ** 32 + 1 })).toThrow(RangeError)
})
