/** CPU scheduling checks using the production EncodeYield MessageChannel.
 * The GPU submission endpoint is observed; no GPU or timing claim is made. */
import { afterEach, expect, test, vi } from 'vitest'
import { GpuRenderer } from './renderer'
import { BYTE_RASTER_SLICE_PIXELS, OVERVIEW_SLICE_DRAWS, RASTER_SLICE_COMMANDS } from './raster-queue-pacer'
import type { EncodeYield } from './encode-yield'
import type { Driver } from './types'

const renderers: GpuRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach(renderer => renderer.dispose())
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function fixture(captureDisplay = true) {
  const events: string[] = []
  let current = true
  const driver = {
    scratchBytes: 0, captureDisplay, drawCalls: 0,
    submitPending: vi.fn(() => { events.push('submit') }),
    dispose: vi.fn(), destroy: vi.fn(),
  } as unknown as Driver
  const renderer = new GpuRenderer(driver)
  renderers.push(renderer)
  const internal = renderer as unknown as {
    encodeYield: EncodeYield
    scene: { view: { zoom: number } }
    passPixels: number
    displayBackpressure: boolean
    reclaimScratch(): Promise<void>
    frameCurrent?: () => boolean
    yieldEncoding(): Promise<void> | undefined
  }
  internal.frameCurrent = () => { events.push(current ? 'current' : 'obsolete'); return current }
  return { renderer, driver, internal, events, cancel: () => { current = false } }
}

test('live work submits only after the real task yield and the resumed freshness check', async () => {
  const f = fixture()
  // The first EncodeYield deadline is zero. Its actual MessageChannel, not a
  // substituted checkpoint promise, supplies the following task boundary.
  const pending = f.internal.yieldEncoding()
  expect(pending).toBeInstanceOf(Promise)
  expect(f.events).toEqual(['current'])
  await Promise.resolve().then(() => { f.events.push('control') })
  expect(f.driver.submitPending).not.toHaveBeenCalled()
  await pending
  expect(f.events).toEqual(['current', 'control', 'current', 'submit'])
  expect(f.driver.submitPending).toHaveBeenCalledOnce()
})

test('cancellation received before the yielded task resumes prevents an obsolete GPU submit', async () => {
  const f = fixture()
  const pending = f.internal.yieldEncoding()
  const rejected = expect(pending).rejects.toThrow('PREVIEW_CANCELLED')
  await Promise.resolve().then(() => { f.events.push('cancel'); f.cancel() })
  await rejected
  expect(f.events).toEqual(['current', 'cancel', 'obsolete'])
  expect(f.driver.submitPending).not.toHaveBeenCalled()
  // This method does not free resources or invent a completion boundary.
  expect(f.driver.destroy).not.toHaveBeenCalled()
})

test('an already obsolete frame throws before a task or submission is scheduled', () => {
  const f = fixture(); f.cancel()
  expect(() => f.internal.yieldEncoding()).toThrow('PREVIEW_CANCELLED')
  expect(f.events).toEqual(['obsolete'])
  expect(f.driver.submitPending).not.toHaveBeenCalled()
})

test('the unexpired encoding window keeps the synchronous no-yield path', () => {
  const f = fixture()
  vi.spyOn(performance, 'now').mockReturnValue(100)
  f.internal.encodeYield.begin()
  expect(f.internal.yieldEncoding()).toBeUndefined()
  expect(f.events).toEqual(['current'])
  expect(f.driver.submitPending).not.toHaveBeenCalled()
})

test('a full display command slice yields even when the CPU time window has not expired', async () => {
  const f = fixture()
  vi.spyOn(performance, 'now').mockReturnValue(100)
  f.internal.encodeYield.begin()
  f.driver.rasterPacing = true
  f.driver.drawCalls = RASTER_SLICE_COMMANDS - 1
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.driver.drawCalls = RASTER_SLICE_COMMANDS
  const pending = f.internal.yieldEncoding()
  expect(pending).toBeInstanceOf(Promise)
  await pending
  expect(f.driver.submitPending).toHaveBeenCalledOnce()
  expect(f.internal.yieldEncoding()).toBeUndefined()
})

test('only paced overview work yields at the smaller draw limit and cancellation wins before submit', async () => {
  const f = fixture()
  vi.spyOn(performance, 'now').mockReturnValue(100)
  f.internal.encodeYield.begin()
  f.driver.drawCalls = OVERVIEW_SLICE_DRAWS
  f.driver.rasterPacing = true
  expect(f.internal.yieldEncoding()).toBeUndefined()
  Object.assign(f.internal, { outputFrame: { coverage: true, readback: false, present: true } })
  f.driver.rasterPacing = false
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.driver.rasterPacing = true
  f.driver.drawCalls--
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.driver.drawCalls++
  const pause = f.internal.yieldEncoding()
  expect(pause).toBeInstanceOf(Promise)
  f.cancel()
  await expect(pause).rejects.toThrow('PREVIEW_CANCELLED')
  expect(f.driver.submitPending).not.toHaveBeenCalled()
})

test('a full uniform slice uses the task yield even before the draw limit', async () => {
  const f = fixture()
  vi.spyOn(performance, 'now').mockReturnValue(100)
  f.internal.encodeYield.begin()
  f.driver.rasterPacing = true
  Object.defineProperty(f.driver, 'rasterUniformSliceReady', { value: true })
  await f.internal.yieldEncoding()
  expect(f.events).toEqual(['current', 'current', 'submit'])
})

test('disabled submit still yields and checks cancellation without sending work', async () => {
  vi.stubEnv('VITE_DESIGN_ENCODE_SUBMIT', '0')
  const f = fixture()
  await f.internal.yieldEncoding()
  expect(f.events).toEqual(['current', 'current'])
  expect(f.driver.submitPending).not.toHaveBeenCalled()
})

test('non-display work without a cancellation contract does not acquire a task yield', () => {
  const f = fixture(false)
  f.internal.frameCurrent = undefined
  expect(f.internal.yieldEncoding()).toBeUndefined()
  expect(f.driver.submitPending).not.toHaveBeenCalled()
})

test('submission errors propagate from the resumed task after freshness was checked', async () => {
  const f = fixture(), failure = Error('submission failed')
  vi.mocked(f.driver.submitPending!).mockImplementation(() => {
    f.events.push('submit-error'); throw failure
  })
  const pending = f.internal.yieldEncoding()
  expect(f.events).toEqual(['current'])
  await expect(pending).rejects.toBe(failure)
  expect(f.events).toEqual(['current', 'current', 'submit-error'])
})

test.each([false, true])('canvas queue pacing observes late cancellation=%s before more encoding', async cancelled => {
  vi.stubEnv('VITE_DESIGN_RASTER_BACKPRESSURE', '1')
  const f = fixture()
  ;(f.internal as unknown as { displayBackpressure: boolean }).displayBackpressure = true
  let finish!: () => void
  f.driver.yieldRasterQueue = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const pending = f.internal.yieldEncoding()
  const outcome = cancelled ? expect(pending).rejects.toThrow('PREVIEW_CANCELLED') : expect(pending).resolves.toBeUndefined()
  await vi.waitFor(() => expect(f.driver.yieldRasterQueue).toHaveBeenCalledOnce())
  expect(f.driver.submitPending).not.toHaveBeenCalled()
  expect(f.driver.destroy).not.toHaveBeenCalled()
  if (cancelled) f.cancel()
  finish(); await outcome
  expect(f.events.at(-1)).toBe(cancelled ? 'obsolete' : 'current')
  expect(f.driver.destroy).not.toHaveBeenCalled()
})

test.each(['disabled', 'non-display', 'submit-disabled'])('queue pacing retains the %s boundary', async boundary => {
  vi.stubEnv('VITE_DESIGN_RASTER_BACKPRESSURE', boundary === 'disabled' ? '0' : '1')
  if (boundary === 'submit-disabled') vi.stubEnv('VITE_DESIGN_ENCODE_SUBMIT', '0')
  const f = fixture(boundary !== 'non-display')
  f.driver.yieldRasterQueue = vi.fn(async () => {})
  await f.internal.yieldEncoding()
  expect(f.driver.yieldRasterQueue).not.toHaveBeenCalled()
  expect(f.driver.submitPending).toHaveBeenCalledTimes(boundary === 'submit-disabled' ? 0 : 1)
})

test('a few large byte passes force a display yield before the command limit', async () => {
  const f = fixture()
  vi.spyOn(performance, 'now').mockReturnValue(100)
  f.internal.encodeYield.begin()
  const submit = vi.fn(async () => {})
  Object.assign(f.driver, { rasterPacing: true, managed: false, drawCalls: 2, yieldRasterQueue: submit })
  f.internal.displayBackpressure = true
  f.internal.scene = { view: { zoom: 8 } }
  f.internal.passPixels = BYTE_RASTER_SLICE_PIXELS - 1
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.internal.passPixels++
  f.internal.scene.view.zoom = 7.99
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.internal.scene.view.zoom = 8
  const wait = f.internal.yieldEncoding()
  expect(wait).toBeInstanceOf(Promise)
  expect(submit).not.toHaveBeenCalled()
  await wait
  expect(submit).toHaveBeenCalledExactlyOnceWith(true, expect.any(Function))
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.internal.passPixels *= 2
  const next = f.internal.reclaimScratch()
  f.cancel()
  await expect(next).rejects.toThrow('PREVIEW_CANCELLED')
  expect(submit).toHaveBeenCalledTimes(1)
})

test('pixel checkpoints exclude unpaced, managed, noncapture and non-display frames', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  for (const [capture, display, paced, managed] of [
    [false, true, true, false], [true, false, true, false], [true, true, false, false], [true, true, true, true],
  ]) {
    const f = fixture(capture)
    f.internal.encodeYield.begin()
    Object.assign(f.driver, { rasterPacing: paced, managed })
    f.internal.scene = { view: { zoom: 8 } }
    f.internal.displayBackpressure = display
    f.internal.passPixels = BYTE_RASTER_SLICE_PIXELS * 2
    expect(f.internal.yieldEncoding()).toBeUndefined()
    expect(f.driver.submitPending).not.toHaveBeenCalled()
  }
})


test('high-rate interactive slices follow queue pressure without changing idle and exact timing', async () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const f = fixture(), suggest = vi.fn(() => 512)
  f.internal.encodeYield.begin()
  Object.assign(f.driver, { rasterPacing: true, drawCalls: 512, rasterCommandLimit: suggest })
  f.internal.scene = { view: { zoom: 1 } }
  f.renderer.setDisplayFrequencyHz(120)
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.internal.displayBackpressure = true
  f.renderer.setDisplayFrequencyHz(60)
  expect(f.internal.yieldEncoding()).toBeUndefined()
  expect(suggest).not.toHaveBeenCalled()
  f.renderer.setDisplayFrequencyHz(120)
  f.driver.drawCalls = 511
  expect(f.internal.yieldEncoding()).toBeUndefined()
  f.driver.drawCalls = 512
  const pending = f.internal.yieldEncoding()
  expect(pending).toBeInstanceOf(Promise)
  expect(suggest).toHaveBeenLastCalledWith(1000 / 120)
  f.cancel()
  await expect(pending).rejects.toThrow('PREVIEW_CANCELLED')
  expect(f.driver.submitPending).not.toHaveBeenCalled()
})
