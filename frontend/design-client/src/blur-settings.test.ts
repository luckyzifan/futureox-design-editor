import { expect, test } from 'vitest'
import { setSketchBlurMode, switchSketchBlurKind } from './blur-settings'
import { blank, effect, node, validateDocument } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'

test('a Figma layer blur becomes a valid Sketch gaussian blur before a ramp is attached', () => {
  const blur = effect('blur')
  blur.radius = 8
  setSketchBlurMode(blur, 'linear', 200, 120)
  expect(blur.kind).toBe('gaussian-blur')
  expect(blur.gradientBlur?.sketch).toMatchObject({ shape: 'linear' })
  expect(blur.gradientBlur?.sketch?.stops.length).toBeGreaterThan(1)
})

test('uniform mode keeps the Sketch ramp inactive and restores a valid kind', () => {
  const blur = effect('blur')
  blur.radius = 8
  setSketchBlurMode(blur, 'radial', 200, 120)
  expect(blur.kind).toBe('gaussian-blur')
  setSketchBlurMode(blur, 'uniform', 200, 120)
  expect(blur.gradientBlur).toBeUndefined()
  expect(blur.inactiveGradientBlur).toBeDefined()
  expect(blur.kind).toBe('gaussian-blur')
})

test('the converted Sketch ramp is admitted by the Rust effect model', () => {
  const doc = blank('progressive'), n = node('rectangle')
  doc.schemaVersion = 18; doc.nodes[n.id] = n; doc.pages[0].children = [n.id]
  const blur = effect('blur'); blur.radius = 8; n.effects = [blur]
  setSketchBlurMode(blur, 'linear', n.width, n.height)
  validateDocument(doc)
  const engine = new VectorEngine()
  try { expect(() => engine.load_document(JSON.stringify(doc))).not.toThrow() }
  finally { engine.free() }
})

test('switching a Figma progressive blur to gaussian drops the non-Sketch ramp', () => {
  const doc = blank(), n = node('rectangle')
  doc.schemaVersion = 18
  doc.nodes[n.id] = n; doc.pages[0].children = [n.id]
  const blur = effect('blur')
  blur.gradientBlur = {
    start: [0, 0], end: [0, 100], startCount: 0, endCount: 1, smooth: true,
  }
  switchSketchBlurKind(blur, 'gaussian-blur')
  expect(blur.kind).toBe('gaussian-blur')
  expect(blur.gradientBlur).toBeUndefined()
  // A Sketch ramp survives the same switch.
  const sketch = effect('blur')
  sketch.gradientBlur = { start: [0, 0], end: [0, 100], startCount: 1, endCount: 1, smooth: true,
    sketch: { shape: 'linear', ellipse: 0, stops: [{ offset: 0, strength: 0 }, { offset: 1, strength: 1 }] } }
  switchSketchBlurKind(sketch, 'gaussian-blur')
  expect(sketch.gradientBlur?.sketch).toBeDefined()
})
