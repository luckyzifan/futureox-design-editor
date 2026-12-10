import { describe, expect, it, vi } from 'vitest'
import { subscribeDesktopMemoryPressure } from './memory-pressure'

describe('subscribeDesktopMemoryPressure', () => {
  it('is a no-op without a desktop host', () => {
    const unsubscribe = subscribeDesktopMemoryPressure(undefined, () => { throw new Error('must not fire') })
    expect(typeof unsubscribe).toBe('function')
    expect(() => unsubscribe()).not.toThrow()
  })

  it('acts only on the over level and keeps the host unsubscribe', () => {
    const stop = vi.fn()
    let emit: ((value: { level: 'elevated' | 'over' }) => void) | undefined
    const onOver = vi.fn()
    const unsubscribe = subscribeDesktopMemoryPressure({
      onPressure: callback => { emit = callback; return stop },
    }, onOver)
    emit!({ level: 'elevated' })
    expect(onOver).not.toHaveBeenCalled()
    emit!({ level: 'over' })
    expect(onOver).toHaveBeenCalledTimes(1)
    unsubscribe()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('treats a malformed bridge as absent', () => {
    const onOver = vi.fn()
    const unsubscribe = subscribeDesktopMemoryPressure(
      { onPressure: undefined } as unknown as Parameters<typeof subscribeDesktopMemoryPressure>[0],
      onOver,
    )
    expect(onOver).not.toHaveBeenCalled()
    unsubscribe()
  })
})
