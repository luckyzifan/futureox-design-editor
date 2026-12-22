import { afterEach, expect, test, vi } from 'vitest'
import { node, paint } from './model'

afterEach(() => vi.unstubAllGlobals())

test.each(['absent', 'write-failure', 'writable'] as const)(
  'first Sketch default-style capture stays active with %s storage',
  async mode => {
    vi.resetModules()
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', mode === 'absent' ? undefined : {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (mode === 'write-failure') throw new Error('quota exceeded')
        values.set(key, value)
      },
    })
    const { applySketchDefaultStyle, sketchDefaultStyle, SKETCH_DEFAULT_STYLE_KEY } = await import('./sketch-default-style')
    const source = node('rectangle')
    source.fills = [paint('#3366ff')]
    source.radii = [6, 6, 6, 6]

    expect(sketchDefaultStyle.capture(source)).toBe(true)
    const next = node('rectangle')
    expect(applySketchDefaultStyle(next)).toBe(true)
    expect(next.fills[0]?.color).toBe('#3366ff')
    expect(next.radii).toEqual([6, 6, 6, 6])
    const ellipse = node('ellipse')
    expect(applySketchDefaultStyle(ellipse)).toBe(true)
    expect(ellipse.fills[0]?.color).toBe('#3366ff')
    expect(ellipse.radii).toEqual([0, 0, 0, 0])
    expect(values.has(SKETCH_DEFAULT_STYLE_KEY)).toBe(mode === 'writable')
  },
)
