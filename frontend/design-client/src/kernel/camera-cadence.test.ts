// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { CameraCadence } from './camera-cadence'

const camera = { x:4, y:3, zoom:1 }
test.each([120,144,240])('paces active revisions at %d Hz and never wakes a stale owner', hz => {
  vi.useFakeTimers()
  try {
    const gate = new CameraCadence(), owner = {}, redraw = vi.fn(), ms = 1000/hz
    expect(gate.defer(owner,hz,0,redraw)).toBe(false)
    gate.sent(owner,'camera',camera,0)
    for (let i=0; i<100; i++) expect(gate.defer(owner,hz,ms/2,redraw)).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    gate.accept(owner,'camera',{...camera,x:0},ms)
    gate.accept({},'camera',camera,ms)
    expect(gate.defer(owner,hz,ms,redraw)).toBe(true)
    gate.accept(owner,'camera',camera,ms)
    expect(gate.defer(owner,hz,ms,redraw)).toBe(false)
    gate.cancel()
    vi.advanceTimersByTime(100)
    expect(redraw).not.toHaveBeenCalled()
    expect(gate.defer(owner,hz,0,redraw)).toBe(false)
    gate.sent(owner,'lost',camera,0)
    expect(gate.defer(owner,hz,ms,redraw)).toBe(true)
    vi.advanceTimersByTime(20)
    expect(redraw).toHaveBeenCalledOnce()
    expect(gate.defer(owner,hz,4*ms,redraw)).toBe(false)
    expect(gate.defer({},hz,0,redraw)).toBe(false)
  } finally { vi.useRealTimers() }
})
test('unknown and 60 Hz hosts retain direct submission', () => {
  const gate = new CameraCadence(), owner = {}
  for (const hz of [undefined,60,0,NaN,Infinity]) {
    gate.sent(owner,'old',camera,1)
    expect(gate.defer(owner,hz,1,()=>{})).toBe(false)
  }
})
