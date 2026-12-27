import { expect, test } from 'vitest'
import { mapFigBlurEffect } from './import-fig'

const ramp = {
  type: 'BACKGROUND_BLUR', visible: true, radius: 8, startRadius: 0, blurType: 'PROGRESSIVE',
  startOffset: { x: 0, y: 0.5 }, endOffset: { x: 1, y: 0.5 },
}

test('a FIG progressive background blur becomes two editable ends on the layer box', () => {
  const notes: string[] = []
  const mapped = mapFigBlurEffect(ramp, 'background-blur', [80, 40], message => notes.push(message))
  expect(notes).toEqual([])
  expect(mapped.radius).toBe(1)
  expect(mapped.gradientBlur).toEqual({ start: [0, 20], end: [80, 20], startCount: 0, endCount: 8, smooth: true })
})

test('equal radii and radii outside the strength field stay uniform and name the limit', () => {
  const equalNotes: string[] = []
  const equal = mapFigBlurEffect(
    { type: 'BACKGROUND_BLUR', radius: 6, startRadius: 6, blurType: 'PROGRESSIVE' },
    'background-blur', [80, 40], message => equalNotes.push(message),
  )
  expect(equal.gradientBlur).toBeUndefined()
  expect(equal.radius).toBe(6)
  expect(equalNotes).toEqual(['progressive-background-blur-equal-radii-kept-uniform'])

  const wideNotes: string[] = []
  const wide = mapFigBlurEffect(
    { ...ramp, radius: 80 },
    'background-blur', [80, 40], message => wideNotes.push(message),
  )
  expect(wide.gradientBlur).toBeUndefined()
  expect(wide.radius).toBeUndefined()
  expect(wideNotes).toEqual(['progressive-background-blur-radius-outside-model'])
})

test('a style or override without a layer box cannot place the two ends', () => {
  const notes: string[] = []
  const mapped = mapFigBlurEffect(ramp, 'background-blur', undefined, message => notes.push(message))
  expect(mapped.gradientBlur).toBeUndefined()
  expect(mapped.radius).toBeUndefined()
  expect(notes).toEqual(['progressive-background-blur-needs-layer-bounds'])
})

test('a FIG foreground progressive blur keeps both editable ends', () => {
  const notes: string[] = []
  const mapped = mapFigBlurEffect(
    { type: 'LAYER_BLUR', radius: 6, startRadius: 0, blurType: 'PROGRESSIVE', startOffset: { x: 0, y: 0 }, endOffset: { x: 1, y: 0 } },
    'blur', [80, 40], message => notes.push(message),
  )
  expect(mapped.radius).toBe(1)
  expect(mapped.gradientBlur).toEqual({ start: [0, 0], end: [80, 0], startCount: 0, endCount: 6, smooth: true })
  expect(notes).toEqual([])
})

test('an ordinary background blur is left unchanged', () => {
  const notes: string[] = []
  const mapped = mapFigBlurEffect({ type: 'BACKGROUND_BLUR', radius: 4 }, 'background-blur', [80, 40], message => notes.push(message))
  expect(mapped).toEqual({})
  expect(notes).toEqual([])
})

test('Sketch sigma is restored only for our tagged uniform FIG layer blur', () => {
  const layer = { type: 'FOREGROUND_BLUR', radius: 18, futureoxEffectKind: 'gaussian-blur-2x' }
  expect(mapFigBlurEffect(layer, 'blur', [32, 32])).toMatchObject({ gaussianBlur: true, radius: 9 })
  const legacy = mapFigBlurEffect({ ...layer, futureoxEffectKind: 'gaussian-blur' }, 'blur', [32, 32])
  expect(legacy.gaussianBlur).toBe(true)
  expect(legacy.radius).toBeUndefined()
  expect(mapFigBlurEffect({ ...layer, futureoxEffectKind: undefined }, 'blur', [32, 32])).toEqual({})
  expect(mapFigBlurEffect(layer, 'background-blur', [32, 32])).toEqual({})
  expect(mapFigBlurEffect({ ...ramp, ...layer }, 'blur', [32, 32]).gaussianBlur).toBeUndefined()
})

test('a variance-matched FIG blur restores only the unchanged finite Sketch sigma', () => {
  const layer = { type: 'FOREGROUND_BLUR', radius: Math.fround(8 * Math.sqrt(6)), futureoxEffectKind: 'gaussian-blur-sigma:8' }
  expect(mapFigBlurEffect(layer, 'blur', [64, 64])).toEqual({ gaussianBlur: true, radius: 8 })
  expect(mapFigBlurEffect({ ...layer, radius: 20 }, 'blur', [64, 64])).toEqual({})
  expect(mapFigBlurEffect(layer, 'background-blur', [64, 64])).toEqual({})
  for (const invalid of ['NaN', 'inf', '-8', '500', '']) {
    expect(mapFigBlurEffect({ ...layer, futureoxEffectKind: 'gaussian-blur-sigma:' + invalid }, 'blur', [64, 64])).toEqual({})
  }
})

test('Sketch backdrop and knockout tags require a matching native kind and unchanged radius', () => {
  const bg = { type: 'BACKGROUND_BLUR', radius: Math.fround(9 * Math.sqrt(6)), futureoxEffectKind: 'sketch-backdrop:9' }
  const sh = { type: 'DROP_SHADOW', showShadowBehindNode: false, radius: Math.fround(7.05 * Math.sqrt(6)), futureoxEffectKind: 'sketch-text-shadow:15' }
  const map = (record: object, kind: string) => mapFigBlurEffect(record, kind, [100, 100])
  expect(map(bg, 'background-blur')).toEqual({ radius: 9 })
  expect(map(sh, 'shadow')).toEqual({ radius: 15 })
  expect(map({ ...sh, showShadowBehindNode: true }, 'shadow')).toEqual({})
  expect(map({ ...sh, spread: 1 }, 'shadow')).toEqual({})
  for (const [record, kind] of [[bg, 'background-blur'], [sh, 'shadow']] as const) {
    expect(map({ ...record, type: 'INNER_SHADOW' }, kind)).toEqual({})
    expect(map({ ...record, radius: record.radius + 0.125 }, kind)).toEqual({})
    expect(map({ ...record, futureoxEffectKind: undefined }, kind)).toEqual({})
    expect(map({ ...record, futureoxEffectKind: 'sketch-backdrop:NaN' }, kind)).toEqual({})
  }
})
