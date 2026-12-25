import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import { CameraSeqlockMailbox, deferWorkerPan, directWorkerCanvas, newWorkerCamera, publishWorkerPan } from './worker-offscreen-presenter'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const pan = { panGesture: true, width: 320, height: 240, dpr: 2, view: { x: 1, y: 0, zoom: 1 } }
test.each([undefined, '0', '1'])('direct presentation defaults on with transferable canvas and honors "0" kill switch (%s)', flag => {
  vi.stubEnv('VITE_DESIGN_WORKER_OFFSCREEN_PRESENT', flag)
  const { presenter } = descriptorPresenter(() => {})
  expect(directWorkerCanvas({} as HTMLCanvasElement)).toBe(false)
  expect(directWorkerCanvas({ transferControlToOffscreen() {} } as unknown as HTMLCanvasElement)).toBe(flag !== '0')
  expect(newWorkerCamera(true)).toBeUndefined()
  expect(!!newWorkerCamera(false)).toBe(flag !== '0' && !!globalThis.crossOriginIsolated)
  presenter.dispose()
})
test('mailbox only coalesces obsolete same-scale pan previews, never terminal or edited pixels', () => {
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
  expect(() => writer.publish({ ...pan, generation: 2 ** 32 + 1 })).toThrow(RangeError)
})
