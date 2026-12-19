import { expect, test } from 'vitest'
import { blank, effect, node, paint, stroke, type Matrix } from '../model'
import { applyDocumentPatch, type DocumentPatch } from '../document-patch'
import { bitmapRotationPatch, compactTransformWire, expandBitmapRotationPatch, expandTransformOnlyPatch, interactionPatchTransforms, isBitmapTranslationPatch, isInnerShadowPosePatch, isProgressiveBlurEditPatch, parseCompactTransformWire, transformOnlyPatch } from './interaction-patch-transforms'

test('pose admission compares normalized authored paints and still rejects actual edits', () => {
  const before=blank(), path=node('vector',0,0,32,32), id=path.id
  path.fills=[paint('#3388ff')]
  path.strokes=[{...stroke(),visible:false}]
  path.effects=[effect('inner-shadow')]
  before.nodes[id]=path
  before.pages[0].children=[id]
  const raw={...path,transform:[0,1,-1,0,17,23] as Matrix,
    fills:path.fills.map(p=>({...p,image:null})),strokes:path.strokes.map(s=>({...s,paint:{...s.paint,image:null}}))}
  const patch={nodes:{[id]:raw},fields:{}} as unknown as DocumentPatch
  const after=applyDocumentPatch(before,patch)
  expect(interactionPatchTransforms(before,patch,[id])).toBeNull()
  expect(isInnerShadowPosePatch(before,after,patch)).toBe(true)
  raw.fills[0].color='#507090'
  expect(isInnerShadowPosePatch(before,applyDocumentPatch(before,patch),patch)).toBe(false)
  expect(isInnerShadowPosePatch(before,after,{...patch,fields:{name:'other'}})).toBe(false)
  expect(isInnerShadowPosePatch(before,after,{nodes:{[id]:null},fields:{}})).toBe(false)
})

test('viewport commit admission accepts only one pure bitmap translation', () => {
  const before = blank()
  const image = node('rectangle', 0, 0, 320, 240)
  image.fills = [{ ...paint('#000000'), kind: 'image' }]
  before.nodes[image.id] = image
  before.pages[0].children = [image.id]
  const translated = { ...image, transform: [1, 0, 0, 1, 12.5, -2] as Matrix }
  const patch = { fields: {}, nodes: { [image.id]: translated } }
  expect(isBitmapTranslationPatch(before, applyDocumentPatch(before, patch), patch)).toBe(true)
  for (const edited of [
    { ...translated, transform: [0, 1, -1, 0, 12.5, -2] as Matrix },
    { ...translated, fills: [{ ...translated.fills[0], fit: 'contain' }] },
    { ...translated, effects: [effect('gaussian-blur')] },
  ]) {
    const change = { fields: {}, nodes: { [image.id]: edited } } as DocumentPatch
    expect(isBitmapTranslationPatch(before, applyDocumentPatch(before, change), change)).toBe(false)
  }
})

test('a compact bitmap rotation reconstructs the original patch only for a changed affine matrix', () => {
  const before = blank(), image = node('rectangle', 0, 0, 200, 180)
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'test-bitmap' }]
  before.nodes[image.id] = image
  const transform: Matrix = [.8, .6, -.6, .8, 10, 14]
  const changed = { ...image, transform }
  const patch = { nodes: { [image.id]: changed }, fields: {} }
  const compact = bitmapRotationPatch(before, patch)
  expect(compact).toEqual({ [image.id]: transform })
  expect(expandBitmapRotationPatch(before, compact)).toEqual(patch)
  expect(bitmapRotationPatch(before, { nodes: { [image.id]: { ...changed, opacity: .5 } }, fields: {} })).toBeUndefined()
  expect(bitmapRotationPatch(before, { nodes: { [image.id]: changed }, fields: { name: 'changed' } })).toBeUndefined()
  expect(() => expandBitmapRotationPatch(before, { [image.id]: [1, 0, 0, 1, 10, 14] })).toThrow('Invalid bitmap rotation')
  expect(() => expandBitmapRotationPatch(before, { unknown: transform })).toThrow('Invalid bitmap rotation')
})

test('transformOnlyPatch handles large-bitmap translations, rotations, scales, and multi-node moves while rejecting invalid patches', () => {
  const before = blank()
  const image = node('rectangle', 0, 0, 1920, 1080)
  const bigDataUrl = 'data:image/png;base64,' + 'A'.repeat(20_000)
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: bigDataUrl }]
  const label = node('rectangle', 20, 30, 100, 40)
  before.nodes[image.id] = image
  before.nodes[label.id] = label
  before.pages[0].children = [image.id, label.id]

  // Pure translation of large inline bitmap node
  const translated: Matrix = [1, 0, 0, 1, 42.5, -18]
  const txPatch: DocumentPatch = { nodes: { [image.id]: { ...image, transform: translated } }, fields: {} }
  const compactTx = transformOnlyPatch(before, txPatch)
  expect(compactTx).toEqual({ [image.id]: translated })
  expect(JSON.stringify(compactTx).length).toBeLessThan(200)
  expect(expandTransformOnlyPatch(before, compactTx!)).toEqual(txPatch)

  // Combined translation + rotation across multiple nodes
  const rotated: Matrix = [0, 1, -1, 0, 10, 20]
  const multiPatch: DocumentPatch = {
    nodes: { [image.id]: { ...image, transform: translated }, [label.id]: { ...label, transform: rotated } },
    fields: {},
  }
  const compactMulti = transformOnlyPatch(before, multiPatch)
  expect(compactMulti).toEqual({ [image.id]: translated, [label.id]: rotated })
  expect(expandTransformOnlyPatch(before, compactMulti!)).toEqual(multiPatch)

  // Only changed transforms may use the compact representation.
  expect(transformOnlyPatch(before, { nodes: { [image.id]: { ...image } }, fields: {} })).toBeUndefined()
  expect(transformOnlyPatch(before, { nodes: { [image.id]: { ...image, transform: translated, opacity: 0.5 } }, fields: {} })).toBeUndefined()
  expect(transformOnlyPatch(before, { nodes: { [image.id]: { ...image, transform: translated } }, fields: { name: 'x' } })).toBeUndefined()
  expect(transformOnlyPatch(before, { nodes: { [image.id]: null }, fields: {} })).toBeUndefined()
  expect(() => expandTransformOnlyPatch(before, { unknown: translated })).toThrow('Invalid transform-only patch')
  expect(() => expandTransformOnlyPatch(before, { [image.id]: [1, 0, 0, 1, 0, 0] })).toThrow('Invalid transform-only patch')
})

test('compact commits respect the wire and selection bounds independently of live poses', () => {
  const before = blank(), patch: DocumentPatch = { fields: {}, nodes: {} }
  for (let i = 0; i < 129; i++) {
    const leaf = node('rectangle', 0, 0, 10, 10)
    before.nodes[leaf.id] = leaf
    patch.nodes[leaf.id] = { ...leaf, transform: [1, 0, 0, 1, 4, 0] }
    if (i === 127) {
      const wire = compactTransformWire(before, patch)!
      expect(wire.startsWith('{"transforms":')).toBe(true)
      expect(wire.length * 3).toBeLessThanOrEqual(64 * 1024)
      expect(parseCompactTransformWire(wire)).toEqual(
        Object.fromEntries(Object.keys(patch.nodes).map(id => [id, patch.nodes[id]!.transform])))
      expect(expandTransformOnlyPatch(before, parseCompactTransformWire(wire))).toEqual(patch)
      expect(interactionPatchTransforms(before, patch, Object.keys(patch.nodes))).toBeNull()
    }
  }
  expect(compactTransformWire(before, patch)).toBeUndefined()
  const transforms = Object.fromEntries(Object.keys(patch.nodes).map(id => [id, patch.nodes[id]!.transform]))
  expect(() => expandTransformOnlyPatch(before, transforms)).toThrow('Invalid transform-only patch')
  const large = node('rectangle', 0, 0, 10, 10)
  large.id = 'n'.repeat(22_000)
  large.fills = [{ ...paint('#ffffff', 'image'), image: 'a'.repeat(5000) }]
  before.nodes[large.id] = large
  expect(compactTransformWire(before, { fields: {}, nodes: {
    [large.id]: { ...large, transform: [1, 0, 0, 1, 4, 0] },
  } })).toBeUndefined()
})

test('compact transform envelopes reject malformed wrappers and bare maps', () => {
  for (const raw of [
    '{broken', '{}', '[]', 'null', 'true', '"transforms"', '{"transforms":null}', '{"transforms":[]}',
    '{"transforms":{},"fields":{}}', '{"transforms":{"a":[1,0,0,1,0,0]},"extra":1}',
    '{"a":[1,0,0,1,0,0]}', '{"nodes":{},"fields":{}}',
  ]) expect(() => parseCompactTransformWire(raw)).toThrow()
  expect(parseCompactTransformWire('{"transforms":{"a":[1,0,0,1,4,0]}}')).toEqual({ a: [1, 0, 0, 1, 4, 0] })
})

test('progressive blur repair admits a single changed radius field and excludes unrelated edits', () => {
  const before = blank(), layer = node('ellipse', 0, 0, 40, 25)
  layer.effects = [{ ...effect('background-blur'), gradientBlur: {
    start: [0, 0], end: [16, 8], startCount: 1, endCount: 2, smooth: false,
  } }]
  before.nodes[layer.id] = layer
  const edited = structuredClone(layer)
  edited.effects[0].gradientBlur!.end = [17, 9]
  const qualifies = (next: typeof layer) => {
    const patch = { nodes: { [layer.id]: next }, fields: {} }
    return isProgressiveBlurEditPatch(before, applyDocumentPatch(before, patch), patch)
  }
  expect(qualifies(layer)).toBe(false)
  expect(qualifies(edited)).toBe(true)
  expect(qualifies({ ...edited, opacity: .5 })).toBe(false)
  expect(qualifies({ ...edited, effects: [{ ...edited.effects[0], visible: false }] })).toBe(false)
})
