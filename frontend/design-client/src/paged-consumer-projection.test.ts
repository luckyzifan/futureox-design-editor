import { expect, test, vi } from 'vitest'
import { blank, effect, node, paint, stroke, type DesignDocument, type DesignNode, type Matrix } from './model'
import {
  freezeOwnedDocument, pagedDocument, projectedNode, projectionShape, publishImmutableRows,
} from './immutable-document'
import {
  documentPatch, produceNodeTransformsDraft, rememberDocumentTransition, type DocumentPatch,
} from './document-patch'
import { allParents, scene } from './geometry'
import { augmentedDocumentJson, compileEditOps, PAGES_ROOT_ID } from './kernel/op-sync'
import {
  expandBitmapRotationPatch, expandTransformOnlyPatch, interactionPatchTransforms,
  isBitmapTranslationPatch, isInnerShadowPosePatch, isProgressiveBlurEditPatch,
} from './kernel/interaction-patch-transforms'
import { retainedBoardOffset, retainedBoardPlan } from './retained-board-preview'
import { fixedSketchMaskWindow, interactionRootBounds } from './kernel/interaction-scene-bounds'
import { isolatedOpaqueBoard, isolatedSrgbBoard, PageTranslation } from './kernel/page-translation'
import { InteractionRenderer } from './kernel/interaction-renderer'
import type { InteractionProps } from './kernel/interaction-layers'

const BASE_EDIT: Record<string, Matrix> = { 'filler-0': [1, 0, 0, 1, 3, 4] }

function row(kind: Parameters<typeof node>[0], id: string, x = 0, y = 0, width = 10, height = 10): DesignNode {
  const value = node(kind, x, y, width, height)
  value.id = id
  return value
}

function addRow(doc: DesignDocument, value: DesignNode) {
  Object.defineProperty(doc.nodes, value.id, {
    value, enumerable: true, writable: true, configurable: true,
  })
}

function addFillers(doc: DesignDocument, count = 520) {
  const frame = row('frame', 'filler-frame')
  frame.visible = false
  addRow(doc, frame)
  for (let i = 0; i < count; i++) {
    const filler = row('rectangle', `filler-${i}`)
    filler.visible = false
    frame.children.push(filler.id)
    addRow(doc, filler)
  }
  doc.pages[0].children.push(frame.id)
}

function makeDocument(configure: (doc: DesignDocument) => void, nullNodes = false) {
  const doc = blank('paged-consumer')
  doc.id = 'paged-consumer-doc'
  const page = doc.pages[0]
  page.id = 'page-1'
  page.name = 'Page 1'
  page.background = '#ffffff'
  page.children = []
  doc.nodes = nullNodes ? Object.create(null) : {}
  configure(doc)
  addFillers(doc)
  return doc
}

function editNode(doc: DesignDocument, id: string, edit: (value: DesignNode) => void) {
  const copy = structuredClone(doc.nodes[id])
  edit(copy)
  Object.defineProperty(doc.nodes, id, {
    value: copy, enumerable: true, writable: true, configurable: true,
  })
}

function plainEdited(raw: DesignDocument, edits: Record<string, Matrix>) {
  const plain = produceNodeTransformsDraft(structuredClone(raw), edits)
  if (!plain) throw Error('plain transform edit was rejected')
  return plain
}

function pagedSingle(raw: DesignDocument) {
  const source = structuredClone(raw)
  expect(freezeOwnedDocument(source)).toBe(true)
  const paged = produceNodeTransformsDraft(source, BASE_EDIT)
  if (!paged || paged === source) throw Error('paged transform edit was rejected')
  expect(pagedDocument(paged)).toBe(true)
  expect(projectionShape(paged, source)?.materialized).toBe(false)
  const plain = plainEdited(raw, BASE_EDIT)
  return { source, paged, plain }
}

function pagedPair(raw: DesignDocument, nextEdit: Record<string, Matrix>) {
  const source = structuredClone(raw)
  expect(freezeOwnedDocument(source)).toBe(true)
  const before = produceNodeTransformsDraft(source, BASE_EDIT)
  if (!before) throw Error('missing paged base')
  const after = produceNodeTransformsDraft(before, nextEdit)
  if (!after || after === before) throw Error('missing paged edit')
  expect(pagedDocument(before)).toBe(true)
  expect(pagedDocument(after)).toBe(true)
  expect(projectionShape(before, source)?.materialized).toBe(false)
  expect(projectionShape(after, source)?.materialized).toBe(false)
  const plainBefore = plainEdited(raw, BASE_EDIT)
  const plainAfter = produceNodeTransformsDraft(plainBefore, nextEdit)
  if (!plainAfter) throw Error('missing plain edit')
  return { source, before, after, plainBefore, plainAfter }
}

function publishPaged(raw: DesignDocument, edits: Record<string, (value: DesignNode) => void>) {
  const source = structuredClone(raw)
  expect(freezeOwnedDocument(source)).toBe(true)
  const updates: [string, DesignNode][] = Object.entries(edits).map(([id, edit]) => {
    const copy = structuredClone(source.nodes[id])
    edit(copy)
    return [id, copy]
  })
  const paged = publishImmutableRows(source, source, updates)
  if (!paged) throw Error('publishImmutableRows rejected fixture')
  expect(pagedDocument(paged)).toBe(true)
  expect(projectionShape(paged, source)?.materialized).toBe(false)
  const plain = structuredClone(raw)
  for (const [id, edit] of Object.entries(edits)) editNode(plain, id, edit)
  return { source, paged, plain }
}

function pagedReplacementPair(raw: DesignDocument, id: string, edit: (value: DesignNode) => void) {
  const { source, paged: before, plain: plainBefore } = pagedSingle(raw)
  const copy = structuredClone(projectedNode(before, id))
  edit(copy)
  const after = publishImmutableRows(before, before, [[id, copy]])
  if (!after) throw Error('publishImmutableRows rejected replacement')
  expect(pagedDocument(after)).toBe(true)
  expect(projectionShape(after, source)?.materialized).toBe(false)
  const plainRow = structuredClone(plainBefore.nodes[id])
  edit(plainRow)
  const plainAfter = { ...plainBefore, nodes: { ...plainBefore.nodes, [id]: plainRow } }
  return { source, before, after, plainBefore, plainAfter }
}

function expectUnmaterialized(doc: DesignDocument, source: DesignDocument) {
  expect(projectionShape(doc, source)?.materialized).toBe(false)
}

function pseudoNode(id: string, name: string, children: string[]): DesignNode {
  return {
    id, name, kind: 'page' as DesignNode['kind'], transform: [1, 0, 0, 1, 0, 0],
    width: 0, height: 0, children, visible: true, locked: false, opacity: 1, blend: 'normal',
    fills: [], strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0,
    clip: false, mask: false, points: 0, innerRadius: 0, text: '', fontSize: 28,
  }
}

/** Original uncached augmented projection, computed only on a plain fixture. */
function referenceAugmentedJson(document: DesignDocument) {
  const nodes: Record<string, unknown> = { ...document.nodes }
  for (const page of document.pages) nodes[page.id] = pseudoNode(page.id, page.name, [...page.children])
  nodes[PAGES_ROOT_ID] = pseudoNode(PAGES_ROOT_ID, PAGES_ROOT_ID, document.pages.map(page => page.id))
  return JSON.stringify({ ...document, nodes })
}

test('op-sync augmented JSON avoids the paged getter with byte-identical ordering and property keys', () => {
  const raw = makeDocument(doc => {
    const root = row('frame', 'root')
    root.children = ['a', 'b']
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, row('rectangle', 'a'))
    addRow(doc, row('rectangle', 'b'))
  })
  const { source, paged, plain } = pagedSingle(raw)
  expectUnmaterialized(paged, source)
  const expected = referenceAugmentedJson(plain)
  expect(augmentedDocumentJson(plain)).toBe(expected)
  expect(augmentedDocumentJson(paged)).toBe(expected)
  expectUnmaterialized(paged, source)
  const certified = JSON.stringify(plain)
  expect(augmentedDocumentJson(paged, certified)).toBe(augmentedDocumentJson(plain, certified))
  expect(JSON.parse(augmentedDocumentJson(paged, certified))).toEqual(JSON.parse(expected))
  expectUnmaterialized(paged, source)
})

test('op-sync augmented JSON fallback preserves page-id collisions, __proto__, null prototypes and key order', () => {
  for (const nullNodes of [false, true]) {
    const raw = makeDocument(doc => {
      doc.pages[0].id = 'collide-page'
      const root = row('frame', 'root')
      root.children = ['a']
      doc.pages[0].children = [root.id]
      addRow(doc, root)
      addRow(doc, row('rectangle', 'a'))
      addRow(doc, row('rectangle', '0'))
      addRow(doc, row('rectangle', 'constructor'))
      addRow(doc, row('rectangle', '__proto__'))
      addRow(doc, row('rectangle', 'collide-page'))
    }, nullNodes)
    const { source, paged, plain } = pagedSingle(raw)
    expectUnmaterialized(paged, source)
    const expected = referenceAugmentedJson(plain)
    const actual = augmentedDocumentJson(paged)
    expect(actual).toBe(expected)
    expectUnmaterialized(paged, source)
    const parsed = JSON.parse(actual)
    expect(Object.hasOwn(parsed.nodes, '__proto__')).toBe(true)
    expect(parsed.nodes.__proto__.id).toBe('__proto__')
    expect(parsed.nodes['collide-page'].kind).toBe('page')
    expect(parsed.nodes['0'].id).toBe('0')
    const certified = JSON.stringify(plain)
    expect(augmentedDocumentJson(paged, certified)).toBe(augmentedDocumentJson(plain, certified))
    expectUnmaterialized(paged, source)
  }
})

test('op-sync compiles paged poses, reorders, structural moves and single leaf appends without materializing', () => {
  const raw = makeDocument(doc => {
    const root = row('frame', 'root')
    root.children = ['a', 'b', 'c']
    const group = row('frame', 'group')
    group.children = []
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, row('rectangle', 'a'))
    addRow(doc, row('rectangle', 'b'))
    addRow(doc, row('rectangle', 'c'))
    addRow(doc, group)
  })

  const poses = pagedPair(raw, {
    c: [1, 0, 0, 1, 5, 0],
    a: [1, 0, 0, 1, 7, 0],
  })
  expectUnmaterialized(poses.before, poses.source)
  expectUnmaterialized(poses.after, poses.source)
  const compiledPoses = compileEditOps(poses.before, poses.after)
  expect(compiledPoses).toEqual(compileEditOps(poses.plainBefore, poses.plainAfter))
  expect(compiledPoses).toMatchObject({
    mode: 'ops',
    ops: [
      { type: 'setTransform', id: 'a', matrix: [1, 0, 0, 1, 7, 0] },
      { type: 'setTransform', id: 'c', matrix: [1, 0, 0, 1, 5, 0] },
    ],
  })
  expectUnmaterialized(poses.before, poses.source)
  expectUnmaterialized(poses.after, poses.source)

  const scalar = pagedPair(raw, { b: [1, 0, 0, 1, 2, 9] })
  const compiledScalar = compileEditOps(scalar.before, scalar.after)
  expect(compiledScalar).toEqual(compileEditOps(scalar.plainBefore, scalar.plainAfter))
  expect(compiledScalar).toMatchObject({ mode: 'ops', ops: [{ type: 'setTransform', id: 'b' }] })
  expectUnmaterialized(scalar.before, scalar.source)
  expectUnmaterialized(scalar.after, scalar.source)

  const reorder = pagedReplacementPair(raw, 'root', value => { value.children = ['c', 'a', 'b'] })
  const compiledReorder = compileEditOps(reorder.before, reorder.after)
  expect(compiledReorder).toEqual(compileEditOps(reorder.plainBefore, reorder.plainAfter))
  expect(compiledReorder).toMatchObject({
    mode: 'ops',
    ops: [{ type: 'reorderChild', parent: 'root', from: 2, to: 0 }],
  })
  expectUnmaterialized(reorder.before, reorder.source)
  expectUnmaterialized(reorder.after, reorder.source)

  const restructureFrom = pagedSingle(raw)
  const movedRoot = structuredClone(projectedNode(restructureFrom.paged, 'root'))
  movedRoot.children = ['group', 'a']
  const movedGroup = structuredClone(projectedNode(restructureFrom.paged, 'group'))
  movedGroup.children = ['c', 'b']
  const restructureAfter = publishImmutableRows(restructureFrom.paged, restructureFrom.paged, [
    ['root', movedRoot], ['group', movedGroup],
  ])
  if (!restructureAfter) throw Error('missing restructure fixture')
  const plainRoot = structuredClone(restructureFrom.plain.nodes.root)
  plainRoot.children = ['group', 'a']
  const plainGroup = structuredClone(restructureFrom.plain.nodes.group)
  plainGroup.children = ['c', 'b']
  const plainRestructure = {
    ...restructureFrom.plain,
    nodes: { ...restructureFrom.plain.nodes, root: plainRoot, group: plainGroup },
  }
  expect(pagedDocument(restructureAfter)).toBe(true)
  expect(projectionShape(restructureAfter, restructureFrom.source)?.materialized).toBe(false)
  const compiledRestructure = compileEditOps(restructureFrom.paged, restructureAfter)
  expect(compiledRestructure).toEqual(compileEditOps(restructureFrom.plain, plainRestructure))
  expect(compiledRestructure.mode).toBe('ops')
  expectUnmaterialized(restructureFrom.paged, restructureFrom.source)
  expectUnmaterialized(restructureAfter, restructureFrom.source)

  const appendRaw = makeDocument(doc => {
    const root = row('frame', 'root')
    root.children = ['a']
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, row('rectangle', 'a'))
  })
  const appendBase = pagedSingle(appendRaw)
  expectUnmaterialized(appendBase.paged, appendBase.source)
  const appendAfter = structuredClone(appendBase.plain)
  appendAfter.nodes.root.children = ['a', 'leaf']
  addRow(appendAfter, row('rectangle', 'leaf'))
  expect(freezeOwnedDocument(appendAfter)).toBe(true)
  rememberDocumentTransition(appendBase.paged, appendAfter, ['root', 'leaf'])
  const compiledAppend = compileEditOps(appendBase.paged, appendAfter)
  expect(compiledAppend).toMatchObject({
    mode: 'ops',
    ops: [{ type: 'insertNode', parent: 'root', index: 1, node: { id: 'leaf', children: [] } }],
  })
  expectUnmaterialized(appendBase.paged, appendBase.source)
})

test('allParents reads paged topology in authored order and preserves last-wins without materializing', () => {
  const raw = makeDocument(doc => {
    const rootA = row('frame', 'root-a')
    rootA.children = ['shared', 'child']
    const rootB = row('frame', 'root-b')
    rootB.children = ['shared']
    doc.pages[0].children = [rootA.id, rootB.id]
    addRow(doc, rootA)
    addRow(doc, row('rectangle', 'shared'))
    addRow(doc, row('rectangle', 'child'))
    addRow(doc, rootB)
  })
  const { source, paged, plain } = publishPaged(raw, {
    'filler-0': value => { value.transform = [1, 0, 0, 1, 3, 4] },
  })
  expectUnmaterialized(paged, source)
  const pagedParents = allParents(paged)
  const plainParents = allParents(plain)
  expect([...pagedParents]).toEqual([...plainParents])
  expect(pagedParents.get('shared')).toBe('root-b')
  expect(pagedParents.get('child')).toBe('root-a')
  expectUnmaterialized(paged, source)
})

test('interaction patch transforms read paged rows for admission, expansion and repair', () => {
  const raw = makeDocument(doc => {
    const bitmap = row('rectangle', 'bitmap', 0, 0, 200, 180)
    bitmap.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'test-bitmap' }]
    const inner = row('vector', 'inner', 0, 0, 32, 32)
    inner.fills = [paint('#3388ff')]
    inner.strokes = [{ ...stroke(), visible: false }]
    inner.effects = [effect('inner-shadow')]
    const blur = row('ellipse', 'blur', 0, 0, 40, 25)
    blur.effects = [{ ...effect('background-blur'), gradientBlur: {
      start: [0, 0], end: [16, 8], startCount: 1, endCount: 2, smooth: false,
    } }]
    doc.pages[0].children = [bitmap.id, inner.id, blur.id]
    addRow(doc, bitmap)
    addRow(doc, inner)
    addRow(doc, blur)
  })
  const { source, paged: before, plain: plainBefore } = pagedSingle(raw)
  expectUnmaterialized(before, source)

  const transformed = { ...projectedNode(before, 'bitmap'), transform: [1, 0, 0, 1, 12.5, -2] as Matrix }
  const pagedPatch: DocumentPatch = { nodes: { bitmap: transformed }, fields: {} }
  const plainPatch: DocumentPatch = { nodes: { bitmap: { ...plainBefore.nodes.bitmap, transform: transformed.transform } }, fields: {} }
  expect(interactionPatchTransforms(before, pagedPatch, ['bitmap']))
    .toEqual(interactionPatchTransforms(plainBefore, plainPatch, ['bitmap']))
  expect(interactionPatchTransforms(before, { nodes: { bitmap: { ...transformed, opacity: .5 } }, fields: {} }, ['bitmap'])).toBeNull()
  expectUnmaterialized(before, source)

  const rotation: Matrix = [.8, .6, -.6, .8, 10, 14]
  const expandedRotation = expandBitmapRotationPatch(before, { bitmap: rotation })
  const plainRotation = expandBitmapRotationPatch(plainBefore, { bitmap: rotation })
  expect(expandedRotation).toEqual(plainRotation)
  expect(JSON.stringify(expandedRotation)).toBe(JSON.stringify(plainRotation))
  expect(() => expandBitmapRotationPatch(before, { unknown: rotation })).toThrow('Invalid bitmap rotation')
  expectUnmaterialized(before, source)

  const transforms = { bitmap: transformed.transform }
  const expandedOnly = expandTransformOnlyPatch(before, transforms)
  const plainOnly = expandTransformOnlyPatch(plainBefore, transforms)
  expect(expandedOnly).toEqual(plainOnly)
  expect(JSON.stringify(expandedOnly)).toBe(JSON.stringify(plainOnly))
  expect(() => expandTransformOnlyPatch(before, { __proto__: transformed.transform })).toThrow('Invalid transform-only patch')
  expectUnmaterialized(before, source)

  const translated = pagedReplacementPair(raw, 'bitmap', value => { value.transform = [1, 0, 0, 1, 12.5, -2] })
  expect(isBitmapTranslationPatch(translated.before, translated.after, {
    nodes: { bitmap: projectedNode(translated.after, 'bitmap') }, fields: {},
  })).toBe(true)
  expect(isBitmapTranslationPatch(translated.plainBefore, translated.plainAfter, {
    nodes: { bitmap: translated.plainAfter.nodes.bitmap }, fields: {},
  })).toBe(true)
  const rotationEdit = pagedReplacementPair(raw, 'bitmap', value => { value.transform = [0, 1, -1, 0, 12.5, -2] })
  expect(isBitmapTranslationPatch(rotationEdit.before, rotationEdit.after, {
    nodes: { bitmap: projectedNode(rotationEdit.after, 'bitmap') }, fields: {},
  })).toBe(false)
  expectUnmaterialized(translated.after, translated.source)
  expectUnmaterialized(rotationEdit.after, rotationEdit.source)

  const innerPose: DocumentPatch = {
    nodes: { inner: { ...projectedNode(before, 'inner'), transform: [0, 1, -1, 0, 17, 23] } }, fields: {},
  }
  expect(isInnerShadowPosePatch(before, before, innerPose)).toBe(true)
  expect(isInnerShadowPosePatch(plainBefore, plainBefore, {
    nodes: { inner: { ...plainBefore.nodes.inner, transform: [0, 1, -1, 0, 17, 23] } }, fields: {},
  })).toBe(true)
  expect(isInnerShadowPosePatch(before, before, { ...innerPose, fields: { name: 'other' } })).toBe(false)
  expectUnmaterialized(before, source)

  const blurEdit = pagedReplacementPair(raw, 'blur', value => {
    value.effects[0].gradientBlur!.end = [17, 9]
  })
  const blurPatch: DocumentPatch = {
    nodes: { blur: projectedNode(blurEdit.after, 'blur') }, fields: {},
  }
  expect(isProgressiveBlurEditPatch(blurEdit.before, blurEdit.after, blurPatch)).toBe(true)
  expect(isProgressiveBlurEditPatch(blurEdit.plainBefore, blurEdit.plainAfter, {
    nodes: { blur: blurEdit.plainAfter.nodes.blur }, fields: {},
  })).toBe(true)
  expect(isProgressiveBlurEditPatch(blurEdit.before, blurEdit.after, {
    nodes: { blur: projectedNode(blurEdit.after, 'blur') }, fields: { name: 'other' },
  })).toBe(false)
  expectUnmaterialized(blurEdit.before, blurEdit.source)
  expectUnmaterialized(blurEdit.after, blurEdit.source)
})

test('retained board preview plans and offsets paged snapshots without materializing', () => {
  const raw = makeDocument(doc => {
    const board = row('frame', 'board', 40, 20, 100, 80)
    const other = row('frame', 'other', 280, 20, 100, 80)
    board.clip = true
    other.clip = true
    doc.pages[0].children = [board.id, other.id]
    addRow(doc, board)
    addRow(doc, other)
  })
  const { source, paged, plain } = pagedSingle(raw)
  expectUnmaterialized(paged, source)
  const pageId = paged.pages[0].id
  const pagedPlan = retainedBoardPlan(paged, pageId, ['board'])
  const plainPlan = retainedBoardPlan(plain, pageId, ['board'])
  if (!pagedPlan || !plainPlan) throw Error('missing retained board plan')
  expect(pagedPlan.box).toEqual(plainPlan.box)
  expect(pagedPlan.others).toEqual(plainPlan.others)
  expect(pagedPlan.matrix).toEqual(plainPlan.matrix)
  expectUnmaterialized(paged, source)

  const movedPaged = produceNodeTransformsDraft(paged, { board: [1, 0, 0, 1, 20, 30] })
  const movedPlain = produceNodeTransformsDraft(plain, { board: [1, 0, 0, 1, 20, 30] })
  if (!movedPaged || !movedPlain) throw Error('missing moved board')
  expect(retainedBoardOffset(pagedPlan, movedPaged)).toEqual(retainedBoardOffset(plainPlan, movedPlain))
  expect(retainedBoardOffset(pagedPlan, movedPaged)).toEqual({ x: -20, y: 10 })
  expectUnmaterialized(paged, source)
  expectUnmaterialized(movedPaged, source)

  const rejectedPaged = publishImmutableRows(paged, paged, [['other', {
    ...projectedNode(paged, 'other'), opacity: .5,
  }]])
  if (!rejectedPaged) throw Error('missing rejected board fixture')
  expect(projectionShape(rejectedPaged, source)?.materialized).toBe(false)
  const rejectedPlain = { ...plain, nodes: { ...plain.nodes, other: { ...plain.nodes.other, opacity: .5 } } }
  expect(retainedBoardOffset(pagedPlan, rejectedPaged)).toBeNull()
  expect(retainedBoardOffset(plainPlan, rejectedPlain)).toBeNull()
  expectUnmaterialized(rejectedPaged, source)

  const scaledPaged = produceNodeTransformsDraft(paged, { board: [2, 0, 0, 1, 20, 30] })
  if (!scaledPaged) throw Error('missing scaled board')
  expect(retainedBoardOffset(pagedPlan, scaledPaged)).toBeNull()
  expectUnmaterialized(scaledPaged, source)

  const independentNodes: Record<string, DesignNode> = {}
  for (const id of Object.keys(raw.nodes)) {
    const value = id === 'board'
      ? { ...projectedNode(paged, id), transform: [1, 0, 0, 1, 20, 30] as Matrix }
      : projectedNode(paged, id)
    Object.defineProperty(independentNodes, id, {
      value, enumerable: true, writable: true, configurable: true,
    })
  }
  const rootFields: Record<string, unknown> = {}
  for (const key of Object.keys(source)) if (key !== 'nodes') rootFields[key] = source[key as keyof DesignDocument]
  const independentRaw = { ...rootFields, nodes: independentNodes } as unknown as DesignDocument
  expect(freezeOwnedDocument(independentRaw)).toBe(true)
  const independentPaged = publishImmutableRows(independentRaw, independentRaw, [
    ['filler-0', projectedNode(paged, 'filler-0')],
  ])
  if (!independentPaged) throw Error('missing independent paged fixture')
  expect(pagedDocument(independentPaged)).toBe(true)
  expectUnmaterialized(independentPaged, independentRaw)
  expect(retainedBoardOffset(pagedPlan, independentPaged)).toEqual({ x: -20, y: 10 })
  expectUnmaterialized(independentPaged, independentRaw)
})

test('interaction scene bounds read paged rows for envelope and fixed mask checks', () => {
  const raw = makeDocument(doc => {
    const root = row('frame', 'root', 10, 20, 200, 200)
    const leaf = row('text', 'leaf', 30, 40, 67, 20)
    leaf.fills = [paint('#123456')]
    leaf.effects = [{ ...effect('shadow'), radius: 2.25, x: 3.5, y: -4.25, spread: 1.125 }]
    leaf.strokes = [{ ...stroke('#345678', .375), visible: true }]
    root.children = [leaf.id]
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, leaf)
  })
  const { source, paged, plain } = pagedSingle(raw)
  expectUnmaterialized(paged, source)
  const pageId = paged.pages[0].id
  const pagedEntries = scene(paged, pageId)
  const plainEntries = scene(plain, pageId)
  const pagedBounds = interactionRootBounds(paged, pageId, pagedEntries)
  const plainBounds = interactionRootBounds(plain, pageId, plainEntries)
  expect([...pagedBounds.keys()]).toEqual([...plainBounds.keys()])
  for (const [id, bounds] of plainBounds) expect(pagedBounds.get(id)).toEqual(bounds)
  expectUnmaterialized(paged, source)

  const maskRaw = makeDocument(doc => {
    const root = row('frame', 'root', 0, 0, 200, 200)
    root.clip = true
    const mask = row('rectangle', 'mask', 0, 0, 100, 100)
    mask.mask = true
    mask.maskType = 'shape'
    const image = row('rectangle', 'image', 0, 0, 100, 100)
    image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'test-bitmap' }]
    root.children = [mask.id, image.id]
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, mask)
    addRow(doc, image)
  })
  const maskBase = pagedSingle(maskRaw)
  expectUnmaterialized(maskBase.paged, maskBase.source)
  const maskPage = maskBase.paged.pages[0].id
  const view = { x: 0, y: 0, zoom: 1 }
  expect(fixedSketchMaskWindow(maskBase.paged, maskPage, 'image', view, { x: -50, y: -50, w: 500, h: 500 }))
    .toBe(fixedSketchMaskWindow(maskBase.plain, maskPage, 'image', view, { x: -50, y: -50, w: 500, h: 500 }))
  expect(fixedSketchMaskWindow(maskBase.paged, maskPage, 'image', view, { x: 0, y: 0, w: 10, h: 10 })).toBe(false)
  expectUnmaterialized(maskBase.paged, maskBase.source)
})

test('page translation isolates opaque boards and builds displayed node maps without spreading the paged getter', () => {
  const raw = makeDocument(doc => {
    const board = row('frame', 'board', 20, 20, 100, 100)
    const neighbor = row('frame', 'neighbor', 200, 20, 100, 100)
    board.clip = true
    neighbor.clip = true
    const firstFill = board.fills[0]
    if (firstFill?.kind === 'solid') firstFill.color = 'color(srgb 0.8 0.9 1 / 1)'
    doc.pages[0].children = [board.id, neighbor.id]
    addRow(doc, board)
    addRow(doc, neighbor)
  })
  const { source, paged, plain } = pagedSingle(raw)
  expectUnmaterialized(paged, source)
  const pageId = paged.pages[0].id
  expect(isolatedOpaqueBoard(paged, ['board', 'neighbor'], 'board'))
    .toEqual(isolatedOpaqueBoard(plain, ['board', 'neighbor'], 'board'))
  expect(isolatedSrgbBoard(paged, pageId, 'board')).toEqual(isolatedSrgbBoard(plain, pageId, 'board'))
  expect(isolatedSrgbBoard(paged, pageId, 'board')).toBeDefined()
  expectUnmaterialized(paged, source)

  const displayRaw = makeDocument(doc => {
    const root = row('frame', 'root', 0, 0, 10, 10)
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, row('rectangle', '__proto__'))
  })
  const display = pagedSingle(displayRaw)
  expectUnmaterialized(display.paged, display.source)
  let displayed: DesignDocument | undefined
  const displayedCallback = vi.fn<NonNullable<ConstructorParameters<typeof PageTranslation>[1]>>(
    (_document: DesignDocument, _patches: unknown, value: DesignDocument) => {
      displayed = value
      return { x: .1, y: 0 }
    },
  )
  const movement = new PageTranslation(vi.fn(), displayedCallback)
  const props: InteractionProps = {
    document: display.paged, selection: ['root'], active: true, epoch: 1,
    control: { current: null }, onReady() {},
  }
  const tile = { key: 'native32', serial: 1, gpuTile: 7, bytes: new Uint8Array(), x: 0, y: 0, width: 512, height: 512, zoom: 32 }
  const items = [{ tile, active: true, layer: 0 }]
  expect(movement.prepare(props, display.paged.pages[0].id, display.paged, items, display.paged, true)).toBe(true)
  expect(movement.control.apply(display.paged, { root: { transform: [1, 0, 0, 1, 1 / 32, 0] } })).toEqual({ x: 1 / 32, y: 0 })
  expect(movement.control.apply(display.paged, { root: { transform: [1, 0, 0, 1, .1, 0] } })).toEqual({ x: .1, y: 0 })
  expect(displayedCallback).toHaveBeenCalledTimes(1)
  if (!displayed) throw Error('missing displayed document')
  expect(displayed === display.paged).toBe(false)
  const expected = {
    ...display.plain,
    nodes: {
      ...display.plain.nodes,
      root: {
        ...display.plain.nodes.root,
        transform: [1, 0, 0, 1, 1 / 32, 0] as typeof display.plain.nodes.root.transform,
      },
    },
  }
  expect(JSON.stringify(displayed)).toBe(JSON.stringify(expected))
  expect(Object.keys(displayed.nodes)).toEqual(Object.keys(expected.nodes))
  expect(Object.hasOwn(displayed.nodes, '__proto__')).toBe(true)
  expect(displayed.nodes.__proto__.id).toBe('__proto__')
  expect(Object.getPrototypeOf(displayed.nodes)).toBe(Object.prototype)
  expectUnmaterialized(display.paged, display.source)
})

test('interaction renderer paged pose helpers, topology and overlay capture avoid materializing', () => {
  const raw = makeDocument(doc => {
    const root = row('frame', 'root')
    root.children = ['child', 'sibling']
    doc.pages[0].children = [root.id]
    addRow(doc, root)
    addRow(doc, row('rectangle', 'child'))
    addRow(doc, row('rectangle', 'sibling'))
  })
  const { source, paged, plain } = pagedSingle(raw)
  expectUnmaterialized(paged, source)
  const pageId = paged.pages[0].id
  const moved = produceNodeTransformsDraft(paged, { child: [1, 0, 0, 1, 2, 3] })
  const plainMoved = produceNodeTransformsDraft(plain, { child: [1, 0, 0, 1, 2, 3] })
  if (!moved || !plainMoved) throw Error('missing moved fixture')
  expect(projectionShape(moved, source)?.materialized).toBe(false)

  const owner = new InteractionRenderer(vi.fn())
  const internal = owner as unknown as Record<string, (...args: any[]) => any>
  const plan = { document: paged, pageId, ids: ['child'], layers: [] }
  const plainPlan = { document: plain, pageId, ids: ['child'], layers: [] }
  expect(internal.samePoseTopology(plan, moved)).toBe(internal.samePoseTopology(plainPlan, plainMoved))
  expect(internal.samePoseTopology(plan, moved)).toBe(true)
  const reordered = publishImmutableRows(paged, paged, [['root', {
    ...projectedNode(paged, 'root'), children: ['sibling', 'child'],
  }]])
  if (!reordered) throw Error('missing reorder fixture')
  expect(projectionShape(reordered, source)?.materialized).toBe(false)
  expect(internal.samePoseTopology(plan, reordered)).toBe(false)

  const resident = {
    plan: { document: paged, pageId, ids: ['child'], layers: [] }, tiles: [],
    displayedTransforms: { child: [1, 0, 0, 1, 2, 3] },
  }
  Object.assign(owner as unknown as Record<string, unknown>, { resident })
  expect(internal.poseMatches(moved, moved)).toBe(true)
  expect(internal.poseMatches(paged, moved)).toBe(false)
  expect(internal.shownPose(moved)).toBe(true)
  expect(internal.shownPose(paged)).toBe(false)

  const plainResident = {
    plan: { document: plain, pageId, ids: ['child'], layers: [] }, tiles: [],
    displayedTransforms: { child: [1, 0, 0, 1, 2, 3] },
  }
  const plainOwner = new InteractionRenderer(vi.fn())
  const plainInternal = plainOwner as unknown as Record<string, (...args: any[]) => any>
  Object.assign(plainOwner as unknown as Record<string, unknown>, { resident: plainResident })
  expect(internal.poseMatches(moved, moved)).toBe(plainInternal.poseMatches(plainMoved, plainMoved))
  expect(internal.poseMatches(paged, moved)).toBe(plainInternal.poseMatches(plain, plainMoved))
  expect(internal.shownPose(moved)).toBe(plainInternal.shownPose(plainMoved))

  const commands = {
    pixelGrid: false,
    transforms: { child: [1, 0, 0, 1, 0, 0] as Matrix },
    selection: { owners: ['child'], handles: false, corners: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] },
    measurements: [],
  }
  Object.assign(owner as unknown as Record<string, unknown>, {
    props: { document: paged, control: { current: null } }, sessionEpoch: 7,
    overlaySource: { uiIdentity: 'ui', document: paged, epoch: 7, commands },
  })
  Object.assign(plainOwner as unknown as Record<string, unknown>, {
    props: { document: plain, control: { current: null } }, sessionEpoch: 7,
    overlaySource: { uiIdentity: 'ui', document: plain, epoch: 7, commands },
  })
  const overlayResident = { plan: { document: paged, pageId, ids: ['child'], layers: [] }, affine: false }
  const plainOverlayResident = { plan: { document: plain, pageId, ids: ['child'], layers: [] }, affine: false }
  const captured = internal.captureMoveOverlay(moved, overlayResident, new Map([['child', { x: 2, y: 3 }]]))
  const plainCaptured = plainInternal.captureMoveOverlay(plainMoved, plainOverlayResident, new Map([['child', { x: 2, y: 3 }]]))
  expect(captured).toEqual(plainCaptured)
  expect(captured?.projected?.commands.transforms.child).toEqual([1, 0, 0, 1, 2, 3])
  expectUnmaterialized(paged, source)
  expectUnmaterialized(moved, source)
  expectUnmaterialized(reordered, source)
  owner.dispose()
  plainOwner.dispose()
})
