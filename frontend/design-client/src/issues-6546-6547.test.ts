import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  bytesToPngDataUrl,
  canEditBitmapSelection,
  canResizeBitmapToOriginalSize,
  commitEditedBitmapToLayer,
  encodeRgbaToPngBytes,
  requestBitmapEdit,
  resizeSelectionToOriginalSize,
} from './bitmap-pixel-edit'
import { trySwitchTextEdit } from './canvas-text-click'
import { Editor } from './engine'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { flipImageTransform, rotateImageTransform } from './image-crop'
import { interfacePreference } from './interface-preference'
import {
  blank,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Network,
  type Paint,
} from './model'
import { decodeEmbeddedRasterRgba, encodePngDataUri } from './png-rgba'
import {
  canReduceFileSize,
  canReduceImageSize,
  canRemoveImageBackground,
  canReplaceImageLayer,
  canReplaceImageWithFill,
  canTrimImageTransparency,
  replaceImageLayerSource,
  replaceImageWithFill,
  requestReplaceImagePicker,
  runHostBackgroundRemoval,
  trimImageTransparency,
} from './sketch-image-commands'
import {
  TEXT_PATH_SOURCE_BINDING,
  linkTextPathToSource,
  linkedTextPathSourceId,
  syncLinkedTextPaths,
} from './text-path-link'

const editors: Editor[] = []
const track = (doc: DesignDocument) => {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function lineNetwork(width: number): Network {
  return {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: width, y: 0 },
    ],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    fillRule: 'nonzero',
  }
}

function makePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set(pixel(x, y), (y * width + x) * 4)
  }
  return encodePngDataUri(width, height, rgba)
}

function renderDocRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      rasterProfile: 'analytic',
    }))
  } finally {
    engine.free()
  }
}

function rgbaAt(buf: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const offset = (y * width + x) * 4
  return [buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]]
}

describe('#6546 linked textPath lock protection and singular matrix safety', () => {
  test('syncLinkedTextPaths never mutates or unbinds a locked linked text layer on source edit or delete', () => {
    const doc = blank('locked text path')
    doc.schemaVersion = 38
    const shape = node('rectangle', 10, 20, 100, 40)
    shape.network = lineNetwork(100)
    const text = node('text', 10, 20, 100, 40)
    text.text = 'Locked path'
    text.locked = true
    text.textPath = { network: lineNetwork(100), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(text, shape.id)
    doc.nodes[shape.id] = shape
    doc.nodes[text.id] = text
    doc.pages[0].children = [shape.id, text.id]

    const editor = track(doc)
    const moveResult = editor.change('move and resize source', draft => {
      const s = draft.nodes[shape.id]
      s.transform = [1, 0, 0, 1, 250, 90]
      s.width = 300
      s.network = lineNetwork(300)
    })
    expect(moveResult.status).toBe('committed')

    const afterMove = editor.state.doc.nodes[text.id]
    expect(afterMove.locked).toBe(true)
    expect(afterMove.transform).toEqual([1, 0, 0, 1, 10, 20])
    expect(afterMove.width).toBe(100)
    expect(afterMove.height).toBe(40)
    expect(afterMove.textPath?.network.vertices[1]?.x).toBe(100)
    expect(linkedTextPathSourceId(afterMove)).toBe(shape.id)

    const deleteResult = editor.change('delete source', draft => {
      delete draft.nodes[shape.id]
      draft.pages[0].children = draft.pages[0].children.filter(id => id !== shape.id)
    })
    expect(deleteResult.status).toBe('committed')

    const afterDelete = editor.state.doc.nodes[text.id]
    expect(afterDelete.bindings?.[TEXT_PATH_SOURCE_BINDING]).toBe(shape.id)
    expect(afterDelete.textPath?.network.vertices[1]?.x).toBe(100)
    expect(afterDelete.transform).toEqual([1, 0, 0, 1, 10, 20])
  })

  test('syncLinkedTextPaths skips text layers under a locked ancestor or inside a component instance', () => {
    const doc = blank('ancestor lock & instanceOrigin')
    doc.schemaVersion = 38
    const shape = node('rectangle', 10, 20, 100, 40)
    shape.network = lineNetwork(100)

    const lockedGroup = node('group', 0, 0, 200, 200)
    lockedGroup.locked = true
    const childText = node('text', 10, 20, 100, 40)
    childText.text = 'Under locked group'
    childText.textPath = { network: lineNetwork(100), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(childText, shape.id)
    lockedGroup.children = [childText.id]

    const instanceText = node('text', 15, 25, 100, 40)
    instanceText.text = 'Instance descendant'
    instanceText.instanceOrigin = { owner: lockedGroup.id, key: 'k1', source: shape.id }
    instanceText.textPath = { network: lineNetwork(100), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(instanceText, shape.id)

    const unlockedText = node('text', 10, 20, 100, 40)
    unlockedText.text = 'Unlocked follower'
    unlockedText.textPath = { network: lineNetwork(100), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(unlockedText, shape.id)

    doc.nodes[shape.id] = shape
    doc.nodes[lockedGroup.id] = lockedGroup
    doc.nodes[childText.id] = childText
    doc.nodes[instanceText.id] = instanceText
    doc.nodes[unlockedText.id] = unlockedText
    doc.pages[0].children = [shape.id, lockedGroup.id, instanceText.id, unlockedText.id]

    // Test directly through syncLinkedTextPaths so instanceOrigin synthetic node is preserved cleanly.
    const edited = structuredClone(doc)
    edited.nodes[shape.id].transform = [1, 0, 0, 1, 220, 80]
    edited.nodes[shape.id].width = 240
    edited.nodes[shape.id].network = lineNetwork(240)
    syncLinkedTextPaths(doc, edited)

    expect(edited.nodes[childText.id].transform).toEqual([1, 0, 0, 1, 10, 20])
    expect(edited.nodes[childText.id].width).toBe(100)
    expect(edited.nodes[childText.id].textPath?.network.vertices[1]?.x).toBe(100)
    expect(edited.nodes[instanceText.id].transform).toEqual([1, 0, 0, 1, 15, 25])
    expect(edited.nodes[instanceText.id].width).toBe(100)
    expect(edited.nodes[instanceText.id].textPath?.network.vertices[1]?.x).toBe(100)
    // Unlocked linked text still syncs normally.
    expect(edited.nodes[unlockedText.id].transform).toEqual([1, 0, 0, 1, 220, 80])
    expect(edited.nodes[unlockedText.id].width).toBe(240)
    expect(edited.nodes[unlockedText.id].textPath?.network.vertices[1]?.x).toBe(240)

    // Deleting source preserves bindings on locked-ancestor and instanceOrigin targets,
    // while detaching the dangling binding on unlocked text and keeping its snapshot.
    const deleted = structuredClone(edited)
    delete deleted.nodes[shape.id]
    deleted.pages[0].children = deleted.pages[0].children.filter(id => id !== shape.id)
    syncLinkedTextPaths(edited, deleted)

    expect(linkedTextPathSourceId(deleted.nodes[childText.id])).toBe(shape.id)
    expect(linkedTextPathSourceId(deleted.nodes[instanceText.id])).toBe(shape.id)
    expect(linkedTextPathSourceId(deleted.nodes[unlockedText.id])).toBeUndefined()
    expect(deleted.nodes[unlockedText.id].textPath?.network.vertices[1]?.x).toBe(240)
  })

  test('syncLinkedTextPaths and trySwitchTextEdit handle singular parent matrices without throwing', () => {
    const doc = blank('singular parent')
    doc.schemaVersion = 38
    const shape = node('rectangle', 20, 20, 120, 40)
    shape.network = lineNetwork(120)

    const singularParent = node('group', 0, 0, 100, 100)
    singularParent.transform = [0, 0, 0, 1, 0, 0]
    const textA = node('text', 0, 0, 120, 40)
    textA.text = 'Current'
    const textB = node('text', 20, 20, 120, 40)
    textB.text = 'Under singular parent'
    textB.textPath = { network: lineNetwork(120), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(textB, shape.id)
    singularParent.children = [textB.id]

    doc.nodes[shape.id] = shape
    doc.nodes[textA.id] = textA
    doc.nodes[singularParent.id] = singularParent
    doc.nodes[textB.id] = textB
    doc.pages[0].children = [shape.id, textA.id, singularParent.id]

    // Direct syncLinkedTextPaths with singular parent must not throw.
    const next = structuredClone(doc)
    next.nodes[shape.id].transform = [1, 0, 0, 1, 150, 40]
    next.nodes[shape.id].width = 200
    next.nodes[shape.id].network = lineNetwork(200)
    expect(() => syncLinkedTextPaths(doc, next)).not.toThrow()
    expect(next.nodes[textB.id].transform).toEqual([1, 0, 0, 1, 20, 20])

    // Valid nested small-scale parents whose combined world determinant is < 1e-12
    // must also succeed inside real Editor transactions and trySwitchTextEdit.
    const nestedDoc = blank('near-singular nested parents')
    nestedDoc.schemaVersion = 38
    const src = node('rectangle', 10, 10, 100, 40)
    src.network = lineNetwork(100)
    const outer = node('group', 0, 0, 100, 100)
    outer.transform = [1e-4, 0, 0, 1e-4, 0, 0]
    const inner = node('group', 0, 0, 100, 100)
    inner.transform = [1e-4, 0, 0, 1e-4, 0, 0]
    const active = node('text', 0, 0, 100, 40)
    active.text = 'Active'
    const nestedText = node('text', 10, 10, 100, 40)
    nestedText.text = 'Tiny world det'
    nestedText.textPath = { network: lineNetwork(100), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(nestedText, src.id)
    inner.children = [nestedText.id]
    outer.children = [inner.id]
    nestedDoc.nodes[src.id] = src
    nestedDoc.nodes[active.id] = active
    nestedDoc.nodes[outer.id] = outer
    nestedDoc.nodes[inner.id] = inner
    nestedDoc.nodes[nestedText.id] = nestedText
    nestedDoc.pages[0].children = [src.id, active.id, outer.id]

    const editor = track(nestedDoc)
    const editRes = editor.change('move source with tiny-det linked text parent', draft => {
      draft.nodes[src.id].transform = [1, 0, 0, 1, 80, 30]
    })
    expect(editRes.status).toBe('committed')
    expect(editor.state.doc.nodes[src.id].transform).toEqual([1, 0, 0, 1, 80, 30])
    expect(editor.state.doc.nodes[nestedText.id].transform).toEqual([1, 0, 0, 1, 10, 10])

    // trySwitchTextEdit must not throw on either nested near-singular or exact-singular parent.
    expect(trySwitchTextEdit(editor, active.id, { x: 10, y: 10 }, () => nestedText.id)).toEqual({ id: nestedText.id })
    const singularEditorLike = { state: { doc } } as unknown as Editor
    expect(trySwitchTextEdit(singularEditorLike, textA.id, { x: 10, y: 10 }, () => textB.id)).toEqual({ id: textB.id })
  })
})

describe('#6547 flipped bitmap crop, cover trim alignment, and Dev Mode readOnly guards', () => {
  test('commitEditedBitmapToLayer preserves dimensions, world position, flip direction, and rendered pixels when cropping flipped bitmaps', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const sourceW = 100
    const sourceH = 100
    const sourcePixel = (x: number, y: number): [number, number, number, number] => {
      if (x < 50 && y < 50) return [240, 20, 20, 255]
      if (x >= 50 && y < 50) return [20, 220, 40, 255]
      if (x < 50 && y >= 50) return [20, 60, 240, 255]
      return [240, 220, 20, 255]
    }
    const sourceUri = makePng(sourceW, sourceH, sourcePixel)
    const cropRect = { x: 10, y: 10, width: 60, height: 50 }
    const croppedUri = makePng(cropRect.width, cropRect.height, (x, y) => sourcePixel(cropRect.x + x, cropRect.y + y))

    // Horizontal flip: 200x100 @ (50, 0) -> cropped 60x50 of 100x100 sits at world [110..230] x [10..60] (120x50).
    const hDoc = blank('flipped horizontal crop')
    hDoc.schemaVersion = 38
    const hLayer = node('rectangle', 50, 0, 200, 100)
    const hFlip = flipImageTransform([1, 0, 0, 1, 0, 0], 200, 100, 'horizontal')
    const hPaint: Paint = { ...paint('#ffffff'), kind: 'image', image: sourceUri, fit: 'cover', transform: hFlip }
    hLayer.fills = [hPaint]
    hDoc.nodes[hLayer.id] = hLayer
    hDoc.pages[0].children = [hLayer.id]

    const hEditor = track(hDoc)
    const beforeRgba = renderDocRgba(hEditor.state.doc, 260, 120)
    expect(
      commitEditedBitmapToLayer(hEditor, { nodeId: hLayer.id, paintId: hPaint.id }, croppedUri, {
        sourceWidth: sourceW,
        sourceHeight: sourceH,
        rect: cropRect,
      }),
    ).toBe(true)

    const hAfter = hEditor.state.doc.nodes[hLayer.id]
    expect(hAfter.width).toBeCloseTo(120, 4)
    expect(hAfter.height).toBeCloseTo(50, 4)
    expect(hAfter.transform[4]).toBeCloseTo(110, 4)
    expect(hAfter.transform[5]).toBeCloseTo(10, 4)
    expect(hAfter.fills[0].transform).toEqual([-1, 0, 0, 1, 1, 0])
    expect(validateDocument(hEditor.authoredDocument)).toBeTruthy()

    const afterRgba = renderDocRgba(hEditor.state.doc, 260, 120)
    // Sample interior points of all four color quadrants inside the cropped world region [110..230] x [10..60].
    for (const [x, y] of [[125, 25], [190, 25], [125, 55], [190, 55]] as const) {
      expect(rgbaAt(afterRgba, 260, x, y)).toEqual(rgbaAt(beforeRgba, 260, x, y))
    }

    // Vertical flip and both-axis flip + 90-degree rotation.
    const cases: Array<{
      name: string
      transform: Matrix
      expectedPos: [number, number]
      expectedSize: [number, number]
      expectedFillTransform: Matrix
    }> = [
      {
        name: 'vertical flip',
        transform: flipImageTransform([1, 0, 0, 1, 0, 0], 200, 100, 'vertical'),
        expectedPos: [70, 40],
        expectedSize: [120, 50],
        expectedFillTransform: [1, 0, 0, -1, 0, 1],
      },
      {
        name: 'both axes flip',
        transform: flipImageTransform(
          flipImageTransform([1, 0, 0, 1, 0, 0], 200, 100, 'horizontal'),
          200,
          100,
          'vertical',
        ),
        expectedPos: [110, 40],
        expectedSize: [120, 50],
        expectedFillTransform: [-1, 0, 0, -1, 1, 1],
      },
      {
        name: '90-degree rotation',
        transform: rotateImageTransform([1, 0, 0, 1, 0, 0], 100, 100, true),
        expectedPos: [90, 10],
        expectedSize: [50, 60],
        expectedFillTransform: [0, 1, -1, 0, 1, 0],
      },
    ]

    for (const spec of cases) {
      const doc = blank(spec.name)
      doc.schemaVersion = 38
      const w = spec.name === '90-degree rotation' ? 100 : 200
      const layer = node('rectangle', 50, 0, w, 100)
      const fill: Paint = { ...paint('#ffffff'), kind: 'image', image: sourceUri, fit: 'cover', transform: spec.transform }
      layer.fills = [fill]
      doc.nodes[layer.id] = layer
      doc.pages[0].children = [layer.id]
      const editor = track(doc)
      expect(
        commitEditedBitmapToLayer(editor, { nodeId: layer.id, paintId: fill.id }, croppedUri, {
          sourceWidth: sourceW,
          sourceHeight: sourceH,
          rect: cropRect,
        }),
      ).toBe(true)
      const updated = editor.state.doc.nodes[layer.id]
      expect(updated.width).toBeCloseTo(spec.expectedSize[0], 4)
      expect(updated.height).toBeCloseTo(spec.expectedSize[1], 4)
      expect(updated.transform[4]).toBeCloseTo(spec.expectedPos[0], 4)
      expect(updated.transform[5]).toBeCloseTo(spec.expectedPos[1], 4)
      const actualTransform = updated.fills[0].transform
      expect(actualTransform).toBeDefined()
      actualTransform?.forEach((v, idx) => expect(v).toBeCloseTo(spec.expectedFillTransform[idx], 6))
      expect(validateDocument(editor.authoredDocument)).toBeTruthy()
    }
  })

  test('trimImageTransparency preserves exact pixel alignment for asymmetric cover fills', async () => {
    // 400x200 image: left 100px transparent, [100..200) red, [200..300) green, [300..400) blue.
    // In 100x100 cover (scale=0.5, drawX=-50): visible canvas [0..50) is red, [50..100) is green; blue is off-right.
    const asymmetric = makePng(400, 200, x => {
      if (x < 100) return [0, 0, 0, 0]
      if (x < 200) return [240, 20, 20, 255]
      if (x < 300) return [20, 220, 40, 255]
      return [20, 60, 240, 255]
    })

    const doc = blank('cover trim asymmetric')
    doc.schemaVersion = 38
    const layer = node('rectangle', 0, 0, 100, 100)
    layer.fills = [{ ...paint('#ffffff'), kind: 'image', image: asymmetric, fit: 'cover' }]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]

    const editor = track(doc)
    editor.select([layer.id])
    const beforeRgba = renderDocRgba(editor.state.doc, 100, 100)
    expect(rgbaAt(beforeRgba, 100, 25, 50)).toEqual([240, 20, 20, 255])
    expect(rgbaAt(beforeRgba, 100, 75, 50)).toEqual([20, 220, 40, 255])

    const outcome = await trimImageTransparency(editor)
    expect(outcome).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const after = editor.state.doc.nodes[layer.id]
    expect(after.width).toBeCloseTo(100, 6)
    expect(after.height).toBeCloseTo(100, 6)
    expect(after.transform[4]).toBeCloseTo(0, 6)
    expect(after.transform[5]).toBeCloseTo(0, 6)
    expect(after.fills[0].transform).toEqual([1.5, 0, 0, 1, 0, 0])
    const trimmedDecoded = await decodeEmbeddedRasterRgba(after.fills[0].image ?? '')
    expect(trimmedDecoded).toMatchObject({ width: 300, height: 200 })
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()

    const afterRgba = renderDocRgba(editor.state.doc, 100, 100)
    expect(afterRgba).toEqual(beforeRgba)

    // Asymmetric margin that also shrinks the visible frame (left 150px transparent -> canvas [0..25) transparent, [25..100) opaque).
    const shrinking = makePng(400, 200, x => {
      if (x < 150) return [0, 0, 0, 0]
      if (x < 250) return [240, 20, 20, 255]
      return [20, 220, 40, 255]
    })
    const shrinkDoc = blank('cover trim shrink')
    shrinkDoc.schemaVersion = 38
    const shrinkLayer = node('rectangle', 0, 0, 100, 100)
    shrinkLayer.fills = [{ ...paint('#ffffff'), kind: 'image', image: shrinking, fit: 'cover' }]
    shrinkDoc.nodes[shrinkLayer.id] = shrinkLayer
    shrinkDoc.pages[0].children = [shrinkLayer.id]
    const shrinkEditor = track(shrinkDoc)
    shrinkEditor.select([shrinkLayer.id])
    const beforeShrink = renderDocRgba(shrinkEditor.state.doc, 100, 100)
    expect(await trimImageTransparency(shrinkEditor)).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const shrunk = shrinkEditor.state.doc.nodes[shrinkLayer.id]
    expect(shrunk.transform[4]).toBeCloseTo(25, 6)
    expect(shrunk.width).toBeCloseTo(75, 6)
    expect(renderDocRgba(shrinkEditor.state.doc, 100, 100)).toEqual(beforeShrink)

    // Symmetric transparent borders leave cover implicit without adding a redundant transform.
    const symmetric = makePng(400, 200, x => (x >= 50 && x < 350 ? [200, 100, 50, 255] : [0, 0, 0, 0]))
    const symDoc = blank('cover trim symmetric')
    symDoc.schemaVersion = 38
    const symLayer = node('rectangle', 0, 0, 100, 100)
    symLayer.fills = [{ ...paint('#ffffff'), kind: 'image', image: symmetric, fit: 'cover' }]
    symDoc.nodes[symLayer.id] = symLayer
    symDoc.pages[0].children = [symLayer.id]
    const symEditor = track(symDoc)
    symEditor.select([symLayer.id])
    expect(await trimImageTransparency(symEditor)).toEqual({ status: 'trimmed', trimmedCount: 1 })
    expect(symEditor.state.doc.nodes[symLayer.id].fills[0].transform).toBeUndefined()

    // Opaque pixels entirely outside the visible cover frame report empty instead of collapsing to 0.01px.
    const offscreen = makePng(400, 200, x => (x < 50 ? [255, 0, 0, 255] : [0, 0, 0, 0]))
    const offDoc = blank('cover trim offscreen')
    offDoc.schemaVersion = 38
    const offLayer = node('rectangle', 0, 0, 100, 100)
    offLayer.fills = [{ ...paint('#ffffff'), kind: 'image', image: offscreen, fit: 'cover' }]
    offDoc.nodes[offLayer.id] = offLayer
    offDoc.pages[0].children = [offLayer.id]
    const offEditor = track(offDoc)
    offEditor.select([offLayer.id])
    expect(await trimImageTransparency(offEditor)).toEqual({ status: 'empty', trimmedCount: 0 })
    expect(offEditor.state.doc.nodes[offLayer.id].width).toBe(100)
  })

  test('all image write predicates and commands fail closed when editor.readOnly is enabled (Dev Mode)', async () => {
    const padded = makePng(16, 16, (x, y) =>
      x >= 4 && x < 12 && y >= 4 && y < 12 ? [10, 140, 240, 255] : [0, 0, 0, 0],
    )
    const replacement = bytesToPngDataUrl(encodeRgbaToPngBytes(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1))
    const doc = blank('dev mode image readonly')
    doc.schemaVersion = 38
    const layer = node('rectangle', 10, 20, 64, 64)
    const imgPaint: Paint = { ...paint('#ffffff'), kind: 'image', image: padded, fit: 'cover' }
    layer.fills = [imgPaint]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]

    const editor = track(doc)
    editor.select([layer.id])

    // Enabled before Dev Mode read-only restriction.
    expect(editor.readOnly).toBe(false)
    expect(canReplaceImageLayer(editor)).toBe(true)
    expect(canTrimImageTransparency(editor)).toBe(true)
    expect(canReplaceImageWithFill(editor)).toBe(true)
    expect(canReduceImageSize(editor)).toBe(true)
    expect(canRemoveImageBackground(editor)).toBe(true)
    expect(canReduceFileSize(editor)).toBe(true)
    expect(canEditBitmapSelection(editor)).toBe(true)
    expect(canResizeBitmapToOriginalSize(editor)).toBe(true)

    // Enable Dev Mode read-only restriction.
    editor.setMutationRestriction('开发模式只读')
    expect(editor.readOnly).toBe(true)
    expect(canReplaceImageLayer(editor)).toBe(false)
    expect(canTrimImageTransparency(editor)).toBe(false)
    expect(canReplaceImageWithFill(editor)).toBe(false)
    expect(canReduceImageSize(editor)).toBe(false)
    expect(canRemoveImageBackground(editor)).toBe(false)
    expect(canReduceFileSize(editor)).toBe(false)
    expect(canEditBitmapSelection(editor)).toBe(false)
    expect(canResizeBitmapToOriginalSize(editor)).toBe(false)

    // Write commands reject before mutating or invoking native segmentation bridges.
    expect(requestBitmapEdit(editor, layer.id, imgPaint.id)).toBe(false)
    expect(requestReplaceImagePicker(editor, layer.id)).toBe(false)
    expect(replaceImageLayerSource(editor, layer.id, replacement)).toBe(false)
    expect(replaceImageWithFill(editor)).toBe(false)
    expect(commitEditedBitmapToLayer(editor, { nodeId: layer.id, paintId: imgPaint.id }, replacement)).toBe(false)
    expect(await resizeSelectionToOriginalSize(editor)).toBe(false)
    expect(await trimImageTransparency(editor)).toEqual({ status: 'ineligible', trimmedCount: 0 })

    const statusSpy = vi.fn(async () => ({ status: 'ok' as const, available: true, modes: ['people', 'object'] }))
    const removeSpy = vi.fn(async () => ({ status: 'ok' as const, image: replacement }))
    const g = globalThis as unknown as { window?: { coreDesktop?: unknown } }
    const hadWindow = 'window' in g && g.window !== undefined
    if (!hadWindow) g.window = {}
    const prevDesktop = g.window?.coreDesktop
    if (g.window) {
      g.window.coreDesktop = {
        version: 1,
        imageSegmentation: {
          status: statusSpy,
          removeBackground: removeSpy,
          cancel: vi.fn(async () => ({ status: 'ok' as const })),
        },
      }
    }
    try {
      const bgRes = await runHostBackgroundRemoval(editor, 'object')
      expect(bgRes.status).toBe('error')
      expect(statusSpy).not.toHaveBeenCalled()
      expect(removeSpy).not.toHaveBeenCalled()
    } finally {
      if (hadWindow && g.window) g.window.coreDesktop = prevDesktop
      else delete g.window
    }

    // Re-enabled when restriction is cleared.
    editor.setMutationRestriction(undefined)
    expect(editor.readOnly).toBe(false)
    expect(canReplaceImageLayer(editor)).toBe(true)
    expect(canTrimImageTransparency(editor)).toBe(true)
    expect(canReplaceImageWithFill(editor)).toBe(true)
    expect(canRemoveImageBackground(editor)).toBe(true)
  })
})
