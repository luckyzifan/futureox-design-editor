// Real Rust WASM regression suite covering Round-19 P1 issues:
// #7448 (sketch-paint-commands & sketch-shared-style)
// #7447 (vector-multi-edit)
// #7446 (sketch-image-commands & sketch-mask-actions)
// #7445 (sketch-flatten-bitmap)
// #7444 (editor-geometry-actions, flatten-command, outline-command, node-replacement-refs)
// #7443 (layout-suggestions & automation/layout-suggestions)
// #7430 (vector-eraser & vector-split-paths)

import { afterEach, describe, expect, test } from 'vitest'
import { createEditorDesignAutomation } from './automation'
import { sampleTrackPose, type AnimationClip } from './animation'
import { assignSlot, declareSlot } from './component-slots'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { applyGeometry, flattenSelection } from './editor-geometry-actions'
import { apply, worldMatrix } from './geometry'
import { geometry_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import { applyLayoutSuggestion, previewLayoutSuggestion } from './layout-suggestions'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Network,
  type Paint,
  type Point,
} from './model'
import { encodePngDataUri } from './png-rgba'
import { canFlattenSelectionToBitmap, canSketchConvertToOutlines, flattenSelectionToBitmap, sketchConvertToOutlines } from './sketch-flatten-bitmap'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  canReplaceImageLayer,
  replaceImageLayerSource,
  trimImageTransparency,
} from './sketch-image-commands'
import { applyMaskImage, canApplyMaskImage } from './sketch-mask-actions'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { selectedPaintSwap, swapSelectionPaints, toggleSketchPaintVisibility } from './sketch-paint-commands'
import { editAssetStyles, isSketchTextStyleOverridden, type Typography } from './sketch-shared-style'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'
import { applyEraserEdits, createEraserPlanCache, planVectorEraser } from './vector-eraser'
import {
  applySketchAnchorMode,
  collectVectorEditTargets,
  deleteSelectedVectorVertices,
  enterVectorEditForSelection,
  nudgeSelectedVectorVertices,
  retractSelectedVectorHandle,
  vectorOverlayEntries,
  vectorVertexKey,
} from './vector-multi-edit'
import { isFigmaVectorOperationNode } from './vector-split-paths'

const editors: Editor[] = []
const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')

class RealWasmExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  private terminated = false

  postMessage(request: { id: number; document?: string; options?: KernelOptions }) {
    queueMicrotask(() => {
      if (this.terminated || !request.options) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion')
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        })).slice()
        this.onmessage?.({
          data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' },
        })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }

  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

function installRealWasmWorker() {
  Object.defineProperty(globalThis, 'Worker', { value: RealWasmExportWorker, configurable: true, writable: true })
}

function trackEditor(doc: DesignDocument, options?: { readOnly?: boolean }): Editor {
  validateDocument(doc)
  const editor = new Editor(doc)
  if (options?.readOnly) {
    editor.setMutationRestriction('Read-only document', 'file-readonly')
  }
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker)
  else delete (globalThis as Record<string, unknown>).Worker
})

const runGeometry = async (payload: unknown): Promise<Point[][][]> =>
  JSON.parse(geometry_json(JSON.stringify(payload))) as Point[][][]

function makePng(
  width: number,
  height: number,
  painter: (x: number, y: number) => [number, number, number, number],
): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rgba.set(painter(x, y), (y * width + x) * 4)
    }
  }
  return encodePngDataUri(width, height, rgba)
}

const noisePixel = (x: number, y: number): [number, number, number, number] => [
  (x * 37 + y * 13) & 255,
  (x * 19 + y * 53) & 255,
  (x * 71 + y * 29) & 255,
  255,
]

function imagePaint(image: string, fit: Paint['fit'] = 'stretch'): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit }
}

function squareNetwork(w = 100, h = 100): Network {
  return {
    fillRule: 'nonzero',
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: w, y: 0 },
      { id: 'v2', x: w, y: h },
      { id: 'v3', x: 0, y: h },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
  }
}

function addProtectedPages(doc: DesignDocument) {
  const sys = (doc.designSystem ??= emptySystem())
  const libPage = { id: uid(), name: 'External Library', children: [] as string[], background: '#ffffff' }
  const hiddenPage = { id: uid(), name: 'Internal Hidden', children: [] as string[], background: '#ffffff' }
  const auxPage = { id: uid(), name: 'Sketch Aux', children: [] as string[], background: '#ffffff' }
  doc.pages.push(libPage, hiddenPage, auxPage)
  sys.libraries['ext-lib'] = {
    name: 'ExtLib',
    version: 1,
    digest: 'd'.repeat(64),
    pageId: libPage.id,
    componentIds: [],
    nodeMap: {},
  }
  sys.sketchContainers = {
    ...(sys.sketchContainers ?? {}),
    figDocument: { source: 'figma', internalPages: [hiddenPage.id] },
    sketchAuxiliaryPages: { [auxPage.id]: 'SymbolsAux' },
  }
  return { libPage, hiddenPage, auxPage }
}

function createComponentSlotInstance(
  editor: Editor,
  slotChild: DesignNode,
  options?: { extraNodes?: DesignNode[]; instanceOffset?: [number, number] },
) {
  const doc = editor.state.doc
  const pageId = doc.pages[0].id
  const master = node('frame', 0, 0, 300, 300)
  master.name = 'CardMaster'
  const slotBox = node('frame', 20, 20, 200, 200)
  slotBox.name = 'SlotBody'
  const internalShape = node('rectangle', 10, 10, 80, 60)
  internalShape.name = 'MasterBg'
  internalShape.fills = [paint('#3b82f6')]
  internalShape.strokes = [stroke('#000000', 2)]
  master.children = [internalShape.id, slotBox.id]

  const setupRes = editor.change('Setup slot master', draft => {
    draft.nodes[master.id] = master
    draft.nodes[internalShape.id] = internalShape
    draft.nodes[slotBox.id] = slotBox
    draft.nodes[slotChild.id] = slotChild
    for (const extra of options?.extraNodes ?? []) draft.nodes[extra.id] = extra
    const page = draft.pages.find(p => p.id === pageId)
    if (page) page.children.push(master.id, slotChild.id)
  })
  if (setupRes.status !== 'committed') throw new Error(`Setup slot master failed: ${setupRes.message}`)

  editor.select([master.id])
  editor.createComponent()
  const compId = editor.state.selection[0]
  const declRes = editor.change('Declare slot', draft => {
    declareSlot(draft, slotBox.id, 'Body', 'body')
  })
  if (declRes.status !== 'committed') throw new Error(`Declare slot failed: ${declRes.message}`)
  editor.insertComponent(compId)
  const instId = editor.state.selection[0]
  if (options?.instanceOffset) {
    const [ox, oy] = options.instanceOffset
    const moveRes = editor.change('Move slot instance', draft => {
      draft.nodes[instId].transform = [1, 0, 0, 1, ox, oy]
    })
    if (moveRes.status !== 'committed') throw new Error(`Move slot instance failed: ${moveRes.message}`)
  }
  const assignRes = editor.change('Assign slot', draft => {
    assignSlot(draft, instId, 'body', [slotChild.id])
  })
  if (assignRes.status !== 'committed') throw new Error(`Assign slot failed: ${assignRes.message}`)
  const slotHost = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instId && n.name === 'SlotBody',
  )
  const internalDerived = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instId && n.name === 'MasterBg',
  )
  return { compId, instId, slotHostId: slotHost?.id ?? '', internalDerivedId: internalDerived?.id ?? '' }
}

const LINEAR = { kind: 'linear' as const }

function attachPoseAnimation(doc: DesignDocument, target: DesignNode, clipId = 'clip-1'): AnimationClip {
  const pageId = doc.pages[0].id
  const pose0 = {
    kind: target.kind,
    transform: [...target.transform] as DesignNode['transform'],
    width: target.width,
    height: target.height,
    opacity: target.opacity,
    fills: structuredClone(target.fills),
    strokes: structuredClone(target.strokes),
    effects: structuredClone(target.effects),
    radii: [...target.radii] as DesignNode['radii'],
    smoothing: target.smoothing,
    ...(target.network ? { network: structuredClone(target.network) } : {}),
  }
  const pose1 = structuredClone(pose0)
  pose1.transform = [
    pose0.transform[0],
    pose0.transform[1],
    pose0.transform[2],
    pose0.transform[3],
    pose0.transform[4] + 50,
    pose0.transform[5] + 30,
  ]
  const clip: AnimationClip = {
    id: clipId,
    name: 'Anim',
    pageId,
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks: [
      {
        nodeId: target.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, easing: LINEAR, value: pose0 },
          { timeMs: 1000, easing: LINEAR, value: pose1 },
        ],
        properties: {
          position: [
            { timeMs: 0, easing: LINEAR, value: { x: pose0.transform[4], y: pose0.transform[5] } },
            { timeMs: 1000, easing: LINEAR, value: { x: pose1.transform[4], y: pose1.transform[5] } },
          ],
          size: [
            { timeMs: 0, easing: LINEAR, value: { width: target.width, height: target.height } },
            { timeMs: 1000, easing: LINEAR, value: { width: target.width, height: target.height } },
          ],
        },
      },
    ],
  }
  doc.animations = [...(doc.animations ?? []), clip]
  if (doc.schemaVersion < 14) doc.schemaVersion = 14
  return clip
}

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7448 — Sketch paint commands & shared styles
// ═══════════════════════════════════════════════════════════════════════════
describe('#7448 sketch-paint-commands & sketch-shared-style', () => {
  test('blocks swapSelectionPaints and toggleSketchPaintVisibility on protected pages, disabled-override instances, and mixed locked selections', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7448')
    doc.schemaVersion = 38
    const { libPage } = addProtectedPages(doc)

    const libRect = node('rectangle', 0, 0, 80, 80)
    libRect.fills = [paint('#ff0000')]
    libRect.strokes = [stroke('#00ff00', 2)]
    doc.nodes[libRect.id] = libRect
    libPage.children.push(libRect.id)

    const lockedRect = node('rectangle', 0, 0, 80, 80)
    lockedRect.locked = true
    lockedRect.fills = [paint('#111111')]
    lockedRect.strokes = [stroke('#222222', 2)]
    const openRect = node('rectangle', 100, 0, 80, 80)
    openRect.fills = [paint('#333333')]
    openRect.strokes = [stroke('#444444', 2)]
    doc.nodes[lockedRect.id] = lockedRect
    doc.nodes[openRect.id] = openRect
    doc.pages[0].children.push(lockedRect.id, openRect.id)

    const editor = trackEditor(doc)

    // 1. External read-only library page
    editor.set({ page: libPage.id })
    editor.select([libRect.id])
    expect(selectedPaintSwap(editor)).toBeNull()
    swapSelectionPaints(editor, 'rejected')
    expect(editor.state.doc.nodes[libRect.id].fills[0].color).toBe('#ff0000')
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[libRect.id].fills[0].visible).toBe(true)
    toggleSketchPaintVisibility(editor, 'strokes')
    expect(editor.state.doc.nodes[libRect.id].strokes[0].visible).toBe(true)

    // 2. Mixed locked + unlocked selection atomic rejection on F / B
    editor.set({ page: doc.pages[0].id })
    editor.select([lockedRect.id, openRect.id])
    expect(editor.selectionSplitsLocked()).toBe(true)
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[lockedRect.id].fills[0].visible).toBe(true)
    expect(editor.state.doc.nodes[openRect.id].fills[0].visible).toBe(true)
    toggleSketchPaintVisibility(editor, 'strokes')
    expect(editor.state.doc.nodes[lockedRect.id].strokes[0].visible).toBe(true)
    expect(editor.state.doc.nodes[openRect.id].strokes[0].visible).toBe(true)

    // 3. Symbol instance child with sketchAllowsOverrides: 'false' / allowsOverrides: false
    const dummy = node('rectangle', 0, 0, 20, 20)
    const { compId, internalDerivedId } = createComponentSlotInstance(editor, dummy)
    editor.change('disable overrides via sketchAllowsOverrides', draft => {
      setSketchNodeBinding(draft, draft.nodes[compId], 'sketchAllowsOverrides', 'false')
    })
    editor.select([internalDerivedId])
    expect(selectedPaintSwap(editor)).toBeNull()
    swapSelectionPaints(editor, 'rejected')
    expect(editor.state.doc.nodes[internalDerivedId].fills[0].color).toBe('#3b82f6')
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[internalDerivedId].fills[0].visible).toBe(true)
    editor.change('disable overrides via sketchLayerFlags', draft => {
      const bindings = draft.nodes[compId].bindings
      if (bindings) delete bindings.sketchAllowsOverrides
      setSketchNodeBinding(draft, draft.nodes[compId], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
    })
    expect(selectedPaintSwap(editor)).toBeNull()
    toggleSketchPaintVisibility(editor, 'strokes')
    expect(editor.state.doc.nodes[internalDerivedId].strokes[0].visible).toBe(true)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('isSketchTextStyleOverridden detects textRuns and fill opacity/visibility; editAssetStyles preserves opacity/visibility override and clears stale strokeWeights', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7448-styles')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    const textStyleId = 'ts-main'
    const layerStyleId = 'ls-main'

    sys.styles[textStyleId] = {
      name: 'Body',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 16, color: '#111111' } satisfies Typography,
    }
    sys.styles[layerStyleId] = {
      name: 'Bordered',
      kind: 'paint',
      value: [paint('#ffffff')],
      strokes: [stroke('#000000', 2)],
      effects: [],
    }

    const txtRun = node('text', 0, 0, 200, 40)
    txtRun.text = 'Hello World'
    txtRun.fontSize = 16
    txtRun.textStyle = defaultTextStyle()
    txtRun.fills = [paint('#111111')]
    txtRun.textRuns = [{ start: 0, end: 5, weight: 700, color: '#dc2626' }]
    txtRun.styleRefs = { textStyle: textStyleId }

    const txtOpacity = node('text', 0, 60, 200, 40)
    txtOpacity.text = 'Faded Text'
    txtOpacity.fontSize = 16
    txtOpacity.textStyle = defaultTextStyle()
    txtOpacity.fills = [paint('#111111')]
    txtOpacity.styleRefs = { textStyle: textStyleId }

    const txtHidden = node('text', 0, 120, 200, 40)
    txtHidden.text = 'Hidden Fill Text'
    txtHidden.fontSize = 16
    txtHidden.textStyle = defaultTextStyle()
    txtHidden.fills = [paint('#111111')]
    txtHidden.styleRefs = { textStyle: textStyleId }

    const txtClean = node('text', 0, 180, 200, 40)
    txtClean.text = 'Clean Text'
    txtClean.fontSize = 16
    txtClean.textStyle = defaultTextStyle()
    txtClean.fills = [paint('#111111')]
    txtClean.styleRefs = { textStyle: textStyleId }

    const styledRect = node('rectangle', 250, 0, 100, 80)
    styledRect.fills = [paint('#ffffff')]
    styledRect.strokes = [stroke('#000000', 2)]
    styledRect.strokeWeights = [2, 2, 2, 2]
    styledRect.styleRefs = { fills: layerStyleId }

    doc.nodes[txtRun.id] = txtRun
    doc.nodes[txtOpacity.id] = txtOpacity
    doc.nodes[txtHidden.id] = txtHidden
    doc.nodes[txtClean.id] = txtClean
    doc.nodes[styledRect.id] = styledRect
    doc.pages[0].children.push(txtRun.id, txtOpacity.id, txtHidden.id, txtClean.id, styledRect.id)

    const editor = trackEditor(doc)
    // Mutate fill opacity/visibility locally without setting sketchTextStyleOverridden (live-editor local-edit path)
    editor.change('local fill opacity/visibility edits', draft => {
      draft.nodes[txtOpacity.id].fills[0].opacity = 0.25
      draft.nodes[txtHidden.id].fills[0].visible = false
    })
    expect(editor.state.doc.nodes[txtOpacity.id].fills[0].opacity).toBeCloseTo(0.25, 6)
    expect(editor.state.doc.nodes[txtHidden.id].fills[0].visible).toBe(false)
    expect(editor.state.doc.nodes[txtOpacity.id].sketchTextStyleOverridden).toBeUndefined()
    expect(isSketchTextStyleOverridden(editor.state.doc, editor.state.doc.nodes[txtRun.id])).toBe(true)
    expect(isSketchTextStyleOverridden(editor.state.doc, editor.state.doc.nodes[txtOpacity.id])).toBe(true)
    expect(isSketchTextStyleOverridden(editor.state.doc, editor.state.doc.nodes[txtHidden.id])).toBe(true)
    expect(isSketchTextStyleOverridden(editor.state.doc, editor.state.doc.nodes[txtClean.id])).toBe(false)

    // Edit text style color -> clean text updates, opacity/hidden-fill text keeps overrides, run override stays red/bold
    expect(
      editAssetStyles(editor, editor.authoredDocument, [textStyleId], style => {
        Object.assign(style.value as Typography, { color: '#059669' })
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[txtClean.id].fills[0].color).toBe('#059669')
    expect(editor.state.doc.nodes[txtOpacity.id].fills[0].opacity).toBeCloseTo(0.25, 6)
    expect(editor.state.doc.nodes[txtOpacity.id].fills[0].color).toBe('#111111')
    expect(editor.state.doc.nodes[txtHidden.id].fills[0].visible).toBe(false)
    expect(editor.state.doc.nodes[txtHidden.id].fills[0].color).toBe('#111111')
    expect(editor.state.doc.nodes[txtRun.id].textRuns?.[0]).toMatchObject({ weight: 700, color: '#dc2626' })

    // Clear strokes on shared layer style -> linked rect loses stale strokeWeights
    expect(
      editAssetStyles(editor, editor.authoredDocument, [layerStyleId], style => {
        style.strokes = []
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[styledRect.id].strokes).toHaveLength(0)
    expect(editor.state.doc.nodes[styledRect.id].strokeWeights).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7447 — Vector multi-edit
// ═══════════════════════════════════════════════════════════════════════════
describe('#7447 vector-multi-edit', () => {
  test('blocks protected library pages and instanceOrigin vertices, renormalizes bounds for network and cornerSource, and prunes slice refs on deletion', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('7447')
    doc.schemaVersion = 38
    const { libPage } = addProtectedPages(doc)

    const libVec = node('vector', 0, 0, 100, 100)
    libVec.network = squareNetwork(100, 100)
    doc.nodes[libVec.id] = libVec
    libPage.children.push(libVec.id)

    const mainVec = node('vector', 50, 50, 100, 100)
    mainVec.network = squareNetwork(100, 100)
    mainVec.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    doc.nodes[mainVec.id] = mainVec
    attachPoseAnimation(doc, mainVec, 'clip-main-vec')

    const cornerVec = node('vector', 250, 50, 100, 100)
    cornerVec.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [],
      cornerSource: {
        network: squareNetwork(100, 100),
        radii: [8, 8, 8, 8],
        smoothing: 0,
        scale: [1, 1],
      },
    }
    doc.nodes[cornerVec.id] = cornerVec

    const vDel = node('vector', 0, 220, 60, 60)
    vDel.network = squareNetwork(60, 60)
    const vKeep = node('vector', 100, 220, 60, 60)
    vKeep.network = squareNetwork(60, 60)
    const slice = node('slice', 0, 220, 200, 80)
    doc.nodes[vDel.id] = vDel
    doc.nodes[vKeep.id] = vKeep
    doc.nodes[slice.id] = slice
    setSliceLayerMode(doc, slice, 2, [vDel.id, vKeep.id])

    // Component master with vector leaf for instanceOrigin test
    const master = node('frame', 400, 0, 120, 120)
    const masterVec = node('vector', 10, 10, 80, 80)
    masterVec.network = squareNetwork(80, 80)
    master.children = [masterVec.id]
    doc.nodes[master.id] = master
    doc.nodes[masterVec.id] = masterVec

    doc.pages[0].children.push(mainVec.id, cornerVec.id, vDel.id, vKeep.id, slice.id, master.id)

    const editor = trackEditor(doc)

    // 1. Protected external library page rejected
    editor.set({ page: libPage.id })
    editor.select([libVec.id])
    expect(collectVectorEditTargets(editor.state.doc, [libVec.id], editor.parentMap())).toEqual([])
    expect(vectorOverlayEntries(editor.state.doc, [libVec.id], new Set([libVec.id]), false)).toEqual([])
    expect(enterVectorEditForSelection(editor)).toBe(false)
    editor.set({ tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
    nudgeSelectedVectorVertices(editor, 25, 15, false)
    expect(editor.state.doc.nodes[libVec.id].network?.vertices.find(v => v.id === 'v1')).toMatchObject({ x: 100, y: 0 })
    deleteSelectedVectorVertices(editor, 'figma', () => {})
    expect(editor.state.doc.nodes[libVec.id].network?.vertices).toHaveLength(4)

    // 2. Instance internal derived vector leaf cannot be nudged or deleted
    editor.set({ page: doc.pages[0].id })
    editor.select([master.id])
    editor.createComponent()
    const compId = editor.state.selection[0]
    editor.insertComponent(compId)
    const instId = editor.state.selection[0]
    const instLeaf = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'vector',
    )
    expect(instLeaf).toBeDefined()
    if (!instLeaf) return
    editor.select([instLeaf.id])
    editor.set({ tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
    nudgeSelectedVectorVertices(editor, 20, 20, false)
    expect(editor.state.doc.nodes[instLeaf.id].network?.vertices.find(v => v.id === 'v1')).toMatchObject({ x: 80, y: 0 })
    deleteSelectedVectorVertices(editor, 'figma', () => {})
    expect(editor.state.doc.nodes[instLeaf.id].network?.vertices).toHaveLength(4)
    applySketchAnchorMode(editor, ['v1'], 'mirrored', instLeaf.id, false)
    expect(editor.state.doc.nodes[instLeaf.id].network?.curveModes).toBeUndefined()
    editor.set({ editingHandle: { nodeId: instLeaf.id, edgeId: 'e0', control: 'c1' } })
    expect(retractSelectedVectorHandle(editor)).toBe(false)

    // 3. Out-of-bounds nudge renormalizes plain network AND cornerSource width/height/transform
    editor.select([mainVec.id])
    editor.set({ tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
    nudgeSelectedVectorVertices(editor, 50, -40, false)
    const movedMain = editor.state.doc.nodes[mainVec.id]
    expect(movedMain.transform).toEqual([1, 0, 0, 1, 50, 10])
    expect(movedMain.width).toBeCloseTo(150, 6)
    expect(movedMain.height).toBeCloseTo(140, 6)
    expect(movedMain.network?.vertices.every(v => v.x >= -1e-6 && v.y >= -1e-6)).toBe(true)
    const v1World = apply(worldMatrix(editor.state.doc, mainVec.id), movedMain.network!.vertices.find(v => v.id === 'v1')!)
    expect(v1World).toEqual({ x: 200, y: 10 })
    const mainTrack = editor.state.doc.animations?.find(c => c.id === 'clip-main-vec')?.tracks.find(t => t.nodeId === mainVec.id)
    expect(mainTrack?.keyframes[0].value.width).toBeCloseTo(150, 6)
    expect(mainTrack?.keyframes[0].value.height).toBeCloseTo(140, 6)
    expect(mainTrack?.keyframes[0].value.transform[5]).toBeCloseTo(10, 6)

    editor.select([cornerVec.id])
    editor.set({ tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
    nudgeSelectedVectorVertices(editor, 50, -40, false)
    const movedCorner = editor.state.doc.nodes[cornerVec.id]
    expect(movedCorner.transform).toEqual([1, 0, 0, 1, 250, 10])
    expect(movedCorner.width).toBeCloseTo(150, 6)
    expect(movedCorner.height).toBeCloseTo(140, 6)
    const csVerts = movedCorner.vectorGeometry?.cornerSource?.network.vertices ?? []
    expect(csVerts.every(v => v.x >= -1e-6 && v.y >= -1e-6)).toBe(true)
    expect(movedCorner.vectorGeometry?.cornerSource?.radii).toEqual([8, 8, 8, 8])

    // 4. Multi-select delete of vDel cleans Sketch slice sketchExportIncludedLayerIds
    editor.select([vDel.id, vKeep.id])
    editor.set({
      tool: 'vector',
      editingVertex: vectorVertexKey(vDel.id, 'v0'),
      editingVertices: [
        vectorVertexKey(vDel.id, 'v0'),
        vectorVertexKey(vDel.id, 'v1'),
        vectorVertexKey(vDel.id, 'v2'),
        vectorVertexKey(vDel.id, 'v3'),
      ],
    })
    deleteSelectedVectorVertices(editor, 'figma', () => {})
    expect(editor.state.doc.nodes[vDel.id]).toBeUndefined()
    expect(editor.state.doc.nodes[vKeep.id]).toBeDefined()
    expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([vKeep.id])
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7446 — Sketch image commands & mask actions
// ═══════════════════════════════════════════════════════════════════════════
describe('#7446 sketch-image-commands & sketch-mask-actions', () => {
  test('Reduce File Size skips protected library pages, locked layers, and shared fd-raster assets used by locked/protected layers', async () => {
    const bigLib = makePng(200, 200, (x, y) => [(x * 7) & 255, (y * 11) & 255, 100, 255])
    const bigLocked = makePng(200, 200, (x, y) => [(x * 13) & 255, 80, (y * 5) & 255, 255])
    const bigShared = makePng(200, 200, (x, y) => [50, (x * 17) & 255, (y * 19) & 255, 255])
    const bigOpen = makePng(200, 200, noisePixel)
    const sharedKey = 'fd-raster:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

    const doc = blank('7446-reduce')
    doc.schemaVersion = 28
    const { libPage } = addProtectedPages(doc)
    doc.designSystem!.rasterAssets = { [sharedKey]: bigShared }

    const libImg = node('rectangle', 0, 0, 20, 20)
    libImg.fills = [imagePaint(bigLib)]
    doc.nodes[libImg.id] = libImg
    libPage.children.push(libImg.id)

    const lockedImg = node('rectangle', 0, 0, 20, 20)
    lockedImg.locked = true
    lockedImg.fills = [imagePaint(bigLocked)]

    const lockedShared = node('rectangle', 40, 0, 20, 20)
    lockedShared.locked = true
    lockedShared.fills = [imagePaint(sharedKey)]

    const openShared = node('rectangle', 80, 0, 20, 20)
    openShared.fills = [imagePaint(sharedKey)]

    const openImg = node('rectangle', 120, 0, 20, 20)
    openImg.fills = [imagePaint(bigOpen)]

    doc.nodes[lockedImg.id] = lockedImg
    doc.nodes[lockedShared.id] = lockedShared
    doc.nodes[openShared.id] = openShared
    doc.nodes[openImg.id] = openImg
    doc.pages[0].children.push(lockedImg.id, lockedShared.id, openShared.id, openImg.id)

    const editor = trackEditor(doc)
    const plan = await analyzeImageSizeReduction(editor.state.doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0].nodeIds).toEqual([openImg.id])
    expect(plan.items.some(item => item.sourceUri === sharedKey)).toBe(false)

    expect(
      applyImageSizeReduction(editor, plan, editor.state.doc, editor.sessionGeneration, editor.state.version),
    ).toBe(true)
    expect(editor.state.doc.nodes[libImg.id].fills[0].image).toBe(bigLib)
    expect(editor.state.doc.nodes[lockedImg.id].fills[0].image).toBe(bigLocked)
    expect(editor.state.doc.designSystem?.rasterAssets?.[sharedKey]).toBe(bigShared)
    expect(editor.state.doc.nodes[openImg.id].fills[0].image).not.toBe(bigOpen)

    // replaceImageLayerSource and applyMaskImage fail closed on library page
    editor.set({ page: libPage.id })
    editor.select([libImg.id])
    expect(canReplaceImageLayer(editor)).toBe(false)
    expect(replaceImageLayerSource(editor, libImg.id, bigOpen)).toBe(false)
    expect(canApplyMaskImage(editor)).toBe(false)
    expect(applyMaskImage(editor)).toBe(false)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('trimImageTransparency rebases own animation track; applyMaskImage admits slotContents and rejects component master', async () => {
    const trimmedSrc = makePng(40, 40, (x, y) =>
      x >= 10 && x < 30 && y >= 10 && y < 30 ? [220, 40, 40, 255] : [0, 0, 0, 0],
    )
    const opaqueImg = makePng(40, 40, () => [30, 120, 220, 255])

    const doc = blank('7446-trim-mask')
    doc.schemaVersion = 38
    const imgLayer = node('rectangle', 100, 100, 40, 40)
    imgLayer.fills = [imagePaint(trimmedSrc, 'stretch')]
    doc.nodes[imgLayer.id] = imgLayer
    doc.pages[0].children.push(imgLayer.id)
    attachPoseAnimation(doc, imgLayer, 'clip-trim')

    const editor = trackEditor(doc)
    editor.select([imgLayer.id])
    const trimOutcome = await trimImageTransparency(editor)
    expect(trimOutcome.status).toBe('trimmed')
    const trimmedNode = editor.state.doc.nodes[imgLayer.id]
    expect(trimmedNode.transform).toEqual([1, 0, 0, 1, 110, 110])
    expect([trimmedNode.width, trimmedNode.height]).toEqual([20, 20])
    const track = editor.state.doc.animations?.find(c => c.id === 'clip-trim')?.tracks.find(t => t.nodeId === imgLayer.id)
    expect(track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 110, 110])
    expect([track?.keyframes[0].value.width, track?.keyframes[0].value.height]).toEqual([20, 20])
    expect(track?.properties?.position?.[0].value).toEqual({ x: 110, y: 110 })
    expect(track?.properties?.size?.[0].value).toEqual({ width: 20, height: 20 })

    // Slot user image can be masked; component master root cannot be wrapped into a Mask group
    const slotImg = node('rectangle', 250, 50, 40, 40)
    slotImg.fills = [imagePaint(opaqueImg, 'stretch')]
    const { compId, instId } = createComponentSlotInstance(editor, slotImg)
    editor.change('give master opaque image fill', draft => {
      draft.nodes[compId].fills = [imagePaint(opaqueImg, 'stretch')]
    })

    editor.select([compId])
    expect(canApplyMaskImage(editor)).toBe(false)
    expect(applyMaskImage(editor)).toBe(false)

    editor.select([slotImg.id])
    expect(canApplyMaskImage(editor)).toBe(true)
    expect(applyMaskImage(editor)).toBe(true)
    const maskGroupId = editor.state.selection[0]
    expect(editor.state.doc.nodes[maskGroupId].kind).toBe('group')
    expect(editor.state.doc.nodes[instId].instance?.slotContents?.body).toEqual([maskGroupId])
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7445 — Sketch flatten to bitmap & convert to outlines
// ═══════════════════════════════════════════════════════════════════════════
describe('#7445 sketch-flatten-bitmap', () => {
  test('blocks protected library pages, admits slotContents, rebases rotated animation keyframes, and preserves scroll/fade/flags/slice refs', async () => {
    installRealWasmWorker()
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7445')
    doc.schemaVersion = 39
    const { libPage } = addProtectedPages(doc)

    const libRect = node('rectangle', 0, 0, 80, 60)
    libRect.fills = [paint('#ef4444')]
    doc.nodes[libRect.id] = libRect
    libPage.children.push(libRect.id)

    const rad = Math.PI / 4
    const c = Math.cos(rad)
    const s = Math.sin(rad)
    const rotRect = node('rectangle', 0, 0, 100, 50)
    rotRect.transform = [c, s, -s, c, 100, 100]
    rotRect.fills = [paint('#2563eb')]
    rotRect.fixedToViewport = true
    rotRect.sketchFade = { enabled: true, radial: false, from: [0, 0], to: [1, 1], ellipse: 1, stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }] }
    rotRect.exportSettings = [{ id: 'exp-1', format: 'png', scale: 2, suffix: '@2x' }]
    setSketchNodeBinding(doc, rotRect, 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))
    doc.nodes[rotRect.id] = rotRect
    attachPoseAnimation(doc, rotRect, 'clip-rot')

    const stickyRect = node('rectangle', 250, 100, 60, 40)
    stickyRect.fills = [paint('#7c3aed')]
    stickyRect.stickyScroll = true
    doc.nodes[stickyRect.id] = stickyRect

    const slice = node('slice', 50, 80, 160, 160)
    doc.nodes[slice.id] = slice
    setSliceLayerMode(doc, slice, 2, [rotRect.id])
    doc.pages[0].children.push(rotRect.id, stickyRect.id, slice.id)

    const editor = trackEditor(doc)

    // 1. Protected library page rejected
    editor.set({ page: libPage.id })
    editor.select([libRect.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(false)
    expect(canSketchConvertToOutlines(editor)).toBe(false)
    expect(await flattenSelectionToBitmap(editor)).toBe(false)
    await sketchConvertToOutlines(editor)
    expect(editor.state.doc.nodes[libRect.id].kind).toBe('rectangle')

    // 2. Slot user layer admitted and commits cleanly inside slotContents
    editor.set({ page: doc.pages[0].id })
    const slotRect = node('rectangle', 10, 10, 40, 40)
    slotRect.fills = [paint('#10b981')]
    const { instId: slotInstId } = createComponentSlotInstance(editor, slotRect)
    editor.select([slotRect.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(true)
    expect(await flattenSelectionToBitmap(editor)).toBe(true)
    const slotBmpId = editor.state.selection[0]
    expect(editor.state.doc.nodes[slotBmpId].fills[0].kind).toBe('image')
    expect(editor.state.doc.nodes[slotInstId].instance?.slotContents?.body).toEqual([slotBmpId])

    // 3. Flattening stickyScroll layer preserves stickyScroll
    editor.select([stickyRect.id])
    expect(await flattenSelectionToBitmap(editor)).toBe(true)
    const stickyBmp = editor.state.doc.nodes[editor.state.selection[0]]
    expect(stickyBmp.stickyScroll).toBe(true)

    // 4. Flattening 45° rotated animated rect strips baked rotation from keyframes & preserves metadata/slice refs
    editor.select([rotRect.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(true)
    expect(await flattenSelectionToBitmap(editor)).toBe(true)
    const bmpId = editor.state.selection[0]
    const bmp = editor.state.doc.nodes[bmpId]
    expect(bmp.fills[0].kind).toBe('image')
    expect(bmp.transform[0]).toBeCloseTo(1, 5)
    expect(bmp.transform[1]).toBeCloseTo(0, 5)
    expect(bmp.transform[2]).toBeCloseTo(0, 5)
    expect(bmp.transform[3]).toBeCloseTo(1, 5)
    expect(bmp.fixedToViewport).toBe(true)
    expect(bmp.sketchFade?.enabled).toBe(true)
    expect(bmp.exportSettings).toHaveLength(1)
    expect(readSketchNodeBinding(editor.state.doc, bmp, 'sketchLayerFlags')).toBe(JSON.stringify({ nameIsFixed: true }))
    expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([bmpId])

    const track = editor.state.doc.animations?.find(clip => clip.id === 'clip-rot')?.tracks.find(t => t.nodeId === bmpId)
    expect(track).toBeDefined()
    if (!track) return
    const kf0 = track.keyframes[0].value
    const kf1 = track.keyframes[1].value
    // Keyframe 0 matches the axis-aligned bitmap transform (no residual 45° rotation / double rotation)
    expect(kf0.transform[0]).toBeCloseTo(1, 5)
    expect(kf0.transform[1]).toBeCloseTo(0, 5)
    expect(kf0.transform[2]).toBeCloseTo(0, 5)
    expect(kf0.transform[3]).toBeCloseTo(1, 5)
    expect(kf0.transform[4]).toBeCloseTo(bmp.transform[4], 4)
    expect(kf0.transform[5]).toBeCloseTo(bmp.transform[5], 4)
    expect(kf1.transform[4]).toBeCloseTo(bmp.transform[4] + 50, 4)
    expect(kf1.transform[5]).toBeCloseTo(bmp.transform[5] + 30, 4)
    const sampled0 = sampleTrackPose(track, 0)
    expect(sampled0.transform[0]).toBeCloseTo(1, 5)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7444 — Flatten & Outline Stroke guards, animations, metadata, refs
// ═══════════════════════════════════════════════════════════════════════════
describe('#7444 flatten & outline commands and replacement refs', () => {
  test('flattenSelection checks readOnly, mixed locks, and protected pages; both flatten and outline preserve animations, metadata, reviews, patterns, and slice refs', async () => {
    // 1. readOnly guard on flattenSelection
    {
      const roDoc = blank('7444-ro')
      const r = node('rectangle', 0, 0, 80, 60)
      roDoc.nodes[r.id] = r
      roDoc.pages[0].children.push(r.id)
      const roEditor = trackEditor(roDoc, { readOnly: true })
      roEditor.select([r.id])
      await flattenSelection({ editor: roEditor, disposed: () => false, runGeometry })
      expect(roEditor.state.doc.nodes[r.id]?.kind).toBe('rectangle')
    }

    // 2. Protected library page & mixed locked selection atomic rejection for flatten and outline
    {
      const doc = blank('7444-guards')
      doc.schemaVersion = 38
      const { libPage } = addProtectedPages(doc)
      const libRect = node('rectangle', 0, 0, 80, 60)
      libRect.strokes = [stroke('#111111', 4)]
      doc.nodes[libRect.id] = libRect
      libPage.children.push(libRect.id)

      const locked = node('rectangle', 0, 0, 60, 60)
      locked.locked = true
      locked.strokes = [stroke('#111111', 4)]
      const open = node('rectangle', 80, 0, 60, 60)
      open.strokes = [stroke('#111111', 4)]
      doc.nodes[locked.id] = locked
      doc.nodes[open.id] = open
      doc.pages[0].children.push(locked.id, open.id)

      const editor = trackEditor(doc)
      editor.set({ page: libPage.id })
      editor.select([libRect.id])
      await flattenSelection({ editor, disposed: () => false, runGeometry })
      expect(editor.state.doc.nodes[libRect.id]?.kind).toBe('rectangle')
      await applyGeometry({ editor, disposed: () => false, runGeometry }, 'outline')
      expect(editor.state.doc.nodes[libRect.id]?.kind).toBe('rectangle')

      editor.set({ page: doc.pages[0].id })
      editor.select([locked.id, open.id])
      await flattenSelection({ editor, disposed: () => false, runGeometry })
      expect(editor.state.doc.nodes[open.id]?.kind).toBe('rectangle')
      await applyGeometry({ editor, disposed: () => false, runGeometry }, 'outline')
      expect(editor.state.doc.nodes[open.id]?.kind).toBe('rectangle')
    }

    // 3. Outline stroke preserves animations, exportSettings, sketch metadata, reviews, pattern source, and slice refs
    {
      const doc = blank('7444-outline')
      doc.schemaVersion = 38
      const stroked = node('rectangle', 40, 40, 100, 60)
      stroked.fills = []
      stroked.strokes = [stroke('#ef4444', 8)]
      stroked.exportSettings = [{ id: 'exp-o', format: 'svg', scale: 2, suffix: '@2x', includeBoundingBox: true }]
      setSketchNodeBinding(doc, stroked, 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))
      setSketchNodeBinding(doc, stroked, 'sketchExportColorProfile', 'DISPLAY_P3')

      const patternHost = node('rectangle', 200, 40, 100, 100)
      patternHost.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: stroked.id }]

      const slice = node('slice', 0, 0, 300, 200)
      doc.nodes[stroked.id] = stroked
      doc.nodes[patternHost.id] = patternHost
      doc.nodes[slice.id] = slice
      setSliceLayerMode(doc, slice, 2, [stroked.id])
      doc.reviews = [{
        id: 'rev-o',
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: stroked.id,
        position: { x: 10, y: 10 },
        resolved: false,
        messages: [{ id: 'm1', author: 'A', text: 'Check stroke', createdAt: 1 }],
      }]
      doc.pages[0].children.push(stroked.id, patternHost.id, slice.id)
      attachPoseAnimation(doc, stroked, 'clip-outline')

      const editor = trackEditor(doc)
      editor.select([stroked.id])
      await applyGeometry({ editor, disposed: () => false, runGeometry }, 'outline')
      const outId = editor.state.selection[0]
      expect(outId).not.toBe(stroked.id)
      const outNode = editor.state.doc.nodes[outId]
      expect(outNode.kind).toBe('vector')
      expect(outNode.exportSettings).toEqual(stroked.exportSettings)
      expect(readSketchNodeBinding(editor.state.doc, outNode, 'sketchLayerFlags')).toBe(JSON.stringify({ nameIsFixed: true }))
      expect(readSketchNodeBinding(editor.state.doc, outNode, 'sketchExportColorProfile')).toBe('DISPLAY_P3')
      expect(editor.state.doc.animations?.[0].tracks.map(t => t.nodeId)).toEqual([outId])
      expect(editor.state.doc.reviews?.[0].nodeId).toBe(outId)
      expect(editor.state.doc.nodes[patternHost.id].fills[0].sourceNodeId).toBe(outId)
      expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([outId])
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    }

    // 4. Flatten preserves exportSettings, sketch metadata, reviews, pattern source, and slice refs
    {
      const doc = blank('7444-flatten')
      doc.schemaVersion = 38
      const rect = node('rectangle', 20, 20, 80, 50)
      rect.fills = [paint('#3b82f6')]
      rect.exportSettings = [{ id: 'exp-f', format: 'svg', scale: 2, suffix: '@2x', includeBoundingBox: true }]
      setSketchNodeBinding(doc, rect, 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))
      setSketchNodeBinding(doc, rect, 'sketchExportColorProfile', 'DISPLAY_P3')

      const patternHost = node('rectangle', 150, 20, 80, 80)
      patternHost.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: rect.id }]
      const slice = node('slice', 0, 0, 200, 150)
      doc.nodes[rect.id] = rect
      doc.nodes[patternHost.id] = patternHost
      doc.nodes[slice.id] = slice
      setSliceLayerMode(doc, slice, 2, [rect.id])
      doc.reviews = [{
        id: 'rev-f',
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: rect.id,
        position: { x: 5, y: 5 },
        resolved: false,
        messages: [{ id: 'm1', author: 'A', text: 'Check flatten', createdAt: 1 }],
      }]
      doc.pages[0].children.push(rect.id, patternHost.id, slice.id)

      const editor = trackEditor(doc)
      editor.select([rect.id])
      await flattenSelection({ editor, disposed: () => false, runGeometry })
      const flatId = editor.state.selection[0]
      expect(flatId).not.toBe(rect.id)
      const flatNode = editor.state.doc.nodes[flatId]
      expect(flatNode.kind).toBe('vector')
      expect(flatNode.exportSettings).toEqual(rect.exportSettings)
      expect(readSketchNodeBinding(editor.state.doc, flatNode, 'sketchLayerFlags')).toBe(JSON.stringify({ nameIsFixed: true }))
      expect(readSketchNodeBinding(editor.state.doc, flatNode, 'sketchExportColorProfile')).toBe('DISPLAY_P3')
      expect(editor.state.doc.reviews?.[0].nodeId).toBe(flatId)
      expect(editor.state.doc.nodes[patternHost.id].fills[0].sourceNodeId).toBe(flatId)
      expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([flatId])
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    }

    // 5. Fill+stroke wrapped-group outline keeps animation track on the replacement group
    {
      const doc = blank('7444-outline-wrapped')
      doc.schemaVersion = 38
      const combo = node('rectangle', 30, 30, 100, 60)
      combo.fills = [paint('#3b82f6')]
      combo.strokes = [stroke('#111111', 6)]
      doc.nodes[combo.id] = combo
      doc.pages[0].children.push(combo.id)
      attachPoseAnimation(doc, combo, 'clip-combo')
      const editor = trackEditor(doc)
      editor.select([combo.id])
      await applyGeometry({ editor, disposed: () => false, runGeometry }, 'outline')
      const wrappedId = editor.state.selection[0]
      expect(editor.state.doc.nodes[wrappedId].kind).toBe('frame')
      expect(editor.state.doc.animations?.[0].tracks.map(t => t.nodeId)).toEqual([wrappedId])
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    }
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7443 — Layout suggestions
// ═══════════════════════════════════════════════════════════════════════════
describe('#7443 layout-suggestions & automation/layout-suggestions', () => {
  function makeRowContainer(doc: DesignDocument, kind: 'frame' | 'group', x: number, y: number) {
    const host = node(kind, x, y, 200, 100)
    const a = node('rectangle', 20, 30, 40, 40)
    const b = node('rectangle', 80, 30, 40, 40)
    host.children = [a.id, b.id]
    doc.nodes[host.id] = host
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    return { host, a, b }
  }

  test('rejects protected pages, mask containers, and bound-dimension frames; admits slotContents containers; preserves own animation on group -> frame', () => {
    const doc = blank('7443')
    doc.schemaVersion = 38
    const { libPage, hiddenPage, auxPage } = addProtectedPages(doc)
    doc.designSystem!.collections.dim = { name: 'Dim', modes: ['M'], defaultMode: 'M' }
    doc.designSystem!.activeModes.dim = 'M'
    doc.designSystem!.variables.var_w = { name: 'W', collection: 'dim', kind: 'number', values: { M: 200 } }

    const libHost = makeRowContainer(doc, 'frame', 0, 0).host
    libPage.children.push(libHost.id)
    const hidHost = makeRowContainer(doc, 'frame', 0, 0).host
    hiddenPage.children.push(hidHost.id)
    const auxHost = makeRowContainer(doc, 'frame', 0, 0).host
    auxPage.children.push(auxHost.id)

    const maskHost = makeRowContainer(doc, 'frame', 0, 0).host
    maskHost.mask = true
    const boundHost = makeRowContainer(doc, 'frame', 0, 150).host
    boundHost.bindings = { width: 'var_w' }

    const { host: animGroup, a: animChild } = makeRowContainer(doc, 'group', 100, 400)
    animGroup.width = 160
    animGroup.height = 100

    doc.pages[0].children.push(maskHost.id, boundHost.id, animGroup.id)
    const clip = attachPoseAnimation(doc, animGroup, 'clip-grp')
    clip.tracks.push({
      nodeId: animChild.id,
      rotationTurns: 0,
      keyframes: [
        {
          timeMs: 0,
          easing: LINEAR,
          value: {
            kind: 'rectangle',
            transform: [...animChild.transform] as DesignNode['transform'],
            width: animChild.width,
            height: animChild.height,
            opacity: 1,
            fills: structuredClone(animChild.fills),
            strokes: [],
            effects: [],
            radii: [0, 0, 0, 0],
            smoothing: 0,
          },
        },
      ],
    })

    const editor = trackEditor(doc)
    const api = createEditorDesignAutomation(editor)

    // 1. Protected pages rejected via direct API and automation
    for (const protectedId of [libHost.id, hidHost.id, auxHost.id]) {
      expect(() => previewLayoutSuggestion(editor.state.doc, protectedId)).toThrow(/Protected|External library/)
      const res = api.execute({ method: 'layout.suggest', params: { frameId: protectedId } })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('protected_page')
    }

    // 2. mask:true and width-bound containers decline
    expect(previewLayoutSuggestion(editor.state.doc, maskHost.id).suggestions).toEqual([])
    expect(previewLayoutSuggestion(editor.state.doc, boundHost.id).suggestions).toEqual([])

    // 3. Slot user container admitted
    const slotContainer = node('frame', 0, 0, 180, 80)
    const sc1 = node('rectangle', 10, 20, 40, 40)
    const sc2 = node('rectangle', 70, 20, 40, 40)
    slotContainer.children = [sc1.id, sc2.id]
    createComponentSlotInstance(editor, slotContainer, { extraNodes: [sc1, sc2], instanceOffset: [500, 0] })
    const slotPreview = previewLayoutSuggestion(editor.state.doc, slotContainer.id)
    expect(slotPreview.suggestions).toHaveLength(1)
    editor.change('apply slot layout', draft => {
      applyLayoutSuggestion(draft, slotContainer.id, slotPreview.fingerprint, 'preserve-geometry')
    })
    expect(editor.state.doc.nodes[slotContainer.id].layout?.mode).toBe('horizontal')

    // 4. group -> frame preserves both own animation track and child track with rebased origin & kind:'frame'
    const grpPreview = editor.previewSuggestedLayout(animGroup.id)
    expect(grpPreview.suggestions).toHaveLength(1)
    editor.applySuggestedLayout(grpPreview, 'preserve-geometry')
    const converted = editor.state.doc.nodes[animGroup.id]
    expect(converted.kind).toBe('frame')
    expect(converted.transform).toEqual([1, 0, 0, 1, 120, 430])
    const remainingTracks = editor.state.doc.animations?.find(c => c.id === 'clip-grp')?.tracks ?? []
    expect(remainingTracks.map(t => t.nodeId).sort()).toEqual([animChild.id, animGroup.id].sort())
    const grpTrack = remainingTracks.find(t => t.nodeId === animGroup.id)
    expect(grpTrack?.keyframes[0].value.kind).toBe('frame')
    expect(grpTrack?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 120, 430])
    expect(grpTrack?.keyframes[0].value.width).toBeCloseTo(100, 6)
    expect(grpTrack?.keyframes[0].value.height).toBeCloseTo(40, 6)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7430 — Vector eraser & vector-split-paths
// ═══════════════════════════════════════════════════════════════════════════
describe('#7430 vector-eraser & vector-split-paths', () => {
  test('blocks protected pages, traverses slotContents, cleans up delete refs on bare drafts, and checks ancestor lock in isFigmaVectorOperationNode', () => {
    const doc = blank('7430')
    doc.schemaVersion = 38
    const { libPage } = addProtectedPages(doc)

    const libRect = node('rectangle', 0, 0, 40, 40)
    libRect.fills = [paint('#ef4444')]
    doc.nodes[libRect.id] = libRect
    libPage.children.push(libRect.id)

    // Locked parent containing unlocked vector child
    const lockedFrame = node('frame', 0, 200, 100, 100)
    lockedFrame.locked = true
    const lockedChildVec = node('vector', 10, 10, 40, 40)
    lockedChildVec.network = squareNetwork(40, 40)
    lockedFrame.children = [lockedChildVec.id]
    doc.nodes[lockedFrame.id] = lockedFrame
    doc.nodes[lockedChildVec.id] = lockedChildVec
    doc.pages[0].children.push(lockedFrame.id)

    // 1. isFigmaVectorOperationNode respects ancestor lock and protected library page
    expect(isFigmaVectorOperationNode(lockedChildVec, doc)).toBe(false)
    expect(isFigmaVectorOperationNode(libRect, doc)).toBe(false)

    // 2. Protected external library page rejected by planVectorEraser, cache, and applyEraserEdits
    const libPlan = planVectorEraser(doc, libPage.id, [{ x: 20, y: 20 }], 50)
    expect(libPlan.edits).toEqual([])
    const libCache = createEraserPlanCache(doc, libPage.id, 50)
    expect(planVectorEraser(doc, libPage.id, [{ x: 20, y: 20 }], 50, libCache).edits).toEqual([])
    applyEraserEdits(doc, [{ id: libRect.id, kind: 'delete' }])
    expect(doc.nodes[libRect.id]).toBeDefined()

    // 3. Bare draft delete cleans animations, prototype, reviews, nodeMetadata, pattern sources, and slice refs
    const doomed = node('rectangle', 300, 300, 20, 20)
    doomed.fills = [paint('#111111')]
    setSketchNodeBinding(doc, doomed, 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))
    const patHost = node('rectangle', 400, 300, 40, 40)
    patHost.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: doomed.id }]
    const slice = node('slice', 280, 280, 100, 100)
    doc.nodes[doomed.id] = doomed
    doc.nodes[patHost.id] = patHost
    doc.nodes[slice.id] = slice
    setSliceLayerMode(doc, slice, 2, [doomed.id])
    doc.pages[0].children.push(doomed.id, patHost.id, slice.id)
    attachPoseAnimation(doc, doomed, 'clip-doomed')
    doc.prototype = {
      interactions: {
        [doomed.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: lockedFrame.id }] }],
        [patHost.id]: [{ trigger: 'click', actions: [{ kind: 'scroll-to', target: doomed.id }] }],
      },
    }
    doc.reviews = [{
      id: 'rev-doomed',
      kind: 'annotation',
      pageId: doc.pages[0].id,
      nodeId: doomed.id,
      position: { x: 5, y: 5 },
      resolved: false,
      messages: [{ id: 'm1', author: 'A', text: 'Erase me', createdAt: 1 }],
    }]

    const erasePlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 310, y: 310 }], 40)
    expect(erasePlan.edits).toEqual([{ id: doomed.id, kind: 'delete' }])
    applyEraserEdits(doc, erasePlan.edits)
    expect(doc.nodes[doomed.id]).toBeUndefined()
    expect(doc.animations?.some(c => c.tracks.some(t => t.nodeId === doomed.id))).toBeFalsy()
    expect(doc.prototype?.interactions[doomed.id]).toBeUndefined()
    expect(doc.prototype?.interactions[patHost.id]).toBeUndefined()
    expect(doc.reviews).toEqual([])
    expect(doc.nodes[patHost.id].fills[0].kind).toBe('solid')
    expect(readSliceIncludedLayerIds(doc, doc.nodes[slice.id])).toEqual([])
    const meta = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined
    expect(meta?.[doomed.id]).toBeUndefined()

    // 4. Component slot user-authored shape IS erasable and updates slotContents cleanly
    const editor = trackEditor(doc)
    const slotRect = node('rectangle', 630, 30, 24, 24)
    slotRect.fills = [paint('#0ea5e9')]
    const { instId, internalDerivedId } = createComponentSlotInstance(editor, slotRect, { instanceOffset: [600, 0] })
    const slotWorld = apply(worldMatrix(editor.state.doc, slotRect.id), { x: 12, y: 12 })
    const slotPlan = planVectorEraser(editor.state.doc, editor.state.page, [slotWorld], 30)
    expect(slotPlan.edits).toEqual([{ id: slotRect.id, kind: 'delete' }])
    expect(slotPlan.edits.some(e => e.id === internalDerivedId)).toBe(false)
    editor.change('erase slot shape', draft => {
      applyEraserEdits(draft, slotPlan.edits)
    })
    expect(editor.state.doc.nodes[slotRect.id]).toBeUndefined()
    expect(editor.state.doc.nodes[instId].instance?.slotContents).toBeUndefined()
    expect(editor.state.doc.nodes[internalDerivedId]).toBeDefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})
