// Regression tests for #7146, #7145, #7144, #7143, #7137, #7136, #7135, #7134.
// Real TS models + real Rust WASM Editor / VectorEngine (CPU export worker double
// backed by real WASM render_region_png). No real-GPU Electron claim is made.
import { inflateSync } from 'node:zlib'
import { afterEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { boardObjects, resizeBoardObjects, resizeTable, stepTableCellTextId } from './board-tools'
import { measureGuideSpacing, spacingInteraction } from './canvas-measurements'
import { applyPasteReplaceSemantics, captureClipboardSemantics, dropUnavailableClipboardTargets } from './clipboard-semantics'
import { defaultColorSettings } from './color'
import { createMain, insertInstance } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { svgSource } from './export'
import { defaultBrush, defaultMarker, defaultPencil, defaultTape, freehandNode } from './freehand'
import { export_sketch_report_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import { isImageLayer, LayerRowsCache, matchesSketchLayerFilter } from './layer-tree'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
} from './model'
import {
  orderedPageFrames,
  orderedSteppablePreviewFrames,
  resolveInitialFigmaStartNode,
} from './prototype-preview-layout'
import {
  isolateSelectionWithAncestorClips,
  isSketchExportDocument,
  sketchClippedSelectionBounds,
  sketchScaledRasterBounds,
  sketchSvgSelectionBounds,
} from './sketch-export-bounds'
import {
  canFlattenSelectionToBitmap,
  canSketchConvertToOutlines,
  flattenSelectionToBitmap,
  sketchConvertToOutlines,
} from './sketch-flatten-bitmap'
import { setSketchOverlay } from './sketch-overlay'
import {
  pageFdDocument,
  pageSketchDocument,
  selectedFdDocument,
  selectedFigDocument,
  selectedSketchDocument,
} from './sketch-selection-export'

const editors: Editor[] = []
const restoredGlobals: Array<() => void> = []
const initialPreference = interfacePreference.getSnapshot()

function track(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function overrideGlobal<K extends keyof typeof globalThis>(key: K, value: (typeof globalThis)[K]) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, key)
  const previous = globalThis[key]
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  restoredGlobals.push(() => {
    if (had) Object.defineProperty(globalThis, key, { value: previous, configurable: true, writable: true })
    else delete (globalThis as Record<string, unknown>)[key as string]
  })
}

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

/** Minimal PNG RGBA decoder for verifying real WASM raster pixels in tests. */
function decodePngDataUrl(dataUrl: string): { width: number; height: number; rgba: Uint8Array } {
  const prefix = 'data:image/png;base64,'
  if (!dataUrl.startsWith(prefix)) throw new Error('Expected PNG data URL')
  const bytes = Uint8Array.from(Buffer.from(dataUrl.slice(prefix.length), 'base64'))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  const idatChunks: Uint8Array[] = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const dataStart = offset + 8
    if (type === 'IHDR') {
      width = view.getUint32(dataStart)
      height = view.getUint32(dataStart + 4)
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataStart + length))
    } else if (type === 'IEND') {
      break
    }
    offset = dataStart + length + 4
  }
  const combined = new Uint8Array(idatChunks.reduce((sum, c) => sum + c.length, 0))
  let pos = 0
  for (const chunk of idatChunks) {
    combined.set(chunk, pos)
    pos += chunk.length
  }
  const raw = new Uint8Array(inflateSync(combined))
  const stride = width * 4
  const rgba = new Uint8Array(height * stride)
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const dstStart = y * stride
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowStart + x]
      const a = x >= 4 ? rgba[dstStart + x - 4] : 0
      const b = y > 0 ? rgba[dstStart - stride + x] : 0
      const c = x >= 4 && y > 0 ? rgba[dstStart - stride + x - 4] : 0
      const recon =
        filter === 0 ? byte
          : filter === 1 ? (byte + a) & 0xff
            : filter === 2 ? (byte + b) & 0xff
              : filter === 3 ? (byte + ((a + b) >> 1)) & 0xff
                : (byte + paeth(a, b, c)) & 0xff
      rgba[dstStart + x] = recon
    }
  }
  return { width, height, rgba }
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  while (restoredGlobals.length) restoredGlobals.pop()!()
  interfacePreference.set(initialPreference)
})

// ── #7146: Dev Mode ruler guide measure & rotated guide endpoints ────────────

describe('#7146 Dev Mode ruler guide measurement and slanted guide endpoints', () => {
  test('spacingInteraction allows hovered measurable ruler guide in Dev Mode without Alt', () => {
    const base = {
      tool: 'select',
      alt: false,
      inspect: true,
      dragging: false,
      space: false,
      selection: ['n1'],
      hover: null,
      pick: null,
      guideHover: true,
      guideMeasurable: true,
      guidePair: false,
      vectorAnchor: false,
      vectorPlace: false,
    }
    expect(spacingInteraction(base)).toEqual({ kind: 'guide' })
    expect(spacingInteraction({ ...base, alt: true, inspect: false })).toEqual({ kind: 'guide' })
    // Negative controls remain blocked
    expect(spacingInteraction({ ...base, guideMeasurable: false })).toBeNull()
    expect(spacingInteraction({ ...base, selection: [] })).toBeNull()
    expect(spacingInteraction({ ...base, dragging: true })).toBeNull()
    expect(spacingInteraction({ ...base, space: true })).toBeNull()
    expect(spacingInteraction({ ...base, tool: 'hand' })).toBeNull()
  })

  test('measureGuideSpacing keeps crossing slanted guide endpoints anchored on non-square box corners and guide line', () => {
    const box = { x: 0, y: 0, width: 100, height: 40 }
    const from = { x: 0, y: -30 }
    const to = { x: 100, y: 70 }
    const lines = measureGuideSpacing(box, { axis: null, position: 0, from, to })
    expect(lines).toHaveLength(2)

    const onBox = (p: { x: number; y: number }) =>
      p.x >= box.x - 1e-6 && p.x <= box.x + box.width + 1e-6 &&
      p.y >= box.y - 1e-6 && p.y <= box.y + box.height + 1e-6
    const distToGuide = (p: { x: number; y: number }) =>
      Math.abs((p.x - from.x) * (to.y - from.y) - (p.y - from.y) * (to.x - from.x)) /
      Math.hypot(to.x - from.x, to.y - from.y)

    for (const line of lines) {
      expect(line.distance).toBeCloseTo(70 / Math.SQRT2, 6)
      // Segment must connect a real box boundary/corner point to its perpendicular foot on the guide
      expect(onBox(line.from) || onBox(line.to)).toBe(true)
      expect(distToGuide(line.from) < 1e-6 || distToGuide(line.to) < 1e-6).toBe(true)
      // Neither endpoint flies out to y=-15 or y=55
      expect(onBox(line.from)).toBe(true)
      expect(onBox(line.to)).toBe(true)
      // Strictly perpendicular to the 45° guide
      const dot = (line.to.x - line.from.x) * (to.x - from.x) + (line.to.y - line.from.y) * (to.y - from.y)
      expect(Math.abs(dot)).toBeLessThan(1e-6)
    }
    // Exact corner-to-foot pairs: (100,0)->(65,35) and (35,5)->(0,40)
    expect(lines[0].from).toEqual({ x: 100, y: 0 })
    expect(lines[0].to.x).toBeCloseTo(65, 6)
    expect(lines[0].to.y).toBeCloseTo(35, 6)
    expect(lines[1].from.x).toBeCloseTo(35, 6)
    expect(lines[1].from.y).toBeCloseTo(5, 6)
    expect(lines[1].to).toEqual({ x: 0, y: 40 })

    // Off-center 30° guide cutting a tall 40x100 rectangle: one endpoint on box corner, one on guide line
    const tall = { x: 10, y: 20, width: 40, height: 100 }
    const gFrom = { x: 0, y: 60 }
    const gTo = { x: 100, y: 60 + 100 * Math.tan(Math.PI / 6) }
    const tallLines = measureGuideSpacing(tall, { axis: null, position: 0, from: gFrom, to: gTo })
    expect(tallLines).toHaveLength(2)
    for (const line of tallLines) {
      const inTall = (p: { x: number; y: number }) =>
        p.x >= tall.x - 1e-6 && p.x <= tall.x + tall.width + 1e-6 &&
        p.y >= tall.y - 1e-6 && p.y <= tall.y + tall.height + 1e-6
      const dGuide = (p: { x: number; y: number }) =>
        Math.abs((p.x - gFrom.x) * (gTo.y - gFrom.y) - (p.y - gFrom.y) * (gTo.x - gFrom.x)) /
        Math.hypot(gTo.x - gFrom.x, gTo.y - gFrom.y)
      expect(inTall(line.from) || inTall(line.to)).toBe(true)
      expect(dGuide(line.from) < 1e-6 || dGuide(line.to) < 1e-6).toBe(true)
    }
  })
})

// ── #7145: layer-tree.ts prototype, image/solid, and boolean group filters ───

describe('#7145 layer tree type filters', () => {
  test('prototyping filter matches flow starts, Sketch overlays, scroll containers, sticky/fixed layers, and instance override interactions', () => {
    const doc = blank('Proto Filters')
    doc.schemaVersion = 42
    const legacyStart = node('frame', 0, 0, 200, 200); legacyStart.name = 'LegacyStart'
    const flowStart = node('frame', 240, 0, 200, 200); flowStart.name = 'FlowStart'
    const overlayFrame = node('frame', 480, 0, 160, 120); overlayFrame.name = 'SketchOverlay'
    const scrollBox = node('frame', 0, 240, 200, 200); scrollBox.name = 'ScrollArea'; scrollBox.prototypeOverflow = 'vertical'
    const noScrollBox = node('frame', 240, 240, 200, 200); noScrollBox.name = 'NoScroll'; noScrollBox.prototypeOverflow = 'none'
    const stickyHeader = node('rectangle', 0, 0, 200, 40); stickyHeader.name = 'StickyHeader'; stickyHeader.stickyScroll = true
    const fixedFab = node('rectangle', 140, 140, 40, 40); fixedFab.name = 'FixedFab'; fixedFab.fixedToViewport = true
    const plain = node('rectangle', 0, 0, 50, 50); plain.name = 'PlainRect'

    const masterBtn = node('rectangle', 0, 0, 80, 32); masterBtn.name = 'Btn'
    doc.nodes = {
      [legacyStart.id]: legacyStart,
      [flowStart.id]: flowStart,
      [overlayFrame.id]: overlayFrame,
      [scrollBox.id]: scrollBox,
      [noScrollBox.id]: noScrollBox,
      [stickyHeader.id]: stickyHeader,
      [fixedFab.id]: fixedFab,
      [plain.id]: plain,
      [masterBtn.id]: masterBtn,
    }
    doc.pages[0].children = [
      legacyStart.id, flowStart.id, overlayFrame.id, scrollBox.id, noScrollBox.id,
      stickyHeader.id, fixedFab.id, plain.id, masterBtn.id,
    ]
    const masterId = createMain(doc, [masterBtn.id], doc.pages[0].id)
    const instWithOverrideId = insertInstance(doc, masterId, doc.pages[0].id, { x: 680, y: 0 })
    const instPlainId = insertInstance(doc, masterId, doc.pages[0].id, { x: 680, y: 80 })
    const instEmptyOverrideId = insertInstance(doc, masterId, doc.pages[0].id, { x: 680, y: 160 })
    const instWithOverride = doc.nodes[instWithOverrideId]
    const instPlain = doc.nodes[instPlainId]
    const instEmptyOverride = doc.nodes[instEmptyOverrideId]
    const childKey = doc.nodes[masterId].children[0]
    instWithOverride.instance!.overrides[childKey] = {
      prototypeInteractions: [{ trigger: 'click', actions: [{ kind: 'navigate', target: flowStart.id }] }],
    }
    instEmptyOverride.instance!.overrides[childKey] = { prototypeInteractions: [] }

    setSketchOverlay(doc, overlayFrame.id, 1)
    doc.prototype = {
      startNode: legacyStart.id,
      flows: [{ id: 'f1', name: 'Flow 1', startNode: flowStart.id }],
      interactions: {},
    }

    for (const expectedMatch of [legacyStart, flowStart, overlayFrame, scrollBox, stickyHeader, fixedFab, instWithOverride]) {
      expect(matchesSketchLayerFilter(doc, expectedMatch, 'prototyping')).toBe(true)
    }
    for (const expectedMiss of [noScrollBox, plain, instPlain, instEmptyOverride]) {
      expect(matchesSketchLayerFilter(doc, expectedMiss, 'prototyping')).toBe(false)
    }

    const cache = new LayerRowsCache()
    const rows = cache.readFiltered(doc, doc.pages[0].id, ['prototyping'], '', false)
    const ids = new Set(rows.map(r => r.id))
    for (const expectedMatch of [legacyStart, flowStart, overlayFrame, scrollBox, stickyHeader, fixedFab, instWithOverride]) {
      expect(ids.has(expectedMatch.id)).toBe(true)
    }
    expect(ids.has(plain.id)).toBe(false)
    expect(ids.has(noScrollBox.id)).toBe(false)
  })

  test('solid/gradient fill with stale fill.image or fill.video stays a shape and is not misclassified as image', () => {
    const doc = blank('Image vs Solid')
    const switchedToSolid = node('rectangle', 0, 0, 80, 80)
    switchedToSolid.fills = [{
      ...paint('#22c55e', 'solid'),
      image: 'data:image/png;base64,AA==',
      video: 'data:video/mp4;base64,AA==',
    }]
    const switchedToLinear = node('ellipse', 100, 0, 80, 80)
    switchedToLinear.fills = [{
      ...paint('#22c55e', 'linear'),
      stops: [{ offset: 0, color: '#22c55e' }, { offset: 1, color: '#16a34a' }],
      image: 'data:image/png;base64,AA==',
    }]
    const realImage = node('rectangle', 200, 0, 80, 80)
    realImage.fills = [{ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,AA==' }]
    const hiddenImage = node('rectangle', 300, 0, 80, 80)
    hiddenImage.fills = [{ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,AA==', visible: false }]
    doc.nodes = {
      [switchedToSolid.id]: switchedToSolid,
      [switchedToLinear.id]: switchedToLinear,
      [realImage.id]: realImage,
      [hiddenImage.id]: hiddenImage,
    }
    doc.pages[0].children = [switchedToSolid.id, switchedToLinear.id, realImage.id, hiddenImage.id]

    expect(isImageLayer(switchedToSolid)).toBe(false)
    expect(matchesSketchLayerFilter(doc, switchedToSolid, 'image')).toBe(false)
    expect(matchesSketchLayerFilter(doc, switchedToSolid, 'shape')).toBe(true)

    expect(isImageLayer(switchedToLinear)).toBe(false)
    expect(matchesSketchLayerFilter(doc, switchedToLinear, 'image')).toBe(false)
    expect(matchesSketchLayerFilter(doc, switchedToLinear, 'shape')).toBe(true)

    expect(isImageLayer(realImage)).toBe(true)
    expect(matchesSketchLayerFilter(doc, realImage, 'image')).toBe(true)
    expect(matchesSketchLayerFilter(doc, realImage, 'shape')).toBe(false)

    expect(isImageLayer(hiddenImage)).toBe(false)
    expect(matchesSketchLayerFilter(doc, hiddenImage, 'image')).toBe(false)
    expect(matchesSketchLayerFilter(doc, hiddenImage, 'shape')).toBe(true)
  })

  test('booleanOperation groups classify solely as shape and never as plain group', () => {
    const doc = blank('Boolean Filter')
    const unionGroup = node('group', 0, 0, 100, 100)
    unionGroup.booleanOperation = 'union'
    const plainGroup = node('group', 120, 0, 100, 100)
    doc.nodes = { [unionGroup.id]: unionGroup, [plainGroup.id]: plainGroup }
    doc.pages[0].children = [unionGroup.id, plainGroup.id]

    expect(matchesSketchLayerFilter(doc, unionGroup, 'shape')).toBe(true)
    expect(matchesSketchLayerFilter(doc, unionGroup, 'group')).toBe(false)
    expect(matchesSketchLayerFilter(doc, plainGroup, 'group')).toBe(true)
    expect(matchesSketchLayerFilter(doc, plainGroup, 'shape')).toBe(false)
  })
})

// ── #7144: prototype-preview-layout.ts start screen & stepping list ──────────

describe('#7144 prototype preview start screen and stepping list', () => {
  test('orderedPageFrames excludes frame componentSets in both Figma and Sketch modes', () => {
    const doc = blank('ComponentSet Exclusion')
    const buttonSet = node('frame', 0, 0, 220, 100)
    buttonSet.name = 'ButtonSet'
    buttonSet.componentSet = true
    const variant = node('frame', 10, 10, 80, 40)
    variant.name = 'State=Default'
    variant.component = { variants: { State: 'Default' }, properties: {} }
    buttonSet.children = [variant.id]

    const home = node('frame', 300, 0, 375, 812); home.name = 'HomeScreen'
    const hidden = node('frame', 720, 0, 375, 812); hidden.name = 'HiddenScreen'; hidden.visible = false
    doc.nodes = { [buttonSet.id]: buttonSet, [variant.id]: variant, [home.id]: home, [hidden.id]: hidden }
    doc.pages[0].children = [buttonSet.id, home.id, hidden.id]
    validateDocument(doc)

    expect(orderedPageFrames(doc, doc.pages[0].id, false).map(f => f.name)).toEqual(['HomeScreen'])
    expect(orderedPageFrames(doc, doc.pages[0].id, true).map(f => f.name)).toEqual(['HomeScreen'])
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], undefined, false)).toBe(home.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], hidden.id, false)).toBe(home.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], buttonSet.id, false)).toBe(home.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], variant.id, false)).toBe(home.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [variant.id], undefined, true)).toBe(home.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [hidden.id], undefined, true)).toBe(home.id)
  })

  test('orderedSteppablePreviewFrames resolves Section targets past hidden frames/componentSets and nested Sections without leaking unrelated frames', () => {
    const doc = blank('Section Stepping')
    doc.schemaVersion = 4
    const home = node('frame', 0, 0, 300, 400); home.name = 'Home'
    const secHidden = node('frame', 10, 10, 200, 300); secHidden.name = 'SecHidden'; secHidden.visible = false
    const secCompSet = node('frame', 10, 10, 120, 80); secCompSet.name = 'SecCompSet'; secCompSet.componentSet = true
    const secVisible = node('frame', 240, 10, 200, 300); secVisible.name = 'SecVisible'
    const secWithHiddenFirst = node('section', 400, 0, 500, 340)
    secWithHiddenFirst.name = 'SecWithHiddenFirst'
    secWithHiddenFirst.children = [secHidden.id, secCompSet.id, secVisible.id]

    const hiddenInnerFrame = node('frame', 10, 10, 180, 240); hiddenInnerFrame.name = 'HiddenInnerFrame'
    const hiddenInnerSec = node('section', 10, 10, 200, 260); hiddenInnerSec.visible = false
    hiddenInnerSec.children = [hiddenInnerFrame.id]
    const nestedFrame = node('frame', 10, 10, 200, 300); nestedFrame.name = 'NestedFrame'
    const innerSec = node('section', 240, 10, 240, 340); innerSec.children = [nestedFrame.id]
    const secWithNestedSec = node('section', 1000, 0, 500, 380)
    secWithNestedSec.name = 'SecWithNestedSec'
    secWithNestedSec.children = [hiddenInnerSec.id, innerSec.id]

    const unrelated = node('frame', 1600, 0, 300, 400); unrelated.name = 'Unrelated'

    for (const item of [
      home, secHidden, secCompSet, secVisible, secWithHiddenFirst,
      hiddenInnerFrame, hiddenInnerSec, nestedFrame, innerSec, secWithNestedSec, unrelated,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [home.id, secWithHiddenFirst.id, secWithNestedSec.id, unrelated.id]
    doc.prototype = {
      interactions: {
        [home.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: secWithHiddenFirst.id }] },
          { trigger: 'hover', actions: [{ kind: 'navigate', target: secWithNestedSec.id }] },
        ],
      },
    }
    validateDocument(doc)

    // Without explicit flows: connected graph must stay restricted to Home + resolved section targets (no Unrelated leak)
    expect(orderedSteppablePreviewFrames(doc, doc.pages[0].id, home.id, false).map(f => f.name)).toEqual([
      'Home',
      'SecVisible',
      'NestedFrame',
    ])

    // With explicit Flow starting at Home: identical reachable list, and invalid explicitStart falls back to Flow start
    doc.prototype.flows = [{ id: 'f1', name: 'Main Flow', startNode: home.id }]
    expect(orderedSteppablePreviewFrames(doc, doc.pages[0].id, home.id, false).map(f => f.name)).toEqual([
      'Home',
      'SecVisible',
      'NestedFrame',
    ])
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], secHidden.id, false)).toBe(home.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], secCompSet.id, false)).toBe(home.id)
  })
})

// ── #7143: sketch-flatten-bitmap.ts rotated frame, mask chain, outlines ──────

describe('#7143 rotated frame bitmap flatten, non-contiguous mask chain, and stroked text outlines', () => {
  test('flattening a 45° rotated frame renders opaque rotated content instead of a blank world-(0,0) bitmap', async () => {
    overrideGlobal('Worker', RealWasmExportWorker as unknown as typeof Worker)
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })

    const doc = blank('Rotated Flatten')
    const rad = Math.PI / 4
    const cos = Math.cos(rad), sin = Math.sin(rad)
    const rotated = node('frame', 0, 0, 160, 100)
    rotated.name = 'RotatedCard45'
    rotated.transform = [cos, sin, -sin, cos, 320, 180]
    rotated.fills = [paint('#e11d48')]
    const badge = node('rectangle', 20, 20, 60, 40)
    badge.name = 'BlueBadge'
    badge.fills = [paint('#2563eb')]
    rotated.children = [badge.id]

    const control = node('frame', 40, 40, 160, 100)
    control.name = 'ControlCard0'
    control.fills = [paint('#16a34a')]

    doc.nodes = { [rotated.id]: rotated, [badge.id]: badge, [control.id]: control }
    doc.pages[0].children = [rotated.id, control.id]
    const expectedWorld = worldMatrix(doc, rotated.id)

    const editor = track(doc)
    editor.select([rotated.id])
    expect(await flattenSelectionToBitmap(editor)).toBe(true)

    const [bmpId] = editor.state.selection
    const bmp = editor.state.doc.nodes[bmpId]
    expect(bmp.kind).toBe('rectangle')
    expect(bmp.width).toBeCloseTo(160, 4)
    expect(bmp.height).toBeCloseTo(100, 4)
    const actualWorld = worldMatrix(editor.state.doc, bmpId)
    for (let i = 0; i < 6; i++) expect(actualWorld[i]).toBeCloseTo(expectedWorld[i], 5)

    const decoded = decodePngDataUrl(bmp.fills[0].image!)
    const totalPixels = decoded.width * decoded.height
    let opaque = 0
    let hasRed = false
    let hasBlue = false
    for (let i = 0; i < decoded.rgba.length; i += 4) {
      const r = decoded.rgba[i], g = decoded.rgba[i + 1], b = decoded.rgba[i + 2], a = decoded.rgba[i + 3]
      if (a > 0) opaque++
      if (a === 255 && r > 200 && g < 60 && b < 100) hasRed = true
      if (a === 255 && b > 200 && r < 60) hasBlue = true
    }
    expect(totalPixels).toBeGreaterThan(0)
    expect(opaque).toBe(totalPixels)
    expect(hasRed).toBe(true)
    expect(hasBlue).toBe(true)
    validateDocument(editor.state.doc)

    // Unrotated control also remains 100% opaque
    editor.select([control.id])
    expect(await flattenSelectionToBitmap(editor)).toBe(true)
    const ctrlBmp = editor.state.doc.nodes[editor.state.selection[0]]
    const ctrlDecoded = decodePngDataUrl(ctrlBmp.fills[0].image!)
    let ctrlOpaque = 0
    for (let i = 3; i < ctrlDecoded.rgba.length; i += 4) if (ctrlDecoded.rgba[i] > 0) ctrlOpaque++
    expect(ctrlOpaque).toBe(ctrlDecoded.width * ctrlDecoded.height)
  })

  test('canFlattenSelectionToBitmap rejects non-contiguous selections spanning unselected masks or mask breaks', () => {
    const doc = blank('Mask Chain Flatten')
    doc.schemaVersion = 4
    const a = node('rectangle', 0, 0, 50, 50)
    const mask = node('ellipse', 10, 10, 40, 40); mask.mask = true
    const b = node('rectangle', 20, 20, 50, 50)
    const breaker = node('rectangle', 30, 30, 20, 20); breaker.maskChain = 'break'
    const c = node('rectangle', 40, 40, 50, 50)
    const plain = node('rectangle', 50, 50, 20, 20)
    const d = node('rectangle', 60, 60, 20, 20)
    doc.nodes = {
      [a.id]: a, [mask.id]: mask, [b.id]: b, [breaker.id]: breaker, [c.id]: c, [plain.id]: plain, [d.id]: d,
    }
    doc.pages[0].children = [a.id, mask.id, b.id, breaker.id, c.id, plain.id, d.id]
    const editor = track(doc)

    // Spanning unselected active mask: rejected
    editor.select([a.id, b.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(false)

    // Spanning unselected maskChain='break': rejected
    editor.select([b.id, c.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(false)

    // Spanning hidden shape mask: rejected
    editor.change('shape mask', draft => {
      draft.nodes[mask.id].visible = false
      draft.nodes[mask.id].maskType = 'shape'
    })
    editor.select([a.id, b.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(false)

    // Positive controls: non-contiguous spanning plain sibling, or contiguous masked siblings
    editor.select([c.id, d.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(true)
    editor.select([c.id, plain.id])
    expect(canFlattenSelectionToBitmap(editor)).toBe(true)
  })

  test('sketchConvertToOutlines (⌥⌘O) converts stroked text and mixed stroked-shape + text + primitive selections atomically', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })

    // 1. Single stroked text (no custom runGeometry mock required!)
    const doc1 = blank('Stroked Text')
    const boldText = node('text', 10, 10, 140, 50)
    boldText.text = 'Bold'
    boldText.fontSize = 36
    boldText.textStyle = defaultTextStyle()
    boldText.fills = [paint('#111827')]
    boldText.strokes = [stroke('#dc2626', 2)]
    doc1.nodes = { [boldText.id]: boldText }
    doc1.pages[0].children = [boldText.id]
    const ed1 = track(doc1)
    ed1.select([boldText.id])
    expect(canSketchConvertToOutlines(ed1)).toBe(true)
    await sketchConvertToOutlines(ed1)
    const outlinedTextRoot = ed1.state.doc.nodes[ed1.state.selection[0]]
    expect(outlinedTextRoot.kind).toBe('group')
    expect(outlinedTextRoot.children.map(id => ed1.state.doc.nodes[id].kind)).toEqual(['vector', 'vector'])
    validateDocument(ed1.state.doc)
    ed1.undo()
    expect(ed1.state.doc.nodes[boldText.id].kind).toBe('text')

    // 2. Mixed [stroked rectangle, unstroked text, unstroked ellipse]
    const doc2 = blank('Mixed Outlines')
    const strokedRect = node('rectangle', 0, 0, 80, 40)
    strokedRect.fills = [paint('#2563eb')]
    strokedRect.strokes = [stroke('#111827', 2)]
    const plainText = node('text', 100, 0, 140, 50)
    plainText.text = 'Hello'
    plainText.fontSize = 32
    plainText.textStyle = defaultTextStyle()
    plainText.fills = [paint('#111827')]
    plainText.strokes = []
    const plainEllipse = node('ellipse', 260, 0, 60, 60)
    plainEllipse.fills = [paint('#16a34a')]
    plainEllipse.strokes = []
    doc2.nodes = { [strokedRect.id]: strokedRect, [plainText.id]: plainText, [plainEllipse.id]: plainEllipse }
    doc2.pages[0].children = [strokedRect.id, plainText.id, plainEllipse.id]
    const ed2 = track(doc2)
    ed2.select([strokedRect.id, plainText.id, plainEllipse.id])
    expect(canSketchConvertToOutlines(ed2)).toBe(true)
    await sketchConvertToOutlines(ed2)
    expect(ed2.state.selection).toHaveLength(3)
    const [outRect, outText, outEllipse] = ed2.state.selection.map(id => ed2.state.doc.nodes[id])
    expect(outRect.kind).toBe('group')
    expect(outText.kind).toBe('vector')
    expect(outEllipse.kind).toBe('vector')
    expect(outEllipse.network?.edges.length).toBeGreaterThan(0)
    validateDocument(ed2.state.doc)
    ed2.undo()
    expect(ed2.state.doc.nodes[strokedRect.id].kind).toBe('rectangle')
    expect(ed2.state.doc.nodes[plainText.id].kind).toBe('text')
    expect(ed2.state.doc.nodes[plainEllipse.id].kind).toBe('ellipse')
  })
})

// ── #7137: freehand.ts dot opacity/name & board-tools.ts insets/guards ───────

describe('#7137 freehand dot opacity/naming and whiteboard tool insets/guards', () => {
  test('freehandNode respects settings.opacity on dots and paths for all tools and names marker/washi-tape dots accurately', () => {
    const dotSamples = [{ x: 40, y: 40, pressure: 0.5 }]
    const pathSamples = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 40, y: 10, pressure: 0.5 },
      { x: 80, y: 0, pressure: 0.5 },
    ]

    expect(defaultMarker().opacity).toBe(0.4)

    const pencilDot = freehandNode(uid(), dotSamples, { ...defaultPencil(), opacity: 0.3 }, 1, 'pencil', 'figma', 'en')
    expect(pencilDot.opacity).toBeCloseTo(0.3, 6)
    expect(pencilDot.name).toBe('Pencil dot')

    const brushDot = freehandNode(uid(), dotSamples, { ...defaultBrush(), opacity: 0.25 }, 1, 'brush', 'figma', 'en')
    expect(brushDot.opacity).toBeCloseTo(0.25, 6)
    expect(brushDot.name).toBe('Brush dot')

    const tapeDotEn = freehandNode(uid(), dotSamples, { ...defaultTape(), opacity: 0.5 }, 1, 'washi-tape', 'figma', 'en')
    expect(tapeDotEn.opacity).toBeCloseTo(0.5, 6)
    expect(tapeDotEn.name).toBe('Washi tape dot')
    expect(tapeDotEn.effects).toHaveLength(1)

    const tapeDotZh = freehandNode(uid(), dotSamples, { ...defaultTape(), opacity: 0.5 }, 1, 'washi-tape', 'figma', 'zh-CN')
    expect(tapeDotZh.name).toBe('和纸胶带点')

    const markerDefaultDot = freehandNode(uid(), dotSamples, defaultMarker(), 1, 'marker', 'figma', 'en')
    expect(markerDefaultDot.opacity).toBeCloseTo(0.4, 6)
    expect(markerDefaultDot.name).toBe('Marker dot')

    const markerCustomDot = freehandNode(uid(), dotSamples, { ...defaultMarker(), opacity: 0.85 }, 1, 'marker', 'figma', 'zh-CN')
    expect(markerCustomDot.opacity).toBeCloseTo(0.85, 6)
    expect(markerCustomDot.name).toBe('马克笔点')

    const markerCustomPath = freehandNode(uid(), pathSamples, { ...defaultMarker(), opacity: 0.85 }, 1, 'marker', 'figma', 'en')
    expect(markerCustomPath.opacity).toBeCloseTo(0.85, 6)

    // Zero-pressure dot uses a valid minimum visible opacity instead of an invisible ghost layer (#8060)
    const zeroDot = freehandNode(uid(), [{ x: 40, y: 40, pressure: 0 }], { ...defaultBrush(), pressure: true, opacity: 0.8 }, 1, 'brush', 'figma', 'en')
    expect(zeroDot.opacity).toBeGreaterThan(0)
    expect(zeroDot.opacity).toBeLessThanOrEqual(0.8)
  })

  test('resizeBoardObjects preserves capped tableCellInsets padding on dragged sticky notes and whiteboard shapes', () => {
    const initialSticky = boardObjects('sticky', { x: 0, y: 0, width: 240, height: 240 }, 'en')
    const resizedSticky = resizeBoardObjects(initialSticky, { x: 20, y: 30, width: 720, height: 480 }, 'en')
    const directSticky = boardObjects('sticky', { x: 20, y: 30, width: 720, height: 480 }, 'en')
    const resizedText = resizedSticky.nodes.find(n => n.kind === 'text')!
    const directText = directSticky.nodes.find(n => n.kind === 'text')!
    expect(resizedText.transform).toEqual([1, 0, 0, 1, 16, 16])
    expect(resizedText.width).toBe(688)
    expect(resizedText.height).toBe(448)
    expect(resizedText.transform).toEqual(directText.transform)
    expect(resizedText.width).toBe(directText.width)
    expect(resizedText.height).toBe(directText.height)
    expect(resizedText.constraints).toMatchObject({ referenceWidth: 720, referenceHeight: 480 })

    // Whiteboard shape keeps full shape geometry (including inverted triangle transform) and capped text insets
    const initialTri = boardObjects('shape-whiteboard-triangle-down', { x: 0, y: 0, width: 240, height: 240 }, 'en')
    const resizedTri = resizeBoardObjects(initialTri, { x: 0, y: 0, width: 720, height: 480 }, 'en')
    const triShape = resizedTri.nodes.find(n => n.kind === 'polygon')!
    const triText = resizedTri.nodes.find(n => n.kind === 'text')!
    expect(triShape.width).toBe(720)
    expect(triShape.height).toBe(480)
    expect(triShape.transform).toEqual([-1, 0, 0, -1, 720, 480])
    expect(triText.transform).toEqual([1, 0, 0, 1, 16, 16])
    expect(triText.width).toBe(688)
    expect(triText.height).toBe(448)
  })

  test('stepTableCellTextId skips locked cells/text and resizeTable refuses non-table frames', () => {
    const doc = blank('Table Guards')
    doc.schemaVersion = 10
    const created = boardObjects('table', { x: 0, y: 0, width: 320, height: 128 }, 'en', { rows: 2, columns: 2 })
    const normalCard = node('frame', 500, 0, 200, 120)
    normalCard.name = 'NormalCard'
    const innerRect = node('rectangle', 10, 10, 80, 40)
    normalCard.children = [innerRect.id]
    for (const n of created.nodes) doc.nodes[n.id] = n
    doc.nodes[normalCard.id] = normalCard
    doc.nodes[innerRect.id] = innerRect
    doc.pages[0].children = [created.root, normalCard.id]

    const tableRoot = doc.nodes[created.root]
    const cellText = (idx: number) => doc.nodes[tableRoot.children[idx]].children[0]
    // Lock text in cell (0,1)
    doc.nodes[cellText(1)].locked = true

    const editor = track(doc)
    // Tab from (0,0) skips locked (0,1) and lands on (1,0)
    expect(stepTableCellTextId(editor, cellText(0), 1, 'en')).toBe(cellText(2))
    // Shift+Tab from (1,0) skips locked (0,1) and returns to (0,0)
    expect(stepTableCellTextId(editor, cellText(2), -1, 'en')).toBe(cellText(0))

    // Lock the final cell (1,1) frame itself; Tab from (1,0) skips locked (1,1) and appends a new row at index 4
    editor.change('lock last cell', draft => { draft.nodes[tableRoot.children[3]].locked = true })
    const appendedTextId = stepTableCellTextId(editor, cellText(2), 1, 'en')
    const updatedTable = editor.state.doc.nodes[created.root]
    expect(updatedTable.board).toEqual({ kind: 'table', rows: 3, columns: 2 })
    expect(appendedTextId).toBe(editor.state.doc.nodes[updatedTable.children[4]].children[0])

    // resizeTable on non-table frame must fail closed without mutating or pushing undo history
    const versionBefore = editor.state.version
    resizeTable(editor, normalCard.id, 3, 3, 'en')
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[normalCard.id].board).toBeUndefined()
    expect(editor.state.doc.nodes[normalCard.id].children).toEqual([innerRect.id])
  })
})

// ── #7136: sketch-export-bounds.ts Display P3, disjoint polygon, SVG masks ───

describe('#7136 Sketch Display P3 export bounds, disjoint polygon clip, and SVG sibling masks', () => {
  test('Display P3 .sketch documents retain Sketch export document detection and bounds semantics', () => {
    const p3Sketch = blank('P3 Sketch')
    p3Sketch.schemaVersion = 40
    p3Sketch.rasterProfile = 'figma'
    p3Sketch.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    p3Sketch.designSystem = { ...emptySystem(), sketchContainers: { sketchDocument: { colorSpace: 2 } } }
    const rect = node('rectangle', 0.2, 0.3, 50.4, 40.4)
    rect.strokes = [stroke('#000000', 1)]
    p3Sketch.nodes = { [rect.id]: rect }
    p3Sketch.pages[0].children = [rect.id]
    validateDocument(p3Sketch)

    const p3SketchImported = structuredClone(p3Sketch)
    delete p3SketchImported.rasterProfile
    validateDocument(p3SketchImported)

    const target = { kind: 'selection' as const, nodeIds: [rect.id] }
    const raw = { x: 0.2, y: 0.3, width: 50.4, height: 40.4 }
    for (const candidate of [p3Sketch, p3SketchImported]) {
      expect(isSketchExportDocument(candidate)).toBe(true)
      expect(sketchSvgSelectionBounds(candidate, target, raw, false)).toEqual({ x: 0, y: 0, width: 51, height: 41 })
      expect(sketchScaledRasterBounds(candidate, candidate.pages[0].id, target, raw, 1)).toEqual({ x: 0, y: 0, width: 51, height: 41 })
    }

    // Negative controls: Figma P3 doc, figmaSoftware, and unmanaged figma profile stay non-Sketch
    const p3Figma = structuredClone(p3Sketch)
    p3Figma.designSystem!.sketchContainers = { figDocument: { source: 'figma' }, sketchDocument: {} }
    expect(isSketchExportDocument(p3Figma)).toBe(false)
    const nonAnalytic = structuredClone(p3Sketch)
    nonAnalytic.rasterProfile = 'figmaSoftware'
    expect(isSketchExportDocument(nonAnalytic)).toBe(false)
    const unmanagedFigmaProfile = structuredClone(p3Sketch)
    delete unmanagedFigmaProfile.colorManagement
    expect(isSketchExportDocument(unmanagedFigmaProfile)).toBe(false)
  })

  test('sketchClippedSelectionBounds does not fabricate a phantom AABB intersection for disjoint rotated polygons', () => {
    const doc = blank('Disjoint Rotated')
    doc.schemaVersion = 40
    doc.designSystem = { ...emptySystem(), sketchContainers: { sketchDocument: {} } }
    const cf = node('frame', 0, 0, 100, 100); cf.clip = true
    const s = Math.SQRT1_2
    // 45° rotated 60x20 rectangle whose 4 corners all lie strictly outside [0..100]x[0..100]
    const disjoint = node('rectangle', 0, 0, 60, 20)
    disjoint.transform = [s, s, -s, s, 95, -55]
    const inside = node('rectangle', 10, 10, 20, 20)
    cf.children = [disjoint.id, inside.id]
    doc.nodes = { [cf.id]: cf, [disjoint.id]: disjoint, [inside.id]: inside }
    doc.pages[0].children = [cf.id]

    const rawDisjoint = { x: 80.857864, y: -55, width: 56.568542, height: 56.568542 }
    const single = sketchClippedSelectionBounds(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [disjoint.id] }, rawDisjoint)
    // Must not fall back to the loose AABB intersection { x: 80.86, y: 0, width: 19.14, height: ... }
    // or unclipped raw bounds — a 100% clipped-away layer yields empty clipped bounds (#8143).
    expect(single.clipped).toBe(true)
    expect(single.empty).toBe(true)
    expect(single.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })

    // In a multi-selection with an inside sibling, the disjoint rotated rect contributes zero phantom area
    const multi = sketchClippedSelectionBounds(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [inside.id, disjoint.id] }, { x: 10, y: -55, width: 130, height: 90 })
    expect(multi.clipped).toBe(true)
    expect(multi.bounds).toEqual({ x: 10, y: 10, width: 20, height: 20 })
  })

  test('isolateSelectionWithAncestorClips preserves preceding active sibling masks and respects maskChain breaks', () => {
    const doc = blank('SVG Sibling Mask')
    doc.schemaVersion = 40
    doc.designSystem = { ...emptySystem(), sketchContainers: { sketchDocument: {} } }
    const cf = node('frame', 0, 0, 200, 200); cf.clip = true
    const oldMask = node('ellipse', 0, 0, 50, 50); oldMask.mask = true; oldMask.fills = [paint('#000000')]
    const breaker = node('rectangle', 0, 0, 10, 10); breaker.maskChain = 'break'
    const activeMask = node('ellipse', 20, 20, 100, 100); activeMask.mask = true; activeMask.fills = [paint('#000000')]
    const maskedRect = node('rectangle', 10, 10, 140, 140); maskedRect.fills = [paint('#2563eb')]
    const postBreak = node('rectangle', 120, 120, 30, 30); postBreak.maskChain = 'break'
    const unmaskedRect = node('rectangle', 130, 130, 50, 50); unmaskedRect.fills = [paint('#16a34a')]
    cf.children = [oldMask.id, breaker.id, activeMask.id, maskedRect.id, postBreak.id, unmaskedRect.id]
    doc.nodes = {
      [cf.id]: cf, [oldMask.id]: oldMask, [breaker.id]: breaker,
      [activeMask.id]: activeMask, [maskedRect.id]: maskedRect,
      [postBreak.id]: postBreak, [unmaskedRect.id]: unmaskedRect,
    }
    doc.pages[0].children = [cf.id]

    const isoSingle = isolateSelectionWithAncestorClips(doc, doc.pages[0].id, new Set([maskedRect.id]))
    expect(isoSingle.hasClipShells).toBe(true)
    expect(isoSingle.doc.nodes[cf.id].children).toEqual([activeMask.id, maskedRect.id])

    // Selecting both maskedRect and unmaskedRect retains activeMask and inserts maskChain='break' on unmaskedRect
    const isoBoth = isolateSelectionWithAncestorClips(doc, doc.pages[0].id, new Set([maskedRect.id, unmaskedRect.id]))
    expect(isoBoth.doc.nodes[cf.id].children).toEqual([activeMask.id, maskedRect.id, unmaskedRect.id])
    expect(isoBoth.doc.nodes[unmaskedRect.id].maskChain).toBe('break')

    // End-to-end SVG export retains both ancestor clipPath and sibling mask
    const svg = svgSource(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [maskedRect.id] }, 1)
    expect(svg.source).toContain(`<clipPath id="clip-${cf.id}">`)
    expect(svg.source).toContain('<mask ')
  })
})

// ── #7135: clipboard-semantics.ts pattern remap & empty-if pruning ───────────

describe('#7135 paste-replace pattern source remap and clipboard empty-if pruning', () => {
  test('applyPasteReplaceSemantics remaps pattern sourceNodeId in shared paint styles and instance overrides without cycles', () => {
    const doc = blank('Pattern Replace')
    doc.schemaVersion = 42
    const oldSrc = node('rectangle', 0, 0, 40, 40); oldSrc.fills = [paint('#ef4444')]
    const newSrc = node('rectangle', 60, 0, 40, 40); newSrc.fills = [paint('#22c55e')]
    const box = node('rectangle', 120, 0, 80, 80)
    const masterChild = node('rectangle', 0, 0, 40, 40)
    doc.nodes = { [oldSrc.id]: oldSrc, [newSrc.id]: newSrc, [box.id]: box, [masterChild.id]: masterChild }
    doc.pages[0].children = [oldSrc.id, newSrc.id, box.id, masterChild.id]

    const masterId = createMain(doc, [masterChild.id], doc.pages[0].id)
    const instId = insertInstance(doc, masterId, doc.pages[0].id, { x: 240, y: 0 })
    const childKey = doc.nodes[masterId].children[0]
    doc.nodes[instId].instance!.overrides[childKey] = {
      fills: [{ ...paint('#ffffff', 'pattern'), sourceNodeId: oldSrc.id }],
      strokes: [stroke('#ffffff', 2)],
    }
    ;(doc.nodes[instId].instance!.overrides[childKey].strokes as Array<{ paint: ReturnType<typeof paint> }>)[0].paint = {
      ...paint('#ffffff', 'pattern'),
      sourceNodeId: oldSrc.id,
    }

    const system = doc.designSystem = emptySystem()
    system.styles.patStyle = {
      name: 'Pattern Style',
      kind: 'paint',
      value: [{ ...paint('#ffffff', 'pattern'), sourceNodeId: oldSrc.id }],
      strokes: [{ ...stroke('#ffffff', 2), paint: { ...paint('#ffffff', 'pattern'), sourceNodeId: oldSrc.id } }],
    }
    system.styles.selfCyclicStyle = {
      name: 'Used By NewSrc',
      kind: 'paint',
      value: [{ ...paint('#ffffff', 'pattern'), sourceNodeId: oldSrc.id }],
    }
    box.styleRefs = { fills: 'patStyle' }
    newSrc.styleRefs = { fills: 'selfCyclicStyle' }

    applyPasteReplaceSemantics(doc, oldSrc.id, newSrc.id)
    // Shared paint style & strokes remapped
    expect((doc.designSystem.styles.patStyle.value as Array<{ sourceNodeId?: string }>)[0].sourceNodeId).toBe(newSrc.id)
    expect(doc.designSystem.styles.patStyle.strokes![0].paint.sourceNodeId).toBe(newSrc.id)
    // Instance override fills & strokes remapped
    const ov = doc.nodes[instId].instance!.overrides[childKey]
    expect((ov.fills as Array<{ sourceNodeId?: string }>)[0].sourceNodeId).toBe(newSrc.id)
    expect((ov.strokes as Array<{ paint: { sourceNodeId?: string } }>)[0].paint.sourceNodeId).toBe(newSrc.id)
    // Style referenced by newSrc itself stays blocked to avoid creating a cycle
    expect((doc.designSystem.styles.selfCyclicStyle.value as Array<{ sourceNodeId?: string }>)[0].sourceNodeId).toBe(oldSrc.id)

    // Removing oldSrc after removing cyclic ref validates cleanly
    delete newSrc.styleRefs
    delete doc.designSystem.styles.selfCyclicStyle
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== oldSrc.id)
    delete doc.nodes[oldSrc.id]
    validateDocument(doc)
  })

  test('dropUnavailableClipboardTargets prunes emptied if shells and drops their unused variable dependencies', () => {
    const doc = blank('Empty If Prune')
    doc.schemaVersion = 42
    const btn = node('rectangle', 0, 0, 100, 40)
    const extScreen = node('frame', 200, 0, 300, 400)
    const partialBtn = node('rectangle', 0, 80, 100, 40)
    doc.nodes = { [btn.id]: btn, [extScreen.id]: extScreen, [partialBtn.id]: partialBtn }
    doc.pages[0].children = [btn.id, extScreen.id, partialBtn.id]
    const system = doc.designSystem = emptySystem()
    system.collections.c1 = { name: 'Vars', modes: ['M1'], defaultMode: 'M1' }
    system.activeModes.c1 = 'M1'
    system.variables.flag = { name: 'flag', collection: 'c1', kind: 'boolean', values: { M1: true } }
    system.variables.innerFlag = { name: 'innerFlag', collection: 'c1', kind: 'boolean', values: { M1: true } }
    system.variables.kept = { name: 'kept', collection: 'c1', kind: 'number', values: { M1: 0 } }
    doc.prototype = {
      interactions: {
        [btn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: { kind: 'variable', id: 'flag' },
            thenActions: [{
              kind: 'if',
              expression: { kind: 'variable', id: 'innerFlag' },
              thenActions: [{ kind: 'navigate', target: extScreen.id }],
              elseActions: [],
            }],
            elseActions: [],
          }],
        }],
        [partialBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: { kind: 'variable', id: 'flag' },
            thenActions: [{ kind: 'navigate', target: extScreen.id }],
            elseActions: [{ kind: 'set-variable', target: 'kept', value: 1 }],
          }],
        }],
      },
    }

    const sem = captureClipboardSemantics(doc, [btn], [btn.id], { external: true, rejectExternalTargets: false })
    dropUnavailableClipboardTargets(sem)
    expect(sem.prototype).toBeUndefined()
    expect(sem.variables.size).toBe(0)

    // Partial branch survives and retains both condition flag and surviving branch variable
    const partialSem = captureClipboardSemantics(doc, [partialBtn], [partialBtn.id], { external: true, rejectExternalTargets: false })
    dropUnavailableClipboardTargets(partialSem)
    const remaining = partialSem.prototype!.interactions[partialBtn.id][0].actions
    expect(remaining).toHaveLength(1)
    expect(remaining[0].thenActions).toEqual([])
    expect(remaining[0].elseActions).toHaveLength(1)
    expect([...partialSem.variables].sort()).toEqual(['flag', 'kept'])
  })
})

// ── #7134: sketch-selection-export.ts single-page proto, patterns, comments ──

describe('#7134 single-page instance proto overrides, Sketch pattern closure, and unanchored comments', () => {
  test('pageSketchDocument and pageFdDocument prune cross-page instance override prototypeInteractions instead of crashing', () => {
    const doc = blank('Cross-page Instance Override')
    doc.schemaVersion = 42
    const samePageTarget = node('frame', 240, 0, 120, 120)
    const btnTemplate = node('rectangle', 0, 0, 80, 32)
    const targetOnPage2 = node('frame', 0, 0, 120, 120)
    doc.nodes = {
      [samePageTarget.id]: samePageTarget,
      [btnTemplate.id]: btnTemplate,
      [targetOnPage2.id]: targetOnPage2,
    }
    doc.pages[0].children = [samePageTarget.id, btnTemplate.id]
    const page2 = { id: uid(), name: 'Page 2', children: [targetOnPage2.id], background: '#ffffff' }
    doc.pages.push(page2)

    const masterId = createMain(doc, [btnTemplate.id], doc.pages[0].id)
    const instOnlyCrossId = insertInstance(doc, masterId, doc.pages[0].id, { x: 400, y: 0 })
    const instMixedId = insertInstance(doc, masterId, doc.pages[0].id, { x: 520, y: 0 })
    const btnKey = doc.nodes[masterId].children[0]
    const clip2 = createClip(doc, page2.id, [targetOnPage2.id])
    doc.animations = [clip2]

    // Note: doc.prototype is intentionally undefined to verify pruning still runs!
    doc.nodes[instOnlyCrossId].instance!.overrides[btnKey] = {
      name: 'Preserved Override Name',
      prototypeInteractions: [{
        trigger: 'click',
        actions: [
          { kind: 'navigate', target: targetOnPage2.id },
          { kind: 'play-animation', clipId: clip2.id },
        ],
      }],
    }
    doc.nodes[instMixedId].instance!.overrides[btnKey] = {
      prototypeInteractions: [{
        trigger: 'click',
        actions: [
          { kind: 'navigate', target: samePageTarget.id },
          { kind: 'navigate', target: targetOnPage2.id },
        ],
      }],
    }
    validateDocument(doc)

    for (const exported of [
      pageSketchDocument(doc, doc.pages[0].id, 'p1'),
      pageFdDocument(doc, doc.pages[0].id, 'p1'),
    ]) {
      validateDocument(exported)
      expect(exported.nodes[targetOnPage2.id]).toBeUndefined()
      const onlyCrossOv = exported.nodes[instOnlyCrossId].instance!.overrides[btnKey]
      expect(onlyCrossOv?.name).toBe('Preserved Override Name')
      expect(onlyCrossOv?.prototypeInteractions).toBeUndefined()
      const mixedOv = exported.nodes[instMixedId].instance!.overrides[btnKey]
      expect(mixedOv?.prototypeInteractions).toEqual([
        expect.objectContaining({
          actions: [expect.objectContaining({ kind: 'navigate', target: samePageTarget.id })],
        }),
      ])
    }

    const [sketchBytes] = export_sketch_report_json(JSON.stringify(pageSketchDocument(doc, doc.pages[0].id, 'p1')))
    expect(sketchBytes.length).toBeGreaterThan(0)
  })

  test('selectedSketchDocument and pageSketchDocument pull transitive pattern source layers onto Pattern sources page', () => {
    const doc = blank('Sketch Pattern Closure')
    doc.schemaVersion = 42
    const src2 = node('rectangle', 0, 0, 20, 20); src2.fills = [paint('#f59e0b')]
    const src1 = node('rectangle', 40, 0, 40, 40)
    src1.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: src2.id }]
    const box = node('rectangle', 100, 0, 80, 80)
    box.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: src1.id }]
    doc.nodes = { [src2.id]: src2, [src1.id]: src1, [box.id]: box }
    doc.pages[0].children = [box.id]
    const page2 = { id: uid(), name: 'Sources', children: [src1.id, src2.id], background: '#ffffff' }
    doc.pages.push(page2)
    validateDocument(doc)

    const selSketch = selectedSketchDocument(doc, [box.id], 'box', doc.pages[0].id)
    validateDocument(selSketch)
    expect(selSketch.pages[0].children).toEqual([box.id])
    expect(selSketch.nodes[src1.id]).toBeDefined()
    expect(selSketch.nodes[src2.id]).toBeDefined()
    expect(selSketch.nodes[box.id].fills[0].sourceNodeId).toBe(src1.id)

    const pageSketch = pageSketchDocument(doc, doc.pages[0].id, 'p1')
    validateDocument(pageSketch)
    expect(pageSketch.pages[0].children).toEqual([box.id])
    expect(pageSketch.nodes[src1.id]).toBeDefined()
    expect(pageSketch.nodes[src2.id]).toBeDefined()
  })

  test('selectedFigDocument scopes unanchored reviews to selected layer world bounds while pageFdDocument keeps whole-page reviews', () => {
    const doc = blank('Review Scope')
    doc.schemaVersion = 43
    const f1 = node('frame', 0, 0, 100, 100); f1.name = 'F1'
    const f2 = node('frame', 500, 0, 100, 100); f2.name = 'F2'
    const f3 = node('frame', 1000, 0, 100, 100); f3.name = 'F3'
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3 }
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.designSystem = {
      ...emptySystem(),
      annotationCategories: [
        { id: 'cat-f1', label: 'F1', color: '#22c55e' },
        { id: 'cat-f2', label: 'F2', color: '#ef4444' },
      ],
    }
    const pageId = doc.pages[0].id
    doc.reviews = [
      {
        id: 'on-f1', pageId, position: { x: 50, y: 50 }, kind: 'comment', resolved: false,
        category: { id: 'cat-f1', label: 'F1', color: '#22c55e' },
        messages: [{ id: 'm1', author: 'QA', text: 'On F1', createdAt: 1 }],
      },
      {
        id: 'on-f2', pageId, position: { x: 550, y: 50 }, kind: 'comment', resolved: false,
        category: { id: 'cat-f2', label: 'F2', color: '#ef4444' },
        messages: [{ id: 'm2', author: 'QA', text: 'On F2', createdAt: 2 }],
      },
      {
        id: 'empty-canvas', pageId, position: { x: 300, y: 50 }, kind: 'comment', resolved: false,
        messages: [{ id: 'm3', author: 'QA', text: 'Canvas note', createdAt: 3 }],
      },
    ]
    validateDocument(doc)

    // Single frame selection keeps only comment inside F1 and prunes F2's annotation category
    const selF1 = selectedFigDocument(doc, [f1.id], 'f1', pageId)
    expect(selF1.reviews?.map(r => r.id)).toEqual(['on-f1'])
    expect(selF1.designSystem?.annotationCategories?.map(c => c.id)).toEqual(['cat-f1'])

    // Disjoint multi-selection [F1, F3] must NOT leak comment on unselected F2 in the gap between them
    const selF1F3 = selectedFdDocument(doc, [f1.id, f3.id], 'f1-f3', pageId)
    expect(selF1F3.reviews?.map(r => r.id)).toEqual(['on-f1'])

    // Whole-page export retains every unanchored comment on the page
    const fullPage = pageFdDocument(doc, pageId, 'full-page')
    expect(fullPage.reviews?.map(r => r.id)).toEqual(['on-f1', 'on-f2', 'empty-canvas'])
  })
})
