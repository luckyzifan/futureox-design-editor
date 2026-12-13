// Regression test for #2663: DesktopPet respecting disabled/unavailable host status.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DesktopPet } from './desktop-pet'
import type { DesktopBridge } from './desktop'

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('#2663 DesktopPet respects unavailable/off host status', () => {
  test('stops firing petEvent IPC and 250ms navigation timers when host returns mode=off / phase=unavailable', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => 'active'),
      setItem: vi.fn(),
    })
    const petEvent = vi.fn()
    const petConfigure = vi.fn(async () => ({
      ok: false,
      mode: 'off' as const,
      phase: 'unavailable' as const,
      revision: 1,
    }))
    const pet = new DesktopPet(() => ({ petEvent, petConfigure }) as unknown as DesktopBridge)
    pet.start()
    await Promise.resolve()
    await Promise.resolve()

    expect(pet.statusSnapshot()).toBe('unavailable')
    pet.event('edit')
    pet.event('save')
    pet.navigate()
    pet.releaseNavigation()
    vi.advanceTimersByTime(1000)

    expect(petEvent).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
