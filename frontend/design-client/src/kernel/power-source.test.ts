import { afterEach, expect, test, vi } from 'vitest'
import { UNKNOWN_POWER } from './power-policy'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('pulls the host snapshot once and forwards only validated transitions', async () => {
  vi.resetModules()
  vi.spyOn(console, 'debug').mockImplementation(() => {})
  let push: ((value: unknown) => void) | undefined
  const bridge = {
    version: 1,
    powerState: vi.fn(async () => ({ version: 1, state: 'battery', adaptive: true })),
    onPowerState: vi.fn((callback: (value: unknown) => void) => {
      push = callback
      return () => { push = undefined }
    }),
  }
  vi.stubGlobal('window', { coreDesktop: bridge })
  const { currentPowerSnapshot, subscribePowerState } = await import('./power-source')
  const seen: unknown[] = []
  const stop = subscribePowerState(next => seen.push(next))
  await vi.waitFor(() => expect(currentPowerSnapshot()).toEqual({ state: 'battery', adaptive: true }))
  expect(bridge.powerState).toHaveBeenCalledTimes(1)
  expect(seen).toEqual([{ state: 'battery', adaptive: true }])
  push?.({ version: 1, state: 'ac', adaptive: true })
  expect(currentPowerSnapshot()).toEqual({ state: 'ac', adaptive: true })
  push?.({ version: 1, state: 'battery', adaptive: true })
  push?.({ version: 1, state: 'battery', adaptive: 'yes' })
  expect(currentPowerSnapshot()).toEqual(UNKNOWN_POWER)
  push?.({ version: 2, state: 'ac', adaptive: true })
  stop()
  expect(push).toBeTypeOf('function')
})

test('a web host without the bridge keeps the unknown snapshot', async () => {
  vi.resetModules()
  vi.stubGlobal('window', {})
  const { currentPowerSnapshot, subscribePowerState } = await import('./power-source')
  const listener = vi.fn()
  const stop = subscribePowerState(listener)
  expect(currentPowerSnapshot()).toEqual(UNKNOWN_POWER)
  stop()
  expect(listener).not.toHaveBeenCalled()
})