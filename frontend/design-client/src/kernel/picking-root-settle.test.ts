import { afterEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  blank,
  defaultSizing,
  node,
  paint,
  type DesignDocument,
  type Matrix,
} from '../model'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { prepareDocument, preparedDocumentEncoding, takePreparedDocument } from '../prepared-document'
import { Editor } from '../engine'
import { multiply, translate } from '../geometry'
import { resizedNode } from '../selection-properties'
import { kernelLayout, pageLimitedEditIds } from './picking'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function rotateAroundCenter(base: Matrix, width: number, height: number, radians: number): Matrix {
  const cx = base[0] * (width * 0.5) + base[2] * (height * 0.5) + base[4]
  const cy = base[1] * (width * 0.5) + base[3] * (height * 0.5) + base[5]
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const a = cos * base[0] - sin * base[1]
  const b = sin * base[0] + cos * base[1]
  const c = cos * base[2] - sin * base[3]
  const d = sin * base[2] + cos * base[3]
  const tx = cos * (base[4] - cx) - sin * (base[5] - cy) + cx
  const ty = sin * (base[4] - cx) + cos * (base[5] - cy) + cy
  return [a, b, c, d, tx, ty]
}

function rootBoardWithComponentsAndBooleans() {
  const doc = blank('Root board settle')
  doc.schemaVersion = 21

  const master = node('frame', 2200, 0, 120, 48)
  master.component = { variants: {}, properties: {} }
  const masterLabel = node('rectangle', 8, 8, 104, 32)
  masterLabel.fills = [paint('#2563eb')]
  master.children = [masterLabel.id]

  const artboard = node('frame', 1617, -271, 1440, 1030)
  artboard.name = '02_E-Commerce_Products'
  artboard.clip = true
  artboard.fills = [paint('#ffffff')]

  const cardGroup = node('group', 40, 60, 320, 260)
  const instance = node('frame', 16, 16, 120, 48)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

  const boolGroup = node('vector', 16, 84, 80, 80)
  boolGroup.booleanOperation = 'subtract'
  boolGroup.fills = [paint('#0f766e')]
  const opA = node('rectangle', 0, 0, 64, 64)
  const opB = node('ellipse', 24, 24, 48, 48)
  boolGroup.children = [opA.id, opB.id]

  cardGroup.children = [instance.id, boolGroup.id]
  artboard.children = [cardGroup.id]

  const allNodes = [master, masterLabel, artboard, cardGroup, instance, boolGroup, opA, opB]
  doc.nodes = Object.fromEntries(allNodes.map(n => [n.id, n]))
  doc.pages[0].children = [artboard.id, master.id]
  return { doc, artboard, master, masterLabel, cardGroup, instance }
}

test('idle componentBase warmup seeds from certified prepared bytes without JSON.stringify and accelerates first rotation', async () => {
  vi.useFakeTimers()
  const { doc, artboard } = rootBoardWithComponentsAndBooleans()
  const prepared = prepareDocument(doc)
  const encoding = preparedDocumentEncoding(prepared)
  expect(encoding).toBeDefined()

  const fullSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_full')
  const poseSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_pose_patch')
  const stringifySpy = vi.spyOn(JSON, 'stringify')

  // Simulate cross-worker adoption where componentBase on the main thread starts cold:
  // adopt a fresh document ID via another prepared token after clearing previous spies.
  const forked = prepareDocument({ ...doc, id: crypto.randomUUID() })
  const forkedEncoding = preparedDocumentEncoding(forked)!
  fullSpy.mockClear()
  poseSpy.mockClear()
  stringifySpy.mockClear()

  // Simulate cold main-thread componentBase for `forked` by adopting via takePreparedDocument
  // after seeding componentBase on an unrelated document.
  kernelLayout(blank('unrelated-reset'))
  const otherComp = rootBoardWithComponentsAndBooleans().doc
  kernelLayout(otherComp)
  fullSpy.mockClear()
  poseSpy.mockClear()
  stringifySpy.mockClear()

  const adopted = takePreparedDocument(forked)!
  forkedEncoding.bindCurrent(adopted, () => true)

  // Before idle timer fires, no synchronous resolve_components_full ran during adoption.
  expect(fullSpy).not.toHaveBeenCalled()

  vi.advanceTimersByTime(150)

  // Idle warmup seeded componentBase directly from forkedEncoding.json without JSON.stringify(adopted).
  expect(fullSpy).toHaveBeenCalledTimes(1)
  expect(fullSpy.mock.calls[0][0]).toBe(forkedEncoding.json)
  expect(stringifySpy.mock.calls.some(([value]) => value === adopted)).toBe(false)

  fullSpy.mockClear()
  const rotatedTransform = rotateAroundCenter(
    adopted.nodes[artboard.id].transform,
    adopted.nodes[artboard.id].width,
    adopted.nodes[artboard.id].height,
    (15 * Math.PI) / 180,
  )
  const rotated: DesignDocument = {
    ...adopted,
    nodes: {
      ...adopted.nodes,
      [artboard.id]: { ...adopted.nodes[artboard.id], transform: rotatedTransform },
    },
  }
  const result = kernelLayout(rotated, adopted, true)
  expect(result).toBe(rotated)
  expect(poseSpy).toHaveBeenCalledTimes(1)
  expect(fullSpy).not.toHaveBeenCalled()
})

test('plain root-frame resize skips full component/boolean resolution while preserving receipt chain and exact child layout', () => {
  const { doc, artboard, masterLabel, instance } = rootBoardWithComponentsAndBooleans()
  const before = kernelLayout(doc)

  const fullSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_full')
  const patchSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_patch')
  const layoutSpy = vi.spyOn(VectorEngine.prototype, 'resolve_layout')

  const resizedInput: DesignDocument = {
    ...before,
    nodes: {
      ...before.nodes,
      [artboard.id]: { ...before.nodes[artboard.id], width: before.nodes[artboard.id].width + 64 },
    },
  }
  const resized = kernelLayout(resizedInput, before, false)
  expect(fullSpy).not.toHaveBeenCalled()
  expect(patchSpy).not.toHaveBeenCalled()
  expect(layoutSpy).not.toHaveBeenCalled()
  expect(pageLimitedEditIds(resized)).toEqual([artboard.id])

  const movedInput: DesignDocument = {
    ...resized,
    nodes: {
      ...resized.nodes,
      [artboard.id]: {
        ...resized.nodes[artboard.id],
        transform: [1, 0, 0, 1, resized.nodes[artboard.id].transform[4] - 22.25, resized.nodes[artboard.id].transform[5] + 16.5],
      },
    },
  }
  const moved = kernelLayout(movedInput, resized, false)
  expect(fullSpy).not.toHaveBeenCalled()
  expect(patchSpy).not.toHaveBeenCalled()

  // Subsequent real component edit after plain-frame resize + move still uses incremental resolve_components_patch!
  const editedMasterInput: DesignDocument = {
    ...moved,
    nodes: {
      ...moved.nodes,
      [masterLabel.id]: { ...moved.nodes[masterLabel.id], opacity: 0.45 },
    },
  }
  const afterComponentEdit = kernelLayout(editedMasterInput, moved, false)
  expect(fullSpy).not.toHaveBeenCalled()
  expect(patchSpy).toHaveBeenCalledTimes(1)
  const instancedChild = Object.values(afterComponentEdit.nodes).find(
    n => n.instanceOrigin?.owner === instance.id && n.instanceOrigin.source === masterLabel.id,
  )
  expect(instancedChild?.opacity).toBe(0.45)
  expect(afterComponentEdit.nodes[artboard.id].width).toBe(1504)

  // Verify exact equivalence against a cold full kernelLayout oracle.
  fullSpy.mockRestore()
  patchSpy.mockRestore()
  layoutSpy.mockRestore()
  const coldOracle = kernelLayout(structuredClone(editedMasterInput))
  expect(afterComponentEdit).toEqual(coldOracle)
})

test('plain-frame resize fast path declines when direct children carry constraints or relative sizing', () => {
  const { doc, artboard, cardGroup } = rootBoardWithComponentsAndBooleans()
  doc.nodes[cardGroup.id] = {
    ...doc.nodes[cardGroup.id],
    constraints: { horizontal: 'end', vertical: 'start', referenceWidth: 1440, referenceHeight: 1030 },
  }
  const before = kernelLayout(doc)
  const patchSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_patch')

  const resizedInput: DesignDocument = {
    ...before,
    nodes: {
      ...before.nodes,
      [artboard.id]: { ...before.nodes[artboard.id], width: 1504 },
    },
  }
  const resized = kernelLayout(resizedInput, before, false)
  expect(patchSpy).toHaveBeenCalledTimes(1)
  expect(resized.nodes[cardGroup.id].transform[4]).toBe(before.nodes[cardGroup.id].transform[4] + 64)

  // Relative sizing on a direct child also declines the no-child-layout fast path.
  const relDoc = rootBoardWithComponentsAndBooleans()
  relDoc.doc.schemaVersion = 29
  const relChild = node('rectangle', 0, 0, 720, 100)
  relChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5 }
  relDoc.doc.nodes[relChild.id] = relChild
  relDoc.doc.nodes[relDoc.artboard.id].children = [...relDoc.doc.nodes[relDoc.artboard.id].children, relChild.id]
  const relBefore = kernelLayout(relDoc.doc)
  patchSpy.mockClear()
  const relResized = kernelLayout(
    {
      ...relBefore,
      nodes: {
        ...relBefore.nodes,
        [relDoc.artboard.id]: { ...relBefore.nodes[relDoc.artboard.id], width: 1504 },
      },
    },
    relBefore,
    false,
  )
  expect(patchSpy).toHaveBeenCalledTimes(1)
  expect(relResized.nodes[relChild.id].width).toBe(752)
})

const figma817Path = process.env.FIGMA817_PREPARED_JSON
test.runIf(!!figma817Path)('Figma-817 02_E-Commerce_Products settle kernelLayout stays sub-15ms across all stages', () => {
  // Control the idle warm-up while measuring layout with the real monotonic clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const raw = readFileSync(figma817Path!, 'utf8')
  const parsed = JSON.parse(raw) as { document?: DesignDocument } & DesignDocument
  const sourceDoc: DesignDocument = parsed.document ?? parsed
  const prepared = prepareDocument(sourceDoc)
  const encoding = preparedDocumentEncoding(prepared)!

  // Reset componentBase on another doc so adoption exercises idle warmup.
  const dummy = rootBoardWithComponentsAndBooleans().doc
  kernelLayout(dummy)

  const fullSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_full')
  const adopted = takePreparedDocument(prepared)!
  encoding.bindCurrent(adopted, () => true)
  vi.advanceTimersByTime(150)
  expect(fullSpy).toHaveBeenCalledTimes(1)
  fullSpy.mockClear()

  const targetId = adopted.pages[0].children.find(id => adopted.nodes[id]?.name === '02_E-Commerce_Products')!
  expect(targetId).toBeTruthy()
  const orig = adopted.nodes[targetId]
  const movedT: Matrix = [orig.transform[0], orig.transform[1], orig.transform[2], orig.transform[3], orig.transform[4] + 44.5, orig.transform[5] + 26.25]
  const rotatedT = rotateAroundCenter(movedT, orig.width, orig.height, (15 * Math.PI) / 180)
  const movedAfterResizeT: Matrix = [movedT[0], movedT[1], movedT[2], movedT[3], movedT[4] - 22.25, movedT[5] + 16.5]
  const propEditT: Matrix = [movedAfterResizeT[0], movedAfterResizeT[1], movedAfterResizeT[2], movedAfterResizeT[3], movedAfterResizeT[4] + 8, movedAfterResizeT[5]]

  const stages: Array<[string, Matrix, number]> = [
    ['move', movedT, orig.width],
    ['rotate', rotatedT, orig.width],
    ['rotate-back', movedT, orig.width],
    ['resize', movedT, orig.width + 64],
    ['move-after-resize', movedAfterResizeT, orig.width + 64],
    ['property-edit', propEditT, orig.width + 64],
    ['undo', movedAfterResizeT, orig.width + 64],
    ['redo', propEditT, orig.width + 64],
  ]

  let current = adopted
  for (const [name, transform, width] of stages) {
    const nextInput: DesignDocument = {
      ...current,
      nodes: {
        ...current.nodes,
        [targetId]: { ...current.nodes[targetId], transform, width },
      },
    }
    const t0 = performance.now()
    const resolved = kernelLayout(nextInput, current, false)
    const elapsed = performance.now() - t0
    expect(elapsed, `stage ${name} kernelLayout took ${elapsed.toFixed(2)}ms`).toBeLessThan(15)
    current = resolved
  }
  expect(fullSpy).not.toHaveBeenCalled()
})

test('resizedNode preserves 0-ULP transform and unchanged sizing reference on right-edge handle resize and Editor.updateProperties uses certifiedGesturePose (#1507)', () => {
  const { doc, artboard } = rootBoardWithComponentsAndBooleans()
  // Match imported .fig root frame shape: explicit fixed sizing and non-trivial float translation + tiny rotation.
  doc.nodes[artboard.id].sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  doc.nodes[artboard.id].transform = [
    Math.cos(4.286667643071951e-8),
    Math.sin(4.286667643071951e-8),
    -Math.sin(4.286667643071951e-8),
    Math.cos(4.286667643071951e-8),
    1706.0000220763386,
    -244.7500110381693,
  ]
  const editor = new Editor(takePreparedDocument(prepareDocument(doc))!)
  try {
    const fullSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_full')
    const patchSpy = vi.spyOn(VectorEngine.prototype, 'resolve_components_patch')
    const layoutSpy = vi.spyOn(VectorEngine.prototype, 'resolve_layout')
    fullSpy.mockClear()
    patchSpy.mockClear()
    layoutSpy.mockClear()

    const beforeResize = editor.state.doc.nodes[artboard.id]
    const sx = (beforeResize.width + 48) / beforeResize.width
    // Simulate Canvas right-edge handle transform (anchor at local x=0, y=height/2).
    const anchorLocal = { x: 0, y: beforeResize.height / 2 }
    const scaleMatrix: Matrix = [sx, 0, 0, 1, 0, 0]
    const handleTransform = multiply(
      beforeResize.transform,
      multiply(translate(anchorLocal.x, anchorLocal.y), multiply(scaleMatrix, translate(-anchorLocal.x, -anchorLocal.y))),
    )
    const patch = resizedNode(beforeResize, handleTransform, ['width'])
    expect(patch.sizing).toBeUndefined()
    expect(patch.transform).toEqual(beforeResize.transform)
    for (let i = 0; i < 6; i++) {
      expect(Object.is(patch.transform![i], beforeResize.transform[i])).toBe(true)
    }

    editor.begin('缩放图层')
    expect(editor.preview({ [artboard.id]: patch })).toBe(true)
    editor.commit()
    expect(editor.state.doc.nodes[artboard.id].width).toBeCloseTo(beforeResize.width + 48, 9)
    expect(fullSpy).not.toHaveBeenCalled()
    expect(patchSpy).not.toHaveBeenCalled()
    expect(layoutSpy).not.toHaveBeenCalled()

    // Now test Inspector X + 8 property-edit via editor.updateProperties -> editor.change certifiedGesturePose!
    const afterResize = editor.state.doc.nodes[artboard.id]
    editor.updateProperties([artboard.id], n => {
      n.transform = [n.transform[0], n.transform[1], n.transform[2], n.transform[3], n.transform[4] + 8, n.transform[5]]
    }, 'X')
    expect(editor.state.doc.nodes[artboard.id].transform[4]).toBeCloseTo(afterResize.transform[4] + 8, 9)
    expect(fullSpy).not.toHaveBeenCalled()
    expect(patchSpy).not.toHaveBeenCalled()
    expect(layoutSpy).not.toHaveBeenCalled()
  } finally {
    editor.dispose()
  }
})
