import { afterEach, describe, expect, test } from 'vitest'
import { pose } from './animation'
import { insertInstance, stampKeys } from './components'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultImageAdjust,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { encodePngDataUri } from './png-rgba'
import { copyProperties, pasteSelectiveProperties, readProperties } from './property-clipboard'
import { RASTER_REF } from './raster-assets'
import { colorPlan, replaceDocumentColors, type FindColorOptions } from './sketch-find-color'
import {
  previewLibraryResources,
  replaceLibraryInstances,
  replaceSingleLibraryWithPackage,
} from './sketch-library-replacement'
import { buildSketchLibraryUpdatePackage, sketchLibraryChanges } from './sketch-library-updates'
import { applyMaskGroupTarget, applyMaskImage, canApplyMaskImage, imageLayerIsOpaque } from './sketch-mask-actions'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  applySketchStackArrowPlan,
  editSketchStack,
  sketchStackArrowPlan,
} from './sketch-stack-commands'
import {
  FIGMA_VARIANT_AXIS_ORDER,
  renameSketchVariantAxis,
  setVariantAxisOrder,
} from './sketch-variants'
import { createSliceFromLayer } from './slice-from-layer'
import { bytesToBase64 } from './shared/encoding'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
})

const OPAQUE_PNG = encodePngDataUri(1, 1, new Uint8Array([255, 0, 0, 255]))
const OPAQUE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='

function makeWebpDataUri(variant: 'vp8' | 'vp8l-opaque' | 'vp8l-alpha' | 'vp8x-alpha' | 'vp8x-opaque'): string {
  const bytes = new Uint8Array(variant === 'vp8x-opaque' ? 44 : 30)
  const writeAscii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i)
  }
  const view = new DataView(bytes.buffer)
  writeAscii(0, 'RIFF')
  view.setUint32(4, bytes.length-8, true)
  writeAscii(8, 'WEBP')
  if (variant === 'vp8') {
    writeAscii(12, 'VP8 ')
    view.setUint32(16, 10, true)
    bytes[23] = 0x9d
    bytes[24] = 0x01
    bytes[25] = 0x2a
    view.setUint16(26, 1, true)
    view.setUint16(28, 1, true)
  } else if (variant === 'vp8l-opaque' || variant === 'vp8l-alpha') {
    writeAscii(12, 'VP8L')
    view.setUint32(16, 5, true)
    bytes[20] = 0x2f
    const bits = variant === 'vp8l-alpha' ? (1 << 28) : 0
    view.setUint32(21, bits >>> 0, true)
  } else {
    writeAscii(12, 'VP8X')
    view.setUint32(16, 10, true)
    bytes[20] = variant === 'vp8x-alpha' ? 0x10 : 0x00
    if (variant === 'vp8x-opaque') {
      writeAscii(30, 'VP8L')
      view.setUint32(34,6,true)
      bytes[38] = 0x2f
    }
  }
  return `data:image/webp;base64,${bytesToBase64(bytes)}`
}

// ============================================================================
// Issue #7071 — Selective Paste (property-clipboard.ts)
// ============================================================================

describe('#7071 Selective Paste (interactions, size, image-as-fill)', () => {
  test('strips dangling cross-doc transitionDurationVar/transitionEasingVar and filters missing animation clipId', () => {
    const srcDoc = blank('DocA')
    srcDoc.schemaVersion = 38
    srcDoc.designSystem = emptySystem()
    srcDoc.designSystem.collections.motion = { name: 'Motion', modes: ['Default'], defaultMode: 'Default' }
    srcDoc.designSystem.activeModes.motion = 'Default'
    srcDoc.designSystem.variables.durVar = {
      name: 'Fast',
      collection: 'motion',
      kind: 'timing',
      values: { Default: 250 },
    }
    srcDoc.designSystem.variables.easeVar = {
      name: 'Ease',
      collection: 'motion',
      kind: 'easing',
      values: { Default: 'ease-out' },
    }
    const srcNode = node('rectangle', 0, 0, 240, 120)
    srcDoc.nodes[srcNode.id] = srcNode
    srcDoc.pages[0].children = [srcNode.id]
    const clipId = uid()
    srcDoc.animations = [{
      id: clipId,
      name: 'Pulse',
      pageId: srcDoc.pages[0].id,
      durationMs: 400,
      delayMs: 0,
      repeat: 'once',
      tracks: [{
        nodeId: srcNode.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, easing: { kind: 'linear' }, value: pose(srcNode) },
          { timeMs: 400, easing: { kind: 'linear' }, value: { ...pose(srcNode), opacity: 0.5 } },
        ],
      }],
    }]
    srcDoc.prototype = {
      interactions: {
        [srcNode.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'play-animation', clipId },
            { kind: 'back', transitionStyle: 'dissolve', durationMs: 300, transitionDurationVar: 'durVar', transitionEasingVar: 'easeVar' },
          ],
        }],
      },
    }

    const packet = readProperties(copyProperties(srcDoc, srcNode.id))

    const dstDoc = blank('DocB')
    dstDoc.schemaVersion = 38
    // Include a same-id variable with WRONG kind ('string') to confirm duration var kind check strips it too.
    dstDoc.designSystem = emptySystem()
    dstDoc.designSystem.collections.c1 = { name: 'C1', modes: ['Default'], defaultMode: 'Default' }
    dstDoc.designSystem.activeModes.c1 = 'Default'
    dstDoc.designSystem.variables.durVar = {
      name: 'WrongKind',
      collection: 'c1',
      kind: 'string',
      values: { Default: 'not-a-number' },
    }
    const dstNode = node('rectangle', 20, 20, 100, 100)
    dstDoc.nodes[dstNode.id] = dstNode
    dstDoc.pages[0].children = [dstNode.id]

    const editor = makeEditor(dstDoc)
    const res = editor.change('Paste interactions cross-doc', draft => {
      pasteSelectiveProperties(draft, [dstNode.id], packet, 'interactions')
    })
    expect(res.status).toBe('committed')
    const pastedActions = editor.state.doc.prototype?.interactions[dstNode.id]?.[0]?.actions ?? []
    expect(pastedActions).toHaveLength(1)
    expect(pastedActions[0].kind).toBe('back')
    expect(pastedActions[0].durationMs).toBe(300)
    expect(pastedActions[0].transitionDurationVar).toBeUndefined()
    expect(pastedActions[0].transitionEasingVar).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    // Animation-only interaction must fail closed cross-doc when clipId does not exist in destination.
    srcDoc.prototype.interactions[srcNode.id] = [{
      trigger: 'click',
      actions: [{ kind: 'play-animation', clipId }],
    }]
    const animOnlyPacket = readProperties(copyProperties(srcDoc, srcNode.id))
    expect(() => pasteSelectiveProperties(structuredClone(dstDoc), [dstNode.id], animOnlyPacket, 'interactions'))
      .toThrow('剪贴板中的原型交互目标不存在于当前文档中')

    // Same-document paste preserves valid animation clipId and transition variables.
    const sameEditor = makeEditor(srcDoc)
    const sibling = node('rectangle', 300, 0, 100, 100)
    sameEditor.change('Add sibling', d => {
      d.nodes[sibling.id] = sibling
      d.pages[0].children.push(sibling.id)
    })
    const sameRes = sameEditor.change('Paste interactions same-doc', d => {
      pasteSelectiveProperties(d, [sibling.id], packet, 'interactions')
    })
    expect(sameRes.status).toBe('committed')
    const sameActions = sameEditor.state.doc.prototype?.interactions[sibling.id]?.[0]?.actions ?? []
    expect(sameActions).toHaveLength(2)
    expect(sameActions[0]).toMatchObject({ kind: 'play-animation', clipId })
    expect(sameActions[1]).toMatchObject({ kind: 'back', transitionDurationVar: 'durVar', transitionEasingVar: 'easeVar' })
  })

  test('selective paste size detaches auto-layout fill, hug, and relative sizing axes to fixed', () => {
    const srcDoc = blank('SizeSrc')
    const srcNode = node('rectangle', 0, 0, 240, 120)
    srcDoc.nodes[srcNode.id] = srcNode
    srcDoc.pages[0].children = [srcNode.id]
    const packet = readProperties(copyProperties(srcDoc, srcNode.id))

    const dstDoc = blank('SizeDst')
    dstDoc.schemaVersion = 29
    const stack = node('frame', 0, 0, 400, 200)
    stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [10, 10, 10, 10], gap: 8 }
    const fillChild = node('rectangle', 0, 0, 380, 60)
    fillChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    const relChild = node('rectangle', 0, 0, 190, 60)
    relChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
    const hugContainer = node('frame', 0, 0, 100, 50)
    hugContainer.layout = { ...defaultLayout(), mode: 'horizontal', padding: [4, 4, 4, 4] }
    hugContainer.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const inner = node('rectangle', 0, 0, 30, 20)
    hugContainer.children = [inner.id]
    stack.children = [fillChild.id, relChild.id, hugContainer.id]
    dstDoc.nodes = Object.fromEntries([stack, fillChild, relChild, hugContainer, inner].map(n => [n.id, n]))
    dstDoc.pages[0].children = [stack.id]

    const editor = makeEditor(dstDoc)
    const res = editor.change('Paste Size', draft => {
      pasteSelectiveProperties(draft, [fillChild.id, relChild.id, hugContainer.id], packet, 'size')
    })
    expect(res.status).toBe('committed')

    const afterFill = editor.state.doc.nodes[fillChild.id]
    expect([afterFill.width, afterFill.height]).toEqual([240, 120])
    expect(afterFill.sizing?.width).toBe('fixed')
    expect(afterFill.sizing?.height).toBe('fixed')

    const afterRel = editor.state.doc.nodes[relChild.id]
    expect([afterRel.width, afterRel.height]).toEqual([240, 120])
    expect(afterRel.sizing?.width).toBe('fixed')
    expect(afterRel.sizing?.widthRatio).toBeUndefined()

    const afterHug = editor.state.doc.nodes[hugContainer.id]
    expect([afterHug.width, afterHug.height]).toEqual([240, 120])
    expect(afterHug.sizing?.width).toBe('fixed')
    expect(afterHug.sizing?.height).toBe('fixed')
  })

  test('selective paste image-as-fill skips hidden bottom fills and preserves fit, opacity, blend, adjust, and transform', () => {
    const webp = makeWebpDataUri('vp8l-opaque')
    const srcDoc = blank('ImgSrc')
    srcDoc.schemaVersion = 14
    const srcNode = node('rectangle', 0, 0, 200, 100)
    srcNode.fills = [
      { ...paint('#ffffff', 'image'), visible: false, image: OPAQUE_PNG, fit: 'contain', opacity: 0.2 },
      {
        ...paint('#ffffff', 'image'),
        visible: true,
        image: webp,
        fit: 'stretch',
        opacity: 0.6,
        blend: 'multiply',
        adjust: { ...defaultImageAdjust(), exposure: 0.25, contrast: 0.1, color: -0.1 },
        transform: [0.5, 0, 0, 0.5, 0.1, 0.2],
      },
    ]
    srcDoc.nodes[srcNode.id] = srcNode
    srcDoc.pages[0].children = [srcNode.id]
    const packet = readProperties(copyProperties(srcDoc, srcNode.id))

    const dstDoc = blank('ImgDst')
    const dstNode = node('rectangle', 0, 0, 100, 100)
    dstDoc.nodes[dstNode.id] = dstNode
    dstDoc.pages[0].children = [dstNode.id]

    const editor = makeEditor(dstDoc)
    const res = editor.change('Paste Image as Fill', draft => {
      pasteSelectiveProperties(draft, [dstNode.id], packet, 'image-as-fill')
    })
    expect(res.status).toBe('committed')
    const pasted = editor.state.doc.nodes[dstNode.id].fills.at(-1)
    expect(pasted?.image).toBe(webp)
    expect(pasted?.image).not.toBe(OPAQUE_PNG)
    expect(pasted?.fit).toBe('stretch')
    expect(pasted?.opacity).toBeCloseTo(0.6, 5)
    expect(pasted?.blend).toBe('multiply')
    expect(pasted?.adjust?.exposure).toBeCloseTo(0.25, 5)
    expect(pasted?.transform).toEqual([0.5, 0, 0, 0.5, 0.1, 0.2])
    expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(13)

    // Source with only hidden image fills must fail closed.
    srcNode.fills = [{ ...paint('#ffffff', 'image'), visible: false, image: OPAQUE_PNG, fit: 'cover' }]
    const hiddenOnlyPacket = readProperties(copyProperties(srcDoc, srcNode.id))
    expect(() => pasteSelectiveProperties(structuredClone(dstDoc), [dstNode.id], hiddenOnlyPacket, 'image-as-fill'))
      .toThrow('剪贴板中没有可用的图像')
  })
})

// ============================================================================
// Issue #7070 — CSS Grid arrow reorder, Ignore Stack on Grid, Variant Axis rename
// ============================================================================

describe('#7070 CSS Grid arrow reorder, Grid ignore-layout, and variant axis rename metadata', () => {
  test('arrow-reordering anchored CSS Grid children updates columnStart/rowStart and moves canvas positions', () => {
    const doc = blank('AnchoredGrid')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 160)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gap: 16,
      lineGap: 16,
      padding: [16, 16, 16, 16],
    }
    const cellA = node('rectangle', 0, 0, 120, 60)
    cellA.name = 'CellA'
    cellA.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 1 }
    const cellB = node('rectangle', 0, 0, 120, 60)
    cellB.name = 'CellB'
    cellB.sizing = { ...defaultSizing(), columnStart: 2, rowStart: 1 }
    grid.children = [cellA.id, cellB.id]
    doc.nodes = Object.fromEntries([grid, cellA, cellB].map(n => [n.id, n]))
    doc.pages[0].children = [grid.id]

    const editor = makeEditor(doc)
    const beforePosA = editor.state.doc.nodes[cellA.id].transform.slice(4)
    const beforePosB = editor.state.doc.nodes[cellB.id].transform.slice(4)
    expect(beforePosA[0]).toBeLessThan(beforePosB[0])

    editor.select([cellA.id])
    const plan = sketchStackArrowPlan(editor, 'ArrowRight', false)
    expect(plan).toBeDefined()
    expect(plan?.get(grid.id)).toEqual([cellB.id, cellA.id])
    expect(plan?.placements?.get(cellA.id)).toEqual({ columnStart: 2, rowStart: 1 })
    expect(plan?.placements?.get(cellB.id)).toEqual({ columnStart: 1, rowStart: 1 })

    const res = editor.change('Grid ArrowRight', draft => applySketchStackArrowPlan(draft, plan!))
    expect(res.status).toBe('committed')
    const afterPosA = editor.state.doc.nodes[cellA.id].transform.slice(4)
    const afterPosB = editor.state.doc.nodes[cellB.id].transform.slice(4)
    expect(afterPosA).toEqual(beforePosB)
    expect(afterPosB).toEqual(beforePosA)

    editor.undo()
    expect(editor.state.doc.nodes[cellA.id].transform.slice(4)).toEqual(beforePosA)
    expect(editor.state.doc.nodes[cellB.id].transform.slice(4)).toEqual(beforePosB)
  })

  test('arrow-reordering spanned CSS Grid items leaps cleanly without overlap and moves lone item into empty column', () => {
    const doc = blank('SpannedGrid')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 340, 120)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      gap: 10,
      padding: [10, 10, 10, 10],
    }
    const wide = node('rectangle', 0, 0, 200, 60)
    wide.sizing = { ...defaultSizing(), columnSpan: 2, columnStart: 1, rowStart: 1 }
    const narrow = node('rectangle', 0, 0, 90, 60)
    narrow.sizing = { ...defaultSizing(), columnSpan: 1, columnStart: 3, rowStart: 1 }
    grid.children = [wide.id, narrow.id]
    doc.nodes = Object.fromEntries([grid, wide, narrow].map(n => [n.id, n]))
    doc.pages[0].children = [grid.id]

    const editor = makeEditor(doc)
    const wideXBefore = editor.state.doc.nodes[wide.id].transform[4]
    const narrowXBefore = editor.state.doc.nodes[narrow.id].transform[4]
    expect(wideXBefore).toBeLessThan(narrowXBefore)

    editor.select([wide.id])
    const rightPlan = sketchStackArrowPlan(editor, 'ArrowRight', false)!
    editor.change('Move span right', draft => applySketchStackArrowPlan(draft, rightPlan))
    expect(editor.state.doc.nodes[narrow.id].sizing?.columnStart).toBe(1)
    expect(editor.state.doc.nodes[wide.id].sizing?.columnStart).toBe(2)
    expect(editor.state.doc.nodes[narrow.id].transform[4]).toBeLessThan(editor.state.doc.nodes[wide.id].transform[4])

    // Single item in 2-col grid moving into empty column 2
    const sparseDoc = blank('SparseGrid')
    sparseDoc.schemaVersion = 38
    const sparseGrid = node('frame', 0, 0, 240, 100)
    sparseGrid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, padding: [10, 10, 10, 10] }
    const solo = node('rectangle', 0, 0, 100, 60)
    sparseGrid.children = [solo.id]
    sparseDoc.nodes = { [sparseGrid.id]: sparseGrid, [solo.id]: solo }
    sparseDoc.pages[0].children = [sparseGrid.id]
    const sparseEd = makeEditor(sparseDoc)
    const soloXBefore = sparseEd.state.doc.nodes[solo.id].transform[4]
    sparseEd.select([solo.id])
    const moveEmpty = sparseEd.change('Move solo right', draft => {
      const p = sketchStackArrowPlan(sparseEd, 'ArrowRight', false)!
      expect(p.placements?.get(solo.id)).toEqual({ columnStart: 2, rowStart: 1 })
      applySketchStackArrowPlan(draft, p)
    })
    expect(moveEmpty.status).toBe('committed')
    expect(sparseEd.state.doc.nodes[solo.id].transform[4]).toBeGreaterThan(soloXBefore)
  })

  test('editSketchStack sketch-ignore-stack toggles sizing.absolute on CSS Grid children', () => {
    const doc = blank('GridIgnore')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 240, 120)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, padding: [10, 10, 10, 10] }
    const cell = node('rectangle', 0, 0, 80, 40)
    cell.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 1 }
    grid.children = [cell.id]
    doc.nodes = { [grid.id]: grid, [cell.id]: cell }
    doc.pages[0].children = [grid.id]

    const editor = makeEditor(doc)
    editor.select([cell.id])
    editSketchStack(editor, 'sketch-ignore-stack')
    expect(editor.state.doc.nodes[cell.id].sizing?.absolute).toBe(true)
    editSketchStack(editor, 'sketch-ignore-stack')
    expect(editor.state.doc.nodes[cell.id].sizing?.absolute).toBe(false)
  })

  test('renameSketchVariantAxis updates FIGMA_VARIANT_AXIS_ORDER metadata cleanly', () => {
    const doc = blank('VariantAxis')
    doc.schemaVersion = 4
    const set = node('section', 0, 0, 300, 120)
    set.name = 'Button'
    set.componentSet = true
    const m1 = node('frame', 10, 10, 80, 40)
    m1.name = 'Small/Idle'
    m1.component = { variants: { Size: 'Small', State: 'Idle' }, properties: {} }
    const m2 = node('frame', 110, 10, 80, 40)
    m2.name = 'Small/Hover'
    m2.component = { variants: { Size: 'Small', State: 'Hover' }, properties: {} }
    set.children = [m1.id, m2.id]
    doc.nodes = { [set.id]: set, [m1.id]: m1, [m2.id]: m2 }
    doc.pages[0].children = [set.id]
    setVariantAxisOrder(doc, set, ['Size', 'State'])

    const editor = makeEditor(doc)
    renameSketchVariantAxis(editor, set.id, 'State', 'Status')
    const afterSet = editor.state.doc.nodes[set.id]
    expect(readSketchNodeBinding(editor.state.doc, afterSet, FIGMA_VARIANT_AXIS_ORDER)).toBe('["Size","Status"]')
    expect(editor.state.doc.nodes[m1.id].component?.variants).toEqual({ Size: 'Small', Status: 'Idle' })
    expect(editor.state.doc.nodes[m2.id].component?.variants).toEqual({ Size: 'Small', Status: 'Hover' })
    editor.undo()
    expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[set.id], FIGMA_VARIANT_AXIS_ORDER))
      .toBe('["Size","State"]')
  })
})

// ============================================================================
// Issue #7069 — Slice from Layer & Sketch Mask Image Actions
// ============================================================================

describe('#7069 Slice from layer export options/mask chain & Mask Image actions', () => {
  test('createSliceFromLayer preserves all LayerExportFormatOptions and breaks mask chain without unmasking siblings', () => {
    const doc = blank('SliceMeta')
    doc.schemaVersion = 10
    const maskGroup = node('group', 0, 0, 200, 200)
    const mask = node('rectangle', 0, 0, 100, 100)
    mask.mask = true
    mask.maskType = 'shape'
    const layerA = node('rectangle', 10, 10, 80, 80)
    layerA.name = 'HeroCard'
    layerA.exportSettings = [{ id: uid(), format: 'jpeg', scale: 2, suffix: '@2x' }]
    const layerB = node('rectangle', 20, 20, 60, 60)
    layerB.name = 'Overlay'
    maskGroup.children = [mask.id, layerA.id, layerB.id]
    doc.nodes = { [maskGroup.id]: maskGroup, [mask.id]: mask, [layerA.id]: layerA, [layerB.id]: layerB }
    doc.pages[0].children = [maskGroup.id]
    setLayerExportOptions(doc, layerA, 0, {
      contentsOnly: false,
      useAbsoluteBounds: true,
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
      pdfQuality: 'high',
      jpegQuality: 65,
      progressiveJpeg: true,
      webpLossless: false,
      webpQuality: 72,
      saveForWeb: true,
      interlacePng: true,
    })

    const editor = makeEditor(doc)
    const sliceId = createSliceFromLayer(editor, layerA.id)
    expect(sliceId).toBeTruthy()
    const afterDoc = editor.state.doc
    const slice = afterDoc.nodes[sliceId!]
    expect(slice.kind).toBe('slice')
    expect(slice.maskChain).toBe('break')
    // Slice is placed after LayerB so LayerB stays masked by Mask instead of getting broken by Slice.
    expect(afterDoc.nodes[maskGroup.id].children).toEqual([mask.id, layerA.id, layerB.id, sliceId])

    const copied = readLayerExportOptions(afterDoc, slice, 0)
    expect(copied.contentsOnly).toBe(false)
    expect(copied.useAbsoluteBounds).toBe(true)
    expect(copied.colorProfile).toBe('DISPLAY_P3')
    expect(copied.svgIncludeId).toBe(true)
    expect(copied.svgOutlineText).toBe(false)
    expect(copied.pdfQuality).toBe('high')
    expect(copied.jpegQuality).toBe(65)
    expect(copied.progressiveJpeg).toBe(true)
    expect(copied.webpLossless).toBe(false)
    expect(copied.webpQuality).toBe(72)
    expect(copied.saveForWeb).toBe(true)
    expect(copied.interlacePng).toBe(true)
    expect(() => validateDocument(afterDoc)).not.toThrow()
  })

  test('applyMaskImage preserves maskChain break and migrates repeat to the outer Mask group', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('MaskBreakRepeat')
    doc.schemaVersion = 15
    const bottomMask = node('rectangle', 0, 0, 50, 50)
    bottomMask.mask = true
    bottomMask.maskType = 'shape'
    const img = node('rectangle', 20, 30, 80, 60)
    img.fills = [{ ...paint('#ffffff', 'image'), image: OPAQUE_JPEG, fit: 'cover' }]
    img.maskChain = 'break'
    img.repeat = {
      count: 3,
      translation: { x: 96, y: 0 },
      pivot: { x: 20, y: 30 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes = { [bottomMask.id]: bottomMask, [img.id]: img }
    doc.pages[0].children = [bottomMask.id, img.id]

    const editor = makeEditor(doc)
    editor.select([img.id])
    expect(applyMaskImage(editor)).toBe(true)

    const after = editor.state.doc
    const groupId = after.pages[0].children[1]
    const group = after.nodes[groupId]
    expect(group.kind).toBe('group')
    expect(group.maskChain).toBe('break')
    expect(group.repeat).toEqual(img.repeat)
    const innerImage = after.nodes[img.id]
    expect(innerImage.maskChain).toBeUndefined()
    expect(innerImage.repeat).toBeUndefined()
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('imageLayerIsOpaque detects transparent WebP (VP8L alpha & VP8X alpha) while accepting opaque WebP', () => {
    const makeImgNode = (uri: string): DesignNode => {
      const n = node('rectangle', 0, 0, 100, 100)
      n.fills = [{ ...paint('#ffffff', 'image'), image: uri, fit: 'cover' }]
      return n
    }
    const emptyDoc = blank('WebpOpacity')

    expect(imageLayerIsOpaque(emptyDoc, makeImgNode(makeWebpDataUri('vp8l-alpha')))).toBe(false)
    expect(imageLayerIsOpaque(emptyDoc, makeImgNode(makeWebpDataUri('vp8x-alpha')))).toBe(false)
    expect(imageLayerIsOpaque(emptyDoc, makeImgNode(makeWebpDataUri('vp8l-opaque')))).toBe(true)
    expect(imageLayerIsOpaque(emptyDoc, makeImgNode(makeWebpDataUri('vp8')))).toBe(true)
    expect(imageLayerIsOpaque(emptyDoc, makeImgNode(makeWebpDataUri('vp8x-opaque')))).toBe(true)
    // A VP8X container with no image payload is not evidence of opacity.
    const header = new Uint8Array(30)
    header.set([82,73,70,70,22,0,0,0,87,69,66,80,86,80,56,88,10,0,0,0])
    expect(imageLayerIsOpaque(emptyDoc,makeImgNode('data:image/webp;base64,' + bytesToBase64(header)))).toBe(false)
    // Unverified formats (GIF) fail closed.
    expect(imageLayerIsOpaque(emptyDoc, makeImgNode('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='))).toBe(false)

    // Verify transparent WebP blocks canApplyMaskImage and does not invert applyMaskGroupTarget.
    const doc = blank('WebpMaskTarget')
    doc.schemaVersion = 4
    const transparentWebp = makeImgNode(makeWebpDataUri('vp8l-alpha'))
    const shapeAbove = node('ellipse', 10, 10, 40, 40)
    doc.nodes = { [transparentWebp.id]: transparentWebp, [shapeAbove.id]: shapeAbove }
    doc.pages[0].children = [transparentWebp.id, shapeAbove.id]
    const editor = makeEditor(doc)
    editor.select([transparentWebp.id])
    expect(canApplyMaskImage(editor)).toBe(false)
    const target = applyMaskGroupTarget(structuredClone(doc), [transparentWebp.id, shapeAbove.id], 'sketch')
    expect(target.promote).toBe(false)
    expect(target.maskId).toBe(transparentWebp.id)
  })
})

// ============================================================================
// Issue #7067 — Sketch Library Replacement (sketch-library-replacement.ts)
// ============================================================================

describe('#7067 Sketch Library Replacement (pure fill styles, effect styles, non-color vars, text overrides)', () => {
  async function buildTwinLibraries() {
    const build = async (name: string, fillHex: string, strokeHex: string, shadowHex: string, fontSize: number, radius: number) => {
      const doc = blank(name)
      doc.schemaVersion = 38
      doc.designSystem = emptySystem()
      doc.designSystem.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
      doc.designSystem.activeModes.tokens = 'Default'
      doc.designSystem.variables.radius = {
        name: 'Radius/Card',
        collection: 'tokens',
        kind: 'number',
        values: { Default: radius },
      }
      doc.designSystem.variables.showFlag = {
        name: 'Flag/Show',
        collection: 'tokens',
        kind: 'boolean',
        values: { Default: true },
      }
      doc.designSystem.styles.fillSurface = {
        kind: 'paint',
        name: 'Fill/Surface',
        value: [paint(fillHex)],
      }
      doc.designSystem.styles.borderAccent = {
        kind: 'paint',
        name: 'Border/Accent',
        value: [paint(strokeHex)],
      }
      doc.designSystem.styles.elevCard = {
        kind: 'effect',
        name: 'Elev/Card',
        value: [{ ...effect('shadow'), color: shadowHex, radius: 12 }],
      }
      doc.designSystem.styles.typeBody = {
        kind: 'text',
        name: 'Type/Body',
        value: { fontSize, color: fillHex },
      }
      const btn = node('frame', 0, 0, 100, 40)
      btn.name = 'Btn'
      btn.component = { variants: {}, properties: {} }
      doc.nodes[btn.id] = btn
      doc.pages[0].children = [btn.id]
      stampKeys(doc, btn.id)
      const pkg = await publishLibrary(doc, 1, true)
      return { pkg, btnId: btn.id }
    }
    const a = await build('LibA', '#112233', '#224466', '#000000', 14, 8)
    const b = await build('LibB', '#336699', '#4488cc', '#111111', 18, 16)
    return { a, b }
  }

  test('pure fill style replacement keeps independent borders & shadows; full library replacement migrates effect styles, stroke styles & non-color vars', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { a, b } = await buildTwinLibraries()
    const consumer = blank('Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, a.pkg)
    const libAMaster = consumer.designSystem!.libraries[a.pkg.id].nodeMap[a.btnId]
    insertInstance(consumer, libAMaster, consumer.pages[0].id, { x: 0, y: 0 })

    // Card with pure fill style + independent local border & drop shadow + number/boolean variables
    const card = node('rectangle', 0, 60, 160, 80)
    card.name = 'CardWithLocalBorderAndShadow'
    card.styleRefs = { fills: `${a.pkg.id}/fillSurface` }
    card.strokes = [stroke('#ff0000', 5)]
    card.effects = [{ ...effect('shadow'), color: '#ff0000', radius: 10 }]
    card.bindings = { 'radii.0': `${a.pkg.id}/radius`, visible: `${a.pkg.id}/showFlag` }

    // Layer with stroke paint style + effect style
    const fxCard = node('rectangle', 180, 60, 120, 80)
    fxCard.name = 'FxCard'
    fxCard.styleRefs = { strokes: `${a.pkg.id}/borderAccent`, effects: `${a.pkg.id}/elevCard` }
    fxCard.strokes = [stroke('#224466', 2)]

    // Normal linked text layer
    const label = node('text', 0, 160, 120, 30)
    label.name = 'Label'
    label.fontSize = 14
    label.styleRefs = { textStyle: `${a.pkg.id}/typeBody` }

    consumer.nodes[card.id] = card
    consumer.nodes[fxCard.id] = fxCard
    consumer.nodes[label.id] = label
    consumer.pages[0].children.push(card.id, fxCard.id, label.id)

    const editor = makeEditor(consumer)
    const base = editor.authoredDocument

    // Preview detects symbol, pure fill style, stroke style, effect style, text style, and non-color variables.
    const preview = previewLibraryResources(base, a.pkg.id, b.pkg.id, 'all', undefined, b.pkg)
    expect(preview.every(r => !!r.to && !r.problem)).toBe(true)
    expect(preview.some(r => r.kind === 'effect' && r.label === 'Elev/Card')).toBe(true)
    expect(preview.some(r => r.kind === 'variable' && r.label === 'Radius/Card')).toBe(true)
    expect(preview.some(r => r.kind === 'variable' && r.label === 'Flag/Show')).toBe(true)
    expect(preview.some(r => r.kind === 'layer' && r.field === 'strokes' && r.label === 'Border/Accent')).toBe(true)

    // Full replacement commits and uninstalls LibA cleanly.
    expect(replaceSingleLibraryWithPackage(editor, base, a.pkg.id, b.pkg)).toBe(true)
    const after = editor.authoredDocument
    expect(after.designSystem?.libraries[a.pkg.id]).toBeUndefined()
    expect(after.designSystem?.libraries[b.pkg.id]).toBeDefined()

    const afterCard = after.nodes[card.id]
    expect(afterCard.styleRefs?.fills).toBe(`${b.pkg.id}/fillSurface`)
    expect(afterCard.fills[0].color).toBe('#336699')
    // Independent local border & shadow MUST survive pure-fill style replacement!
    expect(afterCard.strokes).toHaveLength(1)
    expect(afterCard.strokes[0].paint.color).toBe('#ff0000')
    expect(afterCard.strokes[0].width).toBe(5)
    expect(afterCard.effects).toHaveLength(1)
    expect(afterCard.effects[0].color).toBe('#ff0000')
    expect(afterCard.bindings?.['radii.0']).toBe(`${b.pkg.id}/radius`)
    expect(afterCard.bindings?.visible).toBe(`${b.pkg.id}/showFlag`)

    const afterFx = after.nodes[fxCard.id]
    expect(afterFx.styleRefs?.strokes).toBe(`${b.pkg.id}/borderAccent`)
    expect(afterFx.styleRefs?.effects).toBe(`${b.pkg.id}/elevCard`)
    expect(afterFx.strokes[0].paint.color).toBe('#4488cc')
    expect(afterFx.effects[0].color).toBe('#111111')

    const afterLabel = after.nodes[label.id]
    expect(afterLabel.styleRefs?.textStyle).toBe(`${b.pkg.id}/typeBody`)
    expect(afterLabel.fontSize).toBe(18)
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('marks overridden Sketch text style as incompatible in preview and fails closed on full replacement', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { a, b } = await buildTwinLibraries()
    const consumer = blank('OverriddenText')
    consumer.schemaVersion = 38
    installLibrary(consumer, a.pkg)
    const txt = node('text', 0, 0, 120, 40)
    txt.fontSize = 28
    txt.styleRefs = { textStyle: `${a.pkg.id}/typeBody` }
    txt.sketchTextStyleOverridden = true
    consumer.nodes[txt.id] = txt
    consumer.pages[0].children = [txt.id]

    const editor = makeEditor(consumer)
    const base = editor.authoredDocument
    const rows = previewLibraryResources(base, a.pkg.id, b.pkg.id, 'text', undefined, b.pkg)
    expect(rows).toHaveLength(1)
    expect(rows[0].problem).toBe('incompatible')
    expect(rows[0].to).toBeUndefined()
    expect(replaceLibraryInstances(editor, base, a.pkg.id, b.pkg.id, rows, undefined, true, b.pkg)).toBe(false)
    expect(replaceSingleLibraryWithPackage(editor, base, a.pkg.id, b.pkg)).toBe(false)
    expect(editor.authoredDocument.nodes[txt.id].fontSize).toBe(28)
    expect(editor.authoredDocument.nodes[txt.id].sketchTextStyleOverridden).toBe(true)
  })
})

// ============================================================================
// Issue #7066 — Sketch Library Updates (sketch-library-updates.ts)
// ============================================================================

describe('#7066 Sketch Library Updates (rasterAssets restore, non-color vars, changed color preview)', () => {
  test('unchecking image-bearing template/component restores rasterAssets & nodeMetadata; detects non-color vars & previews new color', async () => {
    const libId = uid()
    const rasterKeyTemplate = `${RASTER_REF}11111111-1111-4111-8111-111111111111`
    const rasterKeyComp = `${RASTER_REF}22222222-2222-4222-8222-222222222222`

    const v1 = blank('DesignLib')
    v1.id = libId
    v1.schemaVersion = 38
    v1.designSystem = emptySystem()
    v1.designSystem.rasterAssets = {
      [rasterKeyTemplate]: OPAQUE_PNG,
      [rasterKeyComp]: OPAQUE_PNG,
    }
    v1.designSystem.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
    v1.designSystem.activeModes.theme = 'Default'
    v1.designSystem.variables.primary = {
      name: 'Brand/Primary',
      collection: 'theme',
      kind: 'color',
      values: { Default: '#2563eb' },
    }
    v1.designSystem.variables.spaceMd = {
      name: 'Space/Md',
      collection: 'theme',
      kind: 'number',
      values: { Default: 16 },
    }
    v1.designSystem.styles.grid12 = {
      kind: 'grid',
      name: 'Grid/12',
      value: [{ kind: 'columns', count: 12, gutter: 16, margin: 24, alignment: 'stretch', color: '#ff0000', visible: true }],
    }

    const compA = node('frame', 0, 0, 80, 40)
    compA.name = 'CompA'
    compA.fills = [paint('#2563eb')]
    compA.component = { variants: {}, properties: {} }

    const imgComp = node('frame', 100, 0, 80, 40)
    imgComp.name = 'ImgComp'
    imgComp.fills = [{ ...paint('#ffffff', 'image'), image: rasterKeyComp, fit: 'cover' }]
    imgComp.component = { variants: {}, properties: {} }

    const pageTemplate = node('frame', 200, 0, 120, 80)
    pageTemplate.name = 'PageTemplate'
    pageTemplate.sketchTemplate = true
    pageTemplate.fills = [{ ...paint('#ffffff', 'image'), image: rasterKeyTemplate, fit: 'cover' }]
    setSketchNodeBinding(v1, pageTemplate, 'sketchSourceGroup', 'true')

    v1.nodes = { [compA.id]: compA, [imgComp.id]: imgComp, [pageTemplate.id]: pageTemplate }
    v1.pages[0].children = [compA.id, imgComp.id, pageTemplate.id]
    stampKeys(v1, compA.id)
    stampKeys(v1, imgComp.id)
    const pkgV1 = await publishLibrary(v1, 1, true)

    // v2 modifies everything and removes embedded rasterAssets
    const v2 = structuredClone(v1)
    v2.nodes[compA.id].fills = [paint('#ef4444')]
    v2.nodes[imgComp.id].fills = [paint('#10b981')]
    v2.nodes[pageTemplate.id].fills = [paint('#f97316')]
    delete v2.designSystem!.rasterAssets
    v2.designSystem!.variables.primary.values.Default = '#ef4444'
    v2.designSystem!.variables.spaceMd.values.Default = 24
    v2.designSystem!.styles.grid12.value = [
      { kind: 'columns', count: 8, gutter: 12, margin: 16, alignment: 'stretch', color: '#00ff00', visible: true },
    ]
    const pkgV2 = await publishLibrary(v2, 2, true)

    const changes = sketchLibraryChanges(pkgV1.document, pkgV2.document)
    const numVarChange = changes.find(c => c.kind === 'variable' && c.id === 'spaceMd')
    expect(numVarChange).toBeDefined()
    expect(numVarChange?.status).toBe('changed')
    expect(numVarChange?.variableKind).toBe('number')

    const gridStyleChange = changes.find(c => c.kind === 'style' && c.id === 'grid12')
    expect(gridStyleChange).toBeDefined()
    expect(gridStyleChange?.status).toBe('changed')

    const colorVarChange = changes.find(c => c.kind === 'variable' && c.id === 'primary')
    expect(colorVarChange?.color).toBe('#ef4444')
    expect(colorVarChange?.beforeColor).toBe('#2563eb')
    expect(colorVarChange?.afterColor).toBe('#ef4444')

    // Partial update: check ONLY CompA, leaving PageTemplate and ImgComp unchecked (retaining v1 fd-raster assets).
    const compAChange = changes.find(c => c.name === 'CompA')!
    const partialPkg = await buildSketchLibraryUpdatePackage(pkgV1.document, pkgV2, new Set([compAChange.key]))
    expect(partialPkg.document.nodes[compA.id].fills[0].color).toBe('#ef4444')
    expect(partialPkg.document.nodes[pageTemplate.id].fills[0].image).toBe(rasterKeyTemplate)
    expect(partialPkg.document.nodes[imgComp.id].fills[0].image).toBe(rasterKeyComp)
    expect(partialPkg.document.designSystem?.rasterAssets?.[rasterKeyTemplate]).toBe(OPAQUE_PNG)
    expect(partialPkg.document.designSystem?.rasterAssets?.[rasterKeyComp]).toBe(OPAQUE_PNG)
    expect(readSketchNodeBinding(partialPkg.document, partialPkg.document.nodes[pageTemplate.id], 'sketchSourceGroup')).toBe('true')
    expect(() => validateDocument(partialPkg.document)).not.toThrow()
  })
})

// ============================================================================
// Issue #7065 — Sketch Find & Replace Color (sketch-find-color.ts)
// ============================================================================

describe('#7065 Sketch Find & Replace Color (pure fill styles, overridden styles, variable preserveOpacity)', () => {
  test('replaces independent borders/shadows on pure-fill styled layers and overridden Sketch layer/text styles while protecting full styles', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('FindColorStyles')
    doc.schemaVersion = 26
    doc.designSystem = emptySystem()
    doc.designSystem.styles.pureWhite = {
      kind: 'paint',
      name: 'Fill/White',
      value: [paint('#ffffff')],
    }
    doc.designSystem.styles.fullRedStyle = {
      kind: 'paint',
      name: 'Layer/FullRed',
      value: [paint('#ffffff')],
      strokes: [stroke('#ff0000', 2)],
      effects: [{ ...effect('shadow'), color: '#ff0000', radius: 8 }],
    }
    doc.designSystem.styles.bodyText = {
      kind: 'text',
      name: 'Text/Body',
      value: { fontSize: 16, color: '#ff0000' },
    }

    const pureStyled = node('rectangle', 0, 0, 80, 80)
    pureStyled.fills = [paint('#ffffff')]
    pureStyled.styleRefs = { fills: 'pureWhite' }
    pureStyled.strokes = [stroke('#ff0000', 3)]
    pureStyled.effects = [{ ...effect('shadow'), color: '#ff0000', radius: 6 }]

    const overriddenLayer = node('rectangle', 100, 0, 80, 80)
    overriddenLayer.fills = [paint('#ff0000')]
    overriddenLayer.styleRefs = { fills: 'fullRedStyle' }
    overriddenLayer.sketchLayerStyleOverridden = true

    const fullProtected = node('rectangle', 200, 0, 80, 80)
    fullProtected.fills = [paint('#ffffff')]
    fullProtected.styleRefs = { fills: 'fullRedStyle' }
    fullProtected.strokes = [stroke('#ff0000', 2)]
    fullProtected.effects = [{ ...effect('shadow'), color: '#ff0000', radius: 8 }]

    const overriddenText = node('text', 0, 100, 120, 30)
    overriddenText.text = 'Hello'
    overriddenText.styleRefs = { textStyle: 'bodyText' }
    overriddenText.sketchTextStyleOverridden = true
    overriddenText.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]

    const protectedText = node('text', 140, 100, 120, 30)
    protectedText.text = 'World'
    protectedText.styleRefs = { textStyle: 'bodyText' }
    protectedText.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]

    doc.nodes = Object.fromEntries(
      [pureStyled, overriddenLayer, fullProtected, overriddenText, protectedText].map(n => [n.id, n]),
    )
    doc.pages[0].children = [pureStyled.id, overriddenLayer.id, fullProtected.id, overriddenText.id, protectedText.id]

    const opts: FindColorOptions = {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#22c55e', opacity: 1 },
      allOpacities: true,
      preserveOpacity: true,
    }
    const plan = colorPlan(doc, opts)
    const matchedKeys = plan.changes.map(c => `${c.id}:${c.path}`)
    expect(matchedKeys).toContain(`${pureStyled.id}:strokes.0.paint.color`)
    expect(matchedKeys).toContain(`${pureStyled.id}:effects.0.color`)
    expect(matchedKeys).toContain(`${overriddenLayer.id}:fills.0.color`)
    expect(matchedKeys).toContain(`${overriddenText.id}:textRuns.0.color`)
    expect(matchedKeys).not.toContain(`${fullProtected.id}:strokes.0.paint.color`)
    expect(matchedKeys).not.toContain(`${fullProtected.id}:effects.0.color`)
    expect(matchedKeys).not.toContain(`${protectedText.id}:textRuns.0.color`)
    expect(plan.skipped).toBe(3)

    const editor = makeEditor(doc)
    expect(replaceDocumentColors(editor, editor.state.doc, opts)).toBe(true)
    const after = editor.state.doc
    expect(after.nodes[pureStyled.id].strokes[0].paint.color).toBe('#22c55e')
    expect(after.nodes[pureStyled.id].effects[0].color).toBe('#22c55e')
    expect(after.nodes[pureStyled.id].styleRefs?.fills).toBe('pureWhite')
    expect(after.nodes[overriddenLayer.id].fills[0].color).toBe('#22c55e')
    expect(after.nodes[overriddenText.id].textRuns?.[0]?.color).toBe('#22c55e')
    expect(after.nodes[fullProtected.id].strokes[0].paint.color).toBe('#ff0000')
    expect(after.nodes[protectedText.id].textRuns?.[0]?.color).toBe('#ff0000')
  })

  test('skips slots without independent opacity channel when preserveOpacity is true with an opaque color variable', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('FindColorVarOpacity')
    doc.schemaVersion = 5
    doc.designSystem = emptySystem()
    doc.designSystem.collections.brand = { name: 'Brand', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.brand = 'Default'
    doc.designSystem.variables.teal = {
      name: 'Teal',
      collection: 'brand',
      kind: 'color',
      values: { Default: '#14b8a6' },
    }
    doc.designSystem.variables.halfTeal = {
      name: 'HalfTeal',
      collection: 'brand',
      kind: 'color',
      values: { Default: 'color(srgb 0.0784313725490196 0.7215686274509804 0.6509803921568628 / 0.5)' },
    }

    const gradNode = node('rectangle', 0, 0, 100, 100)
    gradNode.fills = [{
      ...paint('#ffffff'),
      kind: 'linear',
      stops: [
        { offset: 0, color: 'color(srgb 1 0 0 / 0.5)' },
        { offset: 1, color: '#000000' },
      ],
    }]
    const glassNode = node('rectangle', 120, 0, 100, 100)
    const glassFx = effect('glass')
    glassFx.glass = {
      ...glassFx.glass!,
      material: 'tinted',
      tintColor: 'color(srgb 1 0 0 / 0.35)',
    }
    glassFx.color = 'color(srgb 1 0 0 / 0.35)'
    glassNode.effects = [glassFx]

    const solidNode = node('rectangle', 240, 0, 100, 100)
    solidNode.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]

    doc.nodes = { [gradNode.id]: gradNode, [glassNode.id]: glassNode, [solidNode.id]: solidNode }
    doc.pages[0].children = [gradNode.id, glassNode.id, solidNode.id]

    const opts: FindColorOptions = {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#14b8a6', opacity: 1, variable: 'teal' },
      allOpacities: true,
      preserveOpacity: true,
    }
    const plan = colorPlan(doc, opts)
    // Only the solid fill (which has an independent opacity channel) is eligible; gradient stop & glass tint skip cleanly.
    expect(plan.changes.map(c => `${c.id}:${c.path}`)).toEqual([`${solidNode.id}:fills.0.color`])
    expect(plan.skipped).toBe(2)

    const editor = makeEditor(doc)
    expect(replaceDocumentColors(editor, editor.state.doc, opts)).toBe(true)
    const after = editor.state.doc
    expect(after.nodes[solidNode.id].fills[0].color).toBe('#14b8a6')
    expect(after.nodes[solidNode.id].fills[0].opacity).toBeCloseTo(0.5, 5)
    expect(after.nodes[solidNode.id].bindings?.['fills.0.color']).toBe('teal')
    // Translucent gradient stop and glass tint were NOT silently turned opaque!
    expect(after.nodes[gradNode.id].fills[0].stops[0].color).toBe('color(srgb 1 0 0 / 0.5)')
    expect(after.nodes[glassNode.id].effects[0].glass?.tintColor).toBe('color(srgb 1 0 0 / 0.35)')

    // Matching-alpha variable (0.5) CAN bind onto the 0.5 gradient stop with preserveOpacity: true!
    const exactAlphaPlan = colorPlan(after, {
      find: { color: '#ff0000', opacity: 0.5 },
      replace: {
        color: 'color(srgb 0.0784313725490196 0.7215686274509804 0.6509803921568628 / 0.5)',
        opacity: 1,
        variable: 'halfTeal',
      },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(exactAlphaPlan.changes.map(c => `${c.id}:${c.path}`)).toEqual([`${gradNode.id}:fills.0.stops.0.color`])
  })
})

test('#7673 sizing variables follow their fields to the mask group',()=>{
  interfacePreference.set({ uiMode:'sketch' })
  const doc=blank('Sizing mask'),img=node('rectangle',0,0,80,60)
  doc.schemaVersion=42
  doc.designSystem=emptySystem()
  doc.designSystem.collections.c={ name:'Layout',modes:['Light'],defaultMode:'Light' }
  doc.designSystem.variables.min={name:'Minimum',kind:'number',collection:'c',values:{Light:16}}
  img.fills=[{...paint('#ffffff','image'),image:OPAQUE_JPEG,fit:'cover'}]
  img.sizing={...defaultSizing(),minWidth:16}
  img.bindings={'sizing.minWidth':'min'}
  doc.nodes[img.id]=img
  doc.pages[0].children=[img.id]
  const editor=makeEditor(doc)
  editor.select([img.id])
  expect(applyMaskImage(editor)).toBe(true)
  const next=editor.authoredDocument
  expect(next.nodes[img.id].bindings?.['sizing.minWidth']).toBeUndefined()
  expect(next.nodes[next.pages[0].children[0]].bindings?.['sizing.minWidth']).toBe('min')
  validateDocument(next)
})
