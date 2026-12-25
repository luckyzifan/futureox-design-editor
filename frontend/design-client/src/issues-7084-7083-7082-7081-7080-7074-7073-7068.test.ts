// Regression tests for #7084, #7083, #7082, #7081, #7080, #7074, #7073, and #7068.
// Real Rust WASM Editor & pure unit contracts; no native Electron GPU window run claimed.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { bundledImportFonts } from './bundled-import-fonts'
import { defaultColorSettings } from './color'
import {
  createMain,
  insertInstance,
  instanceHasChanges,
  pushInstanceChanges,
  stampKeys,
} from './components'
import { assignSlot, declareSlot } from './component-slots'
import { effectiveVariableModesForNode, emptySystem, setNodeVariableMode } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { executeFitFrameContent } from './editor-fit-frame-content'
import { Editor } from './engine'
import { splitFamilyAndStyle } from './font-family-groups'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import type { KernelOptions } from './kernel/client'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'
import { parseRichTextHtml, parseRichTextRtf } from './rich-text-paste'
import { flattenSelectionToBitmap } from './sketch-flatten-bitmap'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { sizeSelectionToFill } from './sketch-sizing-commands'
import { createSketchSwatch, setSketchColorModes, SKETCH_COLORS_COLLECTION, syncSketchSwatchTables } from './sketch-swatch'

const editors: Editor[] = []
const restores: (() => void)[] = []

function track(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function overrideGlobal<K extends keyof typeof globalThis>(key: K, value: (typeof globalThis)[K]) {
  const hadOwn = Object.hasOwn(globalThis, key)
  const prev = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  restores.push(() => {
    if (hadOwn && prev) Object.defineProperty(globalThis, key, prev)
    else delete (globalThis as Record<string, unknown>)[key as string]
  })
}

let cachedFontBase64 = ''
function notoBase64(): string {
  if (!cachedFontBase64) {
    cachedFontBase64 = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')
  }
  return cachedFontBase64
}

class RealWasmExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  private terminated = false
  postMessage(request: { id: number; document?: string; options: KernelOptions }) {
    queueMicrotask(() => {
      if (this.terminated) return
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

beforeEach(() => {
  interfacePreference.reset()
})

afterEach(() => {
  editors.splice(0).forEach(ed => ed.dispose())
  while (restores.length) restores.pop()?.()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

// ── #7084: Sketch Size to Fill in CSS Grid & stale-bounds Group ──────────────

describe('#7084 sketch-sizing-commands Size to Fill (CSS Grid & Group bounds)', () => {
  test('CSS Grid child fills its grid cell via layout sizing instead of container bounds & fixed lock', () => {
    const doc = blank('Grid Size to Fill')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 400, 300)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      gap: 0,
      lineGap: 0,
      padding: [0, 0, 0, 0],
      columns: 2,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
    }
    const item = node('rectangle', 0, 0, 60, 40)
    item.sizing = {
      ...defaultSizing(),
      width: 'relative',
      widthRatio: 0.3,
      height: 'fixed',
      columnStart: 1,
      rowStart: 1,
      columnSpan: 1,
      rowSpan: 1,
    }
    const absItem = node('rectangle', 10, 10, 50, 30)
    absItem.sizing = { ...defaultSizing(), absolute: true, width: 'fixed', height: 'fixed' }
    grid.children = [item.id, absItem.id]
    doc.nodes = { [grid.id]: grid, [item.id]: item, [absItem.id]: absItem }
    doc.pages[0].children = [grid.id]

    const ed = track(doc)
    ed.select([item.id])
    expect(sizeSelectionToFill(ed, ['width', 'height'])).toBe(true)

    const afterItem = ed.state.doc.nodes[item.id]
    expect(afterItem.sizing?.width).toBe('fill')
    expect(afterItem.sizing?.height).toBe('fill')
    expect(afterItem.sizing?.widthRatio).toBeUndefined()
    expect(afterItem.sizing?.columnStart).toBe(1)
    expect(afterItem.sizing?.rowStart).toBe(1)
    expect(afterItem.width).toBeCloseTo(200, 2)
    expect(afterItem.height).toBeCloseTo(150, 2)

    // An ignore-layout (absolute) child inside the grid still expands geometrically to the container.
    ed.select([absItem.id])
    expect(sizeSelectionToFill(ed, ['width', 'height'])).toBe(true)
    const afterAbs = ed.state.doc.nodes[absItem.id]
    expect(afterAbs.width).toBeCloseTo(400, 2)
    expect(afterAbs.height).toBeCloseTo(300, 2)
    expect(afterAbs.sizing?.width).toBe('fixed')
    expect(afterAbs.sizing?.height).toBe('fixed')
  })

  test('Group child fills actual child content bounds even when group.width/height are stale and offset', () => {
    const doc = blank('Group Size to Fill')
    const group = node('group', 50, 50, 100, 100) // stale width/height
    const a = node('rectangle', 20, 30, 40, 40)
    const b = node('rectangle', 260, 160, 40, 40)
    // True local bounds of group: x=20..300 (w=280), y=30..200 (h=170)
    group.children = [a.id, b.id]
    doc.nodes = { [group.id]: group, [a.id]: a, [b.id]: b }
    doc.pages[0].children = [group.id]

    const ed = track(doc)
    ed.select([a.id])
    expect(sizeSelectionToFill(ed, ['width', 'height'])).toBe(true)

    const afterA = ed.state.doc.nodes[a.id]
    expect(afterA.transform[4]).toBeCloseTo(20, 4)
    expect(afterA.transform[5]).toBeCloseTo(30, 4)
    expect(afterA.width).toBeCloseTo(280, 4)
    expect(afterA.height).toBeCloseTo(170, 4)
  })
})

// ── #7083: Paste Over Selection sizing & animated master component ───────────

describe('#7083 paste-over-selection sizing contracts and animated component instancing', () => {
  test('relative sizing pasted into auto-layout clears widthRatio; grid child pasted into stack strips grid placement; relative pasted into plain frame stays relative', () => {
    // 1. Source with Sketch Relative sizing
    const srcRelDoc = blank('src-rel')
    srcRelDoc.schemaVersion = 38
    const srcFrame = node('frame', 0, 0, 200, 200)
    const relRect = node('rectangle', 0, 0, 100, 50)
    relRect.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
    srcFrame.children = [relRect.id]
    srcRelDoc.nodes = { [srcFrame.id]: srcFrame, [relRect.id]: relRect }
    srcRelDoc.pages[0].children = [srcFrame.id]
    const srcRelEd = track(srcRelDoc)
    srcRelEd.select([relRect.id])
    const relPacket = srcRelEd.exportClipboard() ?? ''

    // 2. Source with CSS Grid child placement
    const srcGridDoc = blank('src-grid')
    srcGridDoc.schemaVersion = 38
    const srcGrid = node('frame', 0, 0, 400, 400)
    srcGrid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 4,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
    }
    const gridChild = node('rectangle', 0, 0, 100, 100)
    gridChild.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'fill',
      columnStart: 2,
      rowStart: 2,
      columnSpan: 2,
      rowSpan: 2,
      justifySelf: 'center',
    }
    srcGrid.children = [gridChild.id]
    srcGridDoc.nodes = { [srcGrid.id]: srcGrid, [gridChild.id]: gridChild }
    srcGridDoc.pages[0].children = [srcGrid.id]
    const srcGridEd = track(srcGridDoc)
    srcGridEd.select([gridChild.id])
    const gridPacket = srcGridEd.exportClipboard() ?? ''

    // Destination: horizontal auto-layout stack + plain non-layout Sketch frame
    const dstDoc = blank('dst')
    dstDoc.schemaVersion = 15
    const stack = node('frame', 0, 0, 400, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal' }
    const stackChild = node('rectangle', 0, 0, 80, 60)
    stack.children = [stackChild.id]

    const plainFrame = node('frame', 0, 300, 400, 200)
    const plainChild = node('rectangle', 20, 20, 80, 60)
    plainFrame.children = [plainChild.id]

    dstDoc.nodes = {
      [stack.id]: stack,
      [stackChild.id]: stackChild,
      [plainFrame.id]: plainFrame,
      [plainChild.id]: plainChild,
    }
    dstDoc.pages[0].children = [stack.id, plainFrame.id]
    const dstEd = track(dstDoc)

    // Relative -> auto-layout: absolute + fixed, NO orphan widthRatio
    const plan1 = planPasteOverSelection(dstEd.state.doc, dstEd.state.page, [stackChild.id], relPacket, 'figma-like')
    const r1 = dstEd.change('paste rel->stack', d => applyPasteOverPlan(d, dstEd.state.doc, plan1.document), plan1.selection)
    expect(r1.status).toBe('committed')
    const pastedRelInStack = dstEd.state.doc.nodes[plan1.selection[0]]
    expect(pastedRelInStack.sizing).toMatchObject({ absolute: true, width: 'fixed', height: 'fixed' })
    expect(pastedRelInStack.sizing?.widthRatio).toBeUndefined()
    expect(pastedRelInStack.sizing?.heightRatio).toBeUndefined()

    // Grid child -> horizontal stack: preserves fill/fill, strips all 5 zombie grid properties
    const plan2 = planPasteOverSelection(dstEd.state.doc, dstEd.state.page, [stackChild.id], gridPacket, 'figma-like')
    const r2 = dstEd.change('paste grid->stack', d => applyPasteOverPlan(d, dstEd.state.doc, plan2.document), plan2.selection)
    expect(r2.status).toBe('committed')
    const pastedGridInStack = dstEd.state.doc.nodes[plan2.selection[0]]
    expect(pastedGridInStack.sizing?.width).toBe('fill')
    expect(pastedGridInStack.sizing?.height).toBe('fill')
    expect(pastedGridInStack.sizing?.columnStart).toBeUndefined()
    expect(pastedGridInStack.sizing?.rowStart).toBeUndefined()
    expect(pastedGridInStack.sizing?.justifySelf).toBeUndefined()
    expect(pastedGridInStack.sizing?.columnSpan).toBe(1)
    expect(pastedGridInStack.sizing?.rowSpan).toBe(1)

    // Relative -> plain non-layout Frame: preserves width='relative' with recomputed widthRatio
    const plan3 = planPasteOverSelection(dstEd.state.doc, dstEd.state.page, [plainChild.id], relPacket, 'sketch-like')
    const r3 = dstEd.change('paste rel->plain', d => applyPasteOverPlan(d, dstEd.state.doc, plan3.document), plan3.selection)
    expect(r3.status).toBe('committed')
    const pastedRelInPlain = dstEd.state.doc.nodes[plan3.selection[0]]
    expect(pastedRelInPlain.sizing?.width).toBe('relative')
    expect(pastedRelInPlain.sizing?.widthRatio).toBeCloseTo(100 / 400, 6)
    expect(() => validateDocument(dstEd.state.doc)).not.toThrow()
  })

  test('animated main component pasted over a frame inserts an instance instead of a duplicate raw master', () => {
    const doc = blank('Animated Master Paste Over')
    doc.schemaVersion = 15
    const master = node('frame', 20, 20, 120, 60)
    master.name = 'AnimatedMaster'
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 10, 10, 40, 20)
    master.children = [child.id]

    const cardFrame = node('frame', 300, 40, 260, 180)
    cardFrame.name = 'CardFrame'

    doc.nodes = { [master.id]: master, [child.id]: child, [cardFrame.id]: cardFrame }
    doc.pages[0].children = [master.id, cardFrame.id]
    stampKeys(doc, master.id)
    doc.animations = [createClip(doc, doc.pages[0].id, [master.id])]

    const ed = track(doc)
    ed.select([master.id])
    const packet = ed.exportClipboard() ?? ''
    const before = ed.state.doc

    const plan = planPasteOverSelection(before, ed.state.page, [cardFrame.id], packet, 'figma-like')
    const res = ed.change('paste animated master', d => applyPasteOverPlan(d, before, plan.document), plan.selection)
    expect(res.status).toBe('committed')

    const after = ed.state.doc
    const pastedRoot = after.nodes[plan.selection[0]]
    expect(after.nodes[cardFrame.id].children).toContain(pastedRoot.id)
    const inner = pastedRoot.kind === 'group' ? after.nodes[pastedRoot.children[0]] : pastedRoot
    expect(inner.instance?.componentId).toBe(master.id)
    expect(inner.component).toBeUndefined()
    expect(after.animations?.some(clip => clip.tracks.some(t => t.nodeId === inner.id))).toBe(true)
    expect(() => validateDocument(after)).not.toThrow()

    ed.undo()
    expect(ed.state.doc).toEqual(before)
  })
})

// ── #7082: Font style toggle camelCase weight matching & async race ──────────

describe('#7082 font-style-toggle compound weights, async race guards, and clean italic toggle', () => {
  test('splitFamilyAndStyle keeps compound weights in the base family and Cmd+B picks 600/800 with matching weight', () => {
    expect(splitFamilyAndStyle('Acme Sans Semi Bold', 'AcmeSans-SemiBold')).toEqual({
      family: 'Acme Sans',
      style: 'Semi Bold',
      weight: 600,
      italic: false,
    })
    expect(splitFamilyAndStyle('Acme Sans Extra Bold', 'AcmeSans-ExtraBold')).toEqual({
      family: 'Acme Sans',
      style: 'Extra Bold',
      weight: 800,
      italic: false,
    })

    const data = notoBase64()
    const doc = blank('Compound Weight Toggle')
    doc.fonts = {
      'f-reg': { family: 'Acme Sans', postscript: 'AcmeSans-Regular', data },
      'f-semi': { family: 'Acme Sans', postscript: 'AcmeSans-SemiBold', data },
      'f-black': { family: 'Acme Sans', postscript: 'AcmeSans-Black', data },
    }
    const text = node('text', 0, 0, 200, 40)
    text.text = 'Hello'
    text.textStyle = { ...defaultTextStyle(), fontId: 'f-reg', weight: 400 }
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]

    const ed = track(doc)
    expect(applyCanvasBoldItalicToggle(ed, [text.id], 'bold', '切换加粗')).toBe(true)
    expect(ed.state.doc.nodes[text.id].textStyle?.fontId).toBe('f-semi')
    expect(ed.state.doc.nodes[text.id].textStyle?.weight).toBe(600)

    // Toggling off returns to Regular (400)
    expect(applyCanvasBoldItalicToggle(ed, [text.id], 'bold', '切换加粗')).toBe(true)
    expect(ed.state.doc.nodes[text.id].textStyle?.fontId).toBe('f-reg')
    expect(ed.state.doc.nodes[text.id].textStyle?.weight).toBe(400)

    // ExtraBold (800) only sibling writes weight 800
    const doc800 = blank('ExtraBold Toggle')
    doc800.fonts = {
      'f-reg': { family: 'Acme Sans', postscript: 'AcmeSans-Regular', data },
      'f-extra': { family: 'Acme Sans', postscript: 'AcmeSans-ExtraBold', data },
    }
    const t2 = node('text', 0, 0, 200, 40)
    t2.text = 'Extra'
    t2.textStyle = { ...defaultTextStyle(), fontId: 'f-reg', weight: 400 }
    doc800.nodes = { [t2.id]: t2 }
    doc800.pages[0].children = [t2.id]
    const ed2 = track(doc800)
    expect(applyCanvasBoldItalicToggle(ed2, [t2.id], 'bold', '切换加粗')).toBe(true)
    expect(ed2.state.doc.nodes[t2.id].textStyle?.fontId).toBe('f-extra')
    expect(ed2.state.doc.nodes[t2.id].textStyle?.weight).toBe(800)

    // Turning italic OFF deletes the italic own key on colored textRuns
    const docItalic = blank('Italic Key Clean')
    docItalic.schemaVersion = 27
    const ti = node('text', 0, 0, 200, 40)
    ti.text = 'Color'
    ti.textStyle = { ...defaultTextStyle() }
    ti.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
    docItalic.nodes = { [ti.id]: ti }
    docItalic.pages[0].children = [ti.id]
    const edItalic = track(docItalic)
    expect(applyCanvasBoldItalicToggle(edItalic, [ti.id], 'italic', '切换斜体')).toBe(true)
    expect(edItalic.state.doc.nodes[ti.id].textRuns?.[0]?.italic).toBe(true)
    expect(applyCanvasBoldItalicToggle(edItalic, [ti.id], 'italic', '切换斜体')).toBe(true)
    const runAfterOff = edItalic.state.doc.nodes[ti.id].textRuns?.[0]
    expect(runAfterOff).toBeDefined()
    expect(Object.keys(runAfterOff ?? {})).not.toContain('italic')
  })

  test('async bundled font load respects ancestor lock, stale bold-off toggle, and never merges into unrelated undo steps', async () => {
    // Pick a static bundled family with both Regular and Bold faces that needs fetch loading.
    const regularFace = bundledImportFonts.find(
      f => !f.variable && f.style === 'Regular' &&
        bundledImportFonts.some(b => !b.variable && b.family === f.family && b.style === 'Bold'),
    )
    expect(regularFace).toBeDefined()
    const boldFace = bundledImportFonts.find(
      b => !b.variable && b.family === regularFace?.family && b.style === 'Bold',
    )
    expect(boldFace).toBeDefined()
    const regFontId = `${regularFace?.sha}-0`
    const boldFontId = `${boldFace?.sha}-0`

    let resolveFetch: (() => void) | undefined
    const pendingFetch = new Promise<void>(resolve => { resolveFetch = resolve })
    const rawBytes = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
    overrideGlobal('fetch', (async () => {
      await pendingFetch
      return new Response(new Uint8Array(rawBytes), { status: 200 })
    }) as typeof fetch)

    const doc = blank('Async Bold Race')
    doc.fonts = {
      [regFontId]: {
        family: regularFace?.family ?? 'Test',
        postscript: regularFace?.postscript,
        data: notoBase64(),
      },
    }
    const parentFrame = node('frame', 0, 0, 300, 200)
    const text = node('text', 20, 20, 180, 40)
    text.text = 'Race'
    text.textStyle = { ...defaultTextStyle(), fontId: regFontId, weight: 400 }
    parentFrame.children = [text.id]
    const otherRect = node('rectangle', 400, 20, 80, 60)
    doc.nodes = { [parentFrame.id]: parentFrame, [text.id]: text, [otherRect.id]: otherRect }
    doc.pages[0].children = [parentFrame.id, otherRect.id]

    const ed = track(doc)
    // 1. Toggle bold ON (starts async load for boldFontId)
    expect(applyCanvasBoldItalicToggle(ed, [text.id], 'bold', '切换加粗')).toBe(true)
    expect(ed.state.doc.nodes[text.id].textStyle?.weight).toBe(700)
    // 2. Toggle bold OFF before load resolves
    expect(applyCanvasBoldItalicToggle(ed, [text.id], 'bold', '切换加粗')).toBe(true)
    expect(ed.state.doc.nodes[text.id].textStyle?.weight).toBe(400)
    // 3. Lock parent frame and move unrelated rectangle
    ed.update([parentFrame.id], { locked: true })
    ed.update([otherRect.id], { transform: [1, 0, 0, 1, 555, 20] })
    // 4. Resolve async font load and drain microtasks
    resolveFetch?.()
    await new Promise(resolve => setTimeout(resolve, 25))

    // Stale bold font MUST NOT overwrite textFontId and MUST NOT pollute otherRect's undo entry.
    expect(ed.state.doc.nodes[text.id].textStyle?.fontId).toBe(regFontId)
    expect(ed.state.doc.nodes[text.id].textStyle?.weight).toBe(400)
    expect(ed.state.doc.nodes[otherRect.id].transform[4]).toBe(555)
    expect(ed.state.doc.fonts?.[boldFontId]).toBeUndefined()

    ed.undo()
    expect(ed.state.doc.nodes[otherRect.id].transform[4]).toBe(400)
    expect(ed.state.doc.nodes[text.id].textStyle?.fontId).toBe(regFontId)

    // Intervening unrelated move while text stays bold & unlocked must NOT merge font swap into move undo step.
    const regularFace2 = bundledImportFonts.find(
      f => !f.variable && f.style === 'Regular' && f.family !== regularFace?.family &&
        bundledImportFonts.some(b => !b.variable && b.family === f.family && b.style === 'Bold'),
    )
    expect(regularFace2).toBeDefined()
    const boldFace2 = bundledImportFonts.find(
      b => !b.variable && b.family === regularFace2?.family && b.style === 'Bold',
    )
    expect(boldFace2).toBeDefined()
    const reg2Id = `${regularFace2?.sha}-0`
    const bold2Id = `${boldFace2?.sha}-0`

    let resolveFetch2: (() => void) | undefined
    const pendingFetch2 = new Promise<void>(resolve => { resolveFetch2 = resolve })
    overrideGlobal('fetch', (async () => {
      await pendingFetch2
      return new Response(new Uint8Array(rawBytes), { status: 200 })
    }) as typeof fetch)

    const doc2 = blank('Async Bold Separate Undo')
    doc2.fonts = {
      [reg2Id]: {
        family: regularFace2?.family ?? 'Test2',
        postscript: regularFace2?.postscript,
        data: notoBase64(),
      },
    }
    const t2 = node('text', 0, 0, 160, 40)
    t2.text = 'KeepBold'
    t2.textStyle = { ...defaultTextStyle(), fontId: reg2Id, weight: 400 }
    const box2 = node('rectangle', 300, 0, 50, 50)
    doc2.nodes = { [t2.id]: t2, [box2.id]: box2 }
    doc2.pages[0].children = [t2.id, box2.id]
    const ed2 = track(doc2)

    expect(applyCanvasBoldItalicToggle(ed2, [t2.id], 'bold', '切换加粗')).toBe(true)
    ed2.update([box2.id], { transform: [1, 0, 0, 1, 480, 0] })
    resolveFetch2?.()
    await new Promise(resolve => setTimeout(resolve, 25))

    expect(ed2.state.doc.nodes[t2.id].textStyle?.fontId).toBe(bold2Id)
    expect(ed2.state.doc.nodes[box2.id].transform[4]).toBe(480)
    // First undo reverts only the deferred font swap, NOT the unrelated rectangle move!
    ed2.undo()
    expect(ed2.state.doc.nodes[box2.id].transform[4]).toBe(480)
    expect(ed2.state.doc.nodes[t2.id].textStyle?.fontId).toBe(reg2Id)
    // Second undo reverts the rectangle move!
    ed2.undo()
    expect(ed2.state.doc.nodes[box2.id].transform[4]).toBe(300)
  })
})

// ── #7081: Fit to Content on resized auto-layout & Smart Layout instances ────

describe('#7081 executeFitFrameContent on resized auto-layout & Smart Layout component instances', () => {
  test('resized auto-layout instance shrinks to content size instead of bouncing back to master size', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('AutoLayout Instance Fit')
    const master = node('frame', 0, 0, 200, 100)
    master.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
    master.component = { variants: {}, properties: {} }
    const chip = node('rectangle', 10, 10, 60, 40)
    master.children = [chip.id]
    doc.nodes = { [master.id]: master, [chip.id]: chip }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 0 })
    const ed = track(doc)
    ed.update([instId], { width: 320, height: 180 })
    expect(ed.state.doc.nodes[instId].width).toBe(320)
    expect(ed.state.doc.nodes[instId].height).toBe(180)
    expect(ed.state.doc.nodes[instId].instance?.overrides.$root).toEqual({ width: 320, height: 180 })

    ed.select([instId])
    executeFitFrameContent(ed, ed.state.doc, () => [])

    const after = ed.state.doc.nodes[instId]
    expect(after.width).toBeCloseTo(80, 4)
    expect(after.height).toBeCloseTo(60, 4)
    expect(after.instance?.overrides.$root).toEqual({ width: 80, height: 60 })

    ed.undo()
    expect(ed.state.doc.nodes[instId].width).toBe(320)
    expect(ed.state.doc.nodes[instId].height).toBe(180)

    // When fitted width matches master width (200) while fitted height differs (60),
    // only $root.width is cleared and $root.height is retained.
    const docPartial = blank('AutoLayout Partial Master Match')
    const m2 = node('frame', 0, 0, 200, 100)
    m2.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
    m2.component = { variants: {}, properties: {} }
    const wideChip = node('rectangle', 10, 10, 180, 40) // fitted width = 200 === master.width, height = 60 !== 100
    m2.children = [wideChip.id]
    docPartial.nodes = { [m2.id]: m2, [wideChip.id]: wideChip }
    docPartial.pages[0].children = [m2.id]
    stampKeys(docPartial, m2.id)
    const inst2 = insertInstance(docPartial, m2.id, docPartial.pages[0].id, { x: 300, y: 0 })
    const ed2 = track(docPartial)
    ed2.update([inst2], { width: 320, height: 180 })
    ed2.select([inst2])
    executeFitFrameContent(ed2, ed2.state.doc, () => [])
    expect(ed2.state.doc.nodes[inst2].width).toBeCloseTo(200, 4)
    expect(ed2.state.doc.nodes[inst2].height).toBeCloseTo(60, 4)
    expect(ed2.state.doc.nodes[inst2].instance?.overrides.$root).toEqual({ height: 60 })
  })

  test('single-axis Smart Layout instance accounts for child leading offset and preserves untouched cross-axis override', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('SmartLayout Instance Fit')
    const master = node('frame', 0, 0, 200, 100)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 20, 20, 60, 40)
    master.children = [child.id]
    doc.nodes = { [master.id]: master, [child.id]: child }
    doc.pages[0].children = [master.id]
    setSketchNodeBinding(doc, master, 'sketchSmartLayout', JSON.stringify({
      axis: 0,
      anchor: 0,
      leading: 10,
      trailing: 10,
    }))
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 0 })
    const ed = track(doc)
    ed.update([instId], { width: 300, height: 150 })
    expect(ed.state.doc.nodes[instId].instance?.overrides.$root).toEqual({ width: 300, height: 150 })

    ed.select([instId])
    executeFitFrameContent(ed, ed.state.doc, () => [])

    const after = ed.state.doc.nodes[instId]
    // Child spans x=20..80, trailing=10 -> width=90 (not 80), and untouched height stays 150!
    expect(after.width).toBeCloseTo(90, 4)
    expect(after.height).toBeCloseTo(150, 4)
    expect(after.instance?.overrides.$root).toEqual({ width: 90, height: 150 })
  })
})

// ── #7080: Rich-text HTML/RTF parsing & Display P3 canvas paste ──────────────

describe('#7080 rich-text HTML/RTF parsing and Display P3 canvas paste', () => {
  test('HTML parser handles > inside quoted attrs, collapses indentation while keeping blank lines, parses tables/mark/small and Chrome text-decoration: none solid', () => {
    const quotedGt = parseRichTextHtml(
      '<a title="a > b" href="https://example.com">Docs</a> and <span data-expr="x > 0" style="color: #ff0000">Red</span>',
    )
    expect(quotedGt?.text).toBe('Docs and Red')
    expect(quotedGt?.runs).toEqual([
      { start: 0, end: 4, link: 'https://example.com' },
      { start: 9, end: 12, color: '#ff0000' },
    ])

    const indented = parseRichTextHtml('<div>\n  <b>Hello</b>\n  <span>World</span>\n</div>')
    expect(indented?.text).toBe('Hello World')
    expect(indented?.runs).toEqual([{ start: 0, end: 5, weight: 700 }])

    expect(parseRichTextHtml('Para 1<br><br>Para 2')?.text).toBe('Para 1\n\nPara 2')
    expect(parseRichTextHtml('<p>Para 1</p><p><br></p><p>Para 2</p>')?.text).toBe('Para 1\n\nPara 2')
    expect(parseRichTextHtml('<pre>  code 1\n\n  code 2</pre>')?.text).toBe('  code 1\n\n  code 2')

    const table = parseRichTextHtml(
      '<table><tr><td style="color:#ff0000;font-weight:700">Price</td><td>$99</td></tr></table>',
    )
    expect(table?.text).toBe('Price\t$99')
    expect(table?.runs).toEqual([{ start: 0, end: 5, weight: 700, color: '#ff0000' }])

    const markSmall = parseRichTextHtml('<mark style="color:#112233">Hi</mark> <small style="font-size:10px">Note</small>')
    expect(markSmall?.text).toBe('Hi Note')
    expect(markSmall?.runs).toEqual([
      { start: 0, end: 2, color: '#112233' },
      { start: 3, end: 7, fontSize: 10 },
    ])

    const chromeDeco = parseRichTextHtml('<u>Under <span style="text-decoration: none solid rgb(0, 0, 0)">Plain</span></u>')
    expect(chromeDeco?.text).toBe('Under Plain')
    expect(chromeDeco?.runs).toEqual([{ start: 0, end: 6, underline: true }])
  })

  test('RTF parser decodes Win-1252 0x80-0x9F quotes/dashes, parses HYPERLINK fields safely, and restores style after skipped groups', () => {
    const win1252 = parseRichTextRtf('{\\rtf1\\ansi\\ansicpg1252 {\\b \\\'93Hello\\\'94 \\\'97 \\\'80100}}')
    expect(win1252?.text).toBe('\u201cHello\u201d \u2014 \u20ac100')
    expect(win1252?.runs).toEqual([{ start: 0, end: win1252?.text.length ?? 0, weight: 700 }])

    const macRoman = parseRichTextRtf('{\\rtf1\\mac \\\'d2Mac\\\'d3 \\\'d1 \\\'db50}')
    expect(macRoman?.text).toBe('\u201cMac\u201d \u2014 \u20ac50')

    const hyperlink = parseRichTextRtf(
      '{\\rtf1\\ansi Visit {\\field{\\*\\fldinst HYPERLINK "https://example.com"}{\\fldrslt Example}}}',
    )
    expect(hyperlink?.text).toBe('Visit Example')
    expect(hyperlink?.runs).toEqual([{ start: 6, end: 13, link: 'https://example.com' }])

    const unsafeLink = parseRichTextRtf(
      '{\\rtf1\\ansi {\\field{\\*\\fldinst HYPERLINK "javascript:alert(1)"}{\\fldrslt SafeText}}}',
    )
    expect(unsafeLink?.text).toBe('SafeText')
    expect(unsafeLink?.runs).toEqual([])

    const skippedRestore = parseRichTextRtf('{\\rtf1\\ansi {\\i\\info metadata}Plain}')
    expect(skippedRestore?.text).toBe('Plain')
    expect(skippedRestore?.runs).toEqual([])
  })

  test('paste-as-rich-text with Display P3 color succeeds on both unmanaged sRGB and Display P3 managed documents', async () => {
    const p3Html = '<span style="color: color(display-p3 1 0.2 0.1)">P3</span> <a href="https://example.com">Link</a>'
    overrideGlobal('navigator', {
      clipboard: {
        read: async () => [{
          types: ['text/html', 'text/plain'],
          getType: async (type: string) => new Blob([type === 'text/html' ? p3Html : 'P3 Link'], { type }),
        }],
      },
    } as unknown as Navigator)

    // Unmanaged sRGB canvas: must not crash and must paste 1 text layer
    const srgbEd = track(blank('sRGB Canvas'))
    await dispatchEditorCommand(srgbEd, 'paste-as-rich-text')
    expect(srgbEd.state.doc.pages[0].children).toHaveLength(1)
    const srgbText = srgbEd.state.doc.nodes[srgbEd.state.doc.pages[0].children[0]]
    expect(srgbText.text).toBe('P3 Link')
    expect(srgbText.textRuns?.some(r => r.link === 'https://example.com')).toBe(true)

    // Display P3 managed canvas: preserves exact Display P3 color and link
    const p3Doc = blank('P3 Canvas')
    p3Doc.schemaVersion = 15
    p3Doc.rasterProfile = 'figma'
    p3Doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    const p3Ed = track(p3Doc)
    await dispatchEditorCommand(p3Ed, 'paste-as-rich-text')
    expect(p3Ed.state.doc.pages[0].children).toHaveLength(1)
    const p3Text = p3Ed.state.doc.nodes[p3Ed.state.doc.pages[0].children[0]]
    expect(p3Text.textRuns?.some(r => r.color === 'color(display-p3 1 0.2 0.1)')).toBe(true)
    expect(p3Text.textRuns?.some(r => r.link === 'https://example.com')).toBe(true)
  })
})

// ── #7074: flattenSelectionToBitmap preserves layout, blend, refs & locale ───

describe('#7074 flattenSelectionToBitmap metadata & reference preservation', () => {
  test('preserves CSS Grid sizing, blend, constraints, exportSettings, prototype, animations, connectors, reviews, and localized label', async () => {
    overrideGlobal('Worker', RealWasmExportWorker as unknown as typeof Worker)
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })

    const doc = blank('Flatten Metadata')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gap: 12,
      lineGap: 12,
      padding: [0, 0, 0, 0],
    }

    const hero = node('frame', 0, 0, 288, 188)
    hero.name = 'HeroBanner'
    hero.fills = [paint('#3b82f6')]
    hero.blend = 'multiply'
    hero.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 }
    hero.constraints = { horizontal: 'stretch', vertical: 'end' }
    hero.exportSettings = [{ id: 'exp-1', format: 'png', scale: 2, suffix: '@2x' }]
    grid.children = [hero.id]

    const detail = node('frame', 400, 0, 200, 200)
    detail.name = 'DetailScreen'

    const arrow = node('vector', 0, 0, 100, 10)
    arrow.name = 'SpecArrow'
    arrow.connector = {
      style: 'straight',
      from: { nodeId: hero.id, anchor: { x: 1, y: 0.5 }, point: { x: 288, y: 94 } },
      to: { nodeId: detail.id, anchor: { x: 0, y: 0.5 }, point: { x: 400, y: 100 } },
    }

    const stackBar = node('frame', 0, 260, 320, 60)
    stackBar.layout = { ...defaultLayout(), mode: 'horizontal', padding: [12, 12, 12, 12], gap: 12 }
    const flowItem = node('rectangle', 0, 0, 120, 36)
    const badge = node('rectangle', 240, 12, 40, 24)
    badge.name = 'FloatingBadge'
    badge.fills = [paint('#ef4444')]
    badge.sizing = { ...defaultSizing(), absolute: true, width: 'fixed', height: 'fixed' }
    stackBar.children = [flowItem.id, badge.id]

    doc.nodes = {
      [grid.id]: grid,
      [hero.id]: hero,
      [detail.id]: detail,
      [arrow.id]: arrow,
      [stackBar.id]: stackBar,
      [flowItem.id]: flowItem,
      [badge.id]: badge,
    }
    doc.pages[0].children = [grid.id, detail.id, arrow.id, stackBar.id]
    doc.prototype = {
      interactions: {
        [hero.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: detail.id }] }],
      },
    }
    doc.animations = [createClip(doc, doc.pages[0].id, [hero.id])]
    doc.reviews = [{
      id: 'rev-1',
      kind: 'annotation',
      pageId: doc.pages[0].id,
      nodeId: hero.id,
      position: { x: 20, y: 30 },
      resolved: false,
      messages: [{ id: 'm-1', author: 'QA', text: 'Check banner', createdAt: 1 }],
    }]

    const ed = track(doc)
    ed.select([hero.id])
    expect(await flattenSelectionToBitmap(ed)).toBe(true)

    const [bmpId] = ed.state.selection
    const after = ed.state.doc
    const bmp = after.nodes[bmpId]
    expect(bmp.kind).toBe('rectangle')
    expect(bmp.sizing).toMatchObject({ width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 })
    expect(bmp.blend).toBe('multiply')
    expect(bmp.constraints).toMatchObject({ horizontal: 'stretch', vertical: 'end' })
    expect(bmp.exportSettings).toEqual([{ id: 'exp-1', format: 'png', scale: 2, suffix: '@2x' }])
    expect(after.prototype?.interactions[bmpId]?.[0]?.actions[0]?.target).toBe(detail.id)
    expect(after.animations?.[0]?.tracks[0]?.nodeId).toBe(bmpId)
    expect(after.animations?.[0]?.tracks[0]?.keyframes[0]?.value.kind).toBe('rectangle')
    expect(after.nodes[arrow.id].connector?.from.nodeId).toBe(bmpId)
    expect(after.reviews?.[0]?.nodeId).toBe(bmpId)
    expect(ed.state.message).toBe('Flatten Selection to Bitmap')
    expect(() => validateDocument(after)).not.toThrow()

    // Absolute-positioned badge inside horizontal auto-layout stays absolute and unshifted
    ed.select([badge.id])
    expect(await flattenSelectionToBitmap(ed)).toBe(true)
    const [badgeBmpId] = ed.state.selection
    const badgeBmp = ed.state.doc.nodes[badgeBmpId]
    expect(badgeBmp.sizing?.absolute).toBe(true)
    expect(badgeBmp.transform[4]).toBeCloseTo(240, 2)
    expect(badgeBmp.transform[5]).toBeCloseTo(12, 2)

    // Hug sizing on an auto-layout frame child downgrades to fixed on bitmap cleanly
    const hugChild = node('frame', 0, 0, 80, 36)
    hugChild.layout = { ...defaultLayout(), mode: 'horizontal', padding: [4, 4, 4, 4] }
    hugChild.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const hugInner = node('rectangle', 0, 0, 40, 20)
    hugChild.children = [hugInner.id]
    ed.change('add hug child', d => {
      d.nodes[hugChild.id] = hugChild
      d.nodes[hugInner.id] = hugInner
      d.nodes[stackBar.id].children.push(hugChild.id)
    })
    ed.select([hugChild.id])
    expect(await flattenSelectionToBitmap(ed)).toBe(true)
    const [hugBmpId] = ed.state.selection
    expect(ed.state.doc.nodes[hugBmpId].sizing?.width).toBe('fixed')
    expect(ed.state.doc.nodes[hugBmpId].sizing?.height).toBe('fixed')
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })
})

// ── #7073: pushNestedInstanceChanges bindings, empty styleRefs, instanceHasChanges ──

describe('#7073 nested push bindings, empty styleRefs cleanup, and instanceHasChanges', () => {
  test('pushNestedInstanceChanges propagates deleted bound fills, solid overrides on bound fills, and new variable bindings cleanly', () => {
    const doc = blank('Nested Push Bindings')
    doc.schemaVersion = 6
    const sys = emptySystem()
    sys.collections.c1 = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c1 = 'Default'
    sys.variables.vPrimary = { name: 'primary', collection: 'c1', kind: 'color', values: { Default: '#2563eb' } }
    sys.variables.vAccent = { name: 'accent', collection: 'c1', kind: 'color', values: { Default: '#f59e0b' } }
    sys.variables.vRed = { name: 'red', collection: 'c1', kind: 'color', values: { Default: '#ef4444' } }
    doc.designSystem = sys

    // Inner component with 2 bound fills
    const innerTwo = node('frame', 0, 0, 100, 50)
    const twoBg = node('rectangle', 0, 0, 100, 50)
    twoBg.fills = [paint('#2563eb'), paint('#f59e0b')]
    twoBg.bindings = { 'fills.0.color': 'vPrimary', 'fills.1.color': 'vAccent' }
    innerTwo.children = [twoBg.id]

    // Inner component with 1 bound fill
    const innerOne = node('frame', 150, 0, 100, 50)
    const oneBg = node('rectangle', 0, 0, 100, 50)
    oneBg.fills = [paint('#2563eb')]
    oneBg.bindings = { 'fills.0.color': 'vPrimary' }
    innerOne.children = [oneBg.id]

    // Inner component with 1 unbound fill
    const innerPlain = node('frame', 300, 0, 100, 50)
    const plainBg = node('rectangle', 0, 0, 100, 50)
    plainBg.fills = [paint('#999999')]
    innerPlain.children = [plainBg.id]

    doc.nodes = {
      [innerTwo.id]: innerTwo, [twoBg.id]: twoBg,
      [innerOne.id]: innerOne, [oneBg.id]: oneBg,
      [innerPlain.id]: innerPlain, [plainBg.id]: plainBg,
    }
    doc.pages[0].children = [innerTwo.id, innerOne.id, innerPlain.id]
    createMain(doc, [innerTwo.id], doc.pages[0].id)
    createMain(doc, [innerOne.id], doc.pages[0].id)
    createMain(doc, [innerPlain.id], doc.pages[0].id)

    const outerMaster = node('frame', 0, 120, 400, 100)
    doc.nodes[outerMaster.id] = outerMaster
    doc.pages[0].children.push(outerMaster.id)
    insertInstance(doc, innerTwo.id, doc.pages[0].id, { x: 0, y: 0 }, outerMaster.id)
    insertInstance(doc, innerOne.id, doc.pages[0].id, { x: 120, y: 0 }, outerMaster.id)
    insertInstance(doc, innerPlain.id, doc.pages[0].id, { x: 240, y: 0 }, outerMaster.id)
    createMain(doc, [outerMaster.id], doc.pages[0].id)

    const outerInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 0, y: 260 })
    const ed = track(doc)

    const findNestedByComp = (compId: string): DesignNode => {
      const found = Object.values(ed.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === outerInstId && n.instance?.componentId === compId,
      )
      if (!found) throw new Error(`Missing nested instance for ${compId}`)
      return found
    }

    // 1. Delete 2nd bound fill & recolor 1st fill -> push must NOT reject with "Binding property does not exist"
    const nestedTwo = findNestedByComp(innerTwo.id)
    const nestedTwoBgId = nestedTwo.children[0]
    ed.updateProperties([nestedTwoBgId], n => {
      n.fills = [paint('#10b981')]
      delete n.bindings
    }, 'edit two-fill nested bg')
    const push1 = ed.change('push nested two-fill', d => {
      expect(pushInstanceChanges(d, nestedTwo.id)).toBe(true)
    })
    expect(push1.status).toBe('committed')
    expect(ed.state.doc.nodes[twoBg.id].fills).toHaveLength(1)
    expect(ed.state.doc.nodes[twoBg.id].fills[0].color).toBe('#10b981')
    expect(ed.state.doc.nodes[twoBg.id].bindings).toBeUndefined()

    // 2. Override single bound fill with solid green -> push must NOT bounce back to #2563eb
    const nestedOne = findNestedByComp(innerOne.id)
    const nestedOneBgId = nestedOne.children[0]
    ed.updateProperties([nestedOneBgId], n => {
      n.fills = [paint('#10b981')]
      delete n.bindings
    }, 'edit one-fill nested bg')
    const push2 = ed.change('push nested one-fill', d => {
      expect(pushInstanceChanges(d, nestedOne.id)).toBe(true)
    })
    expect(push2.status).toBe('committed')
    expect(ed.state.doc.nodes[oneBg.id].fills[0].color).toBe('#10b981')
    expect(ed.state.doc.nodes[oneBg.id].bindings).toBeUndefined()
    expect(ed.state.doc.nodes[findNestedByComp(innerOne.id).children[0]].fills[0].color).toBe('#10b981')

    // 3. Bind a new variable on nested instance child -> push propagates binding to inner main component
    const nestedPlain = findNestedByComp(innerPlain.id)
    const nestedPlainBgId = nestedPlain.children[0]
    ed.updateProperties([nestedPlainBgId], n => {
      n.bindings = { 'fills.0.color': 'vRed' }
    }, 'bind nested bg')
    const push3 = ed.change('push nested binding', d => {
      expect(pushInstanceChanges(d, nestedPlain.id)).toBe(true)
    })
    expect(push3.status).toBe('committed')
    expect(ed.state.doc.nodes[plainBg.id].bindings).toEqual({ 'fills.0.color': 'vRed' })
    expect(ed.state.doc.nodes[plainBg.id].fills[0].color).toBe('#ef4444')
  })

  test('pushInstanceChanges deletes empty styleRefs instead of leaking {} and instanceHasChanges detects slots & variableModes', () => {
    const doc = blank('Slots Modes StyleRefs')
    doc.schemaVersion = 15
    const sys = emptySystem()
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    sys.variables.bg = { name: 'Bg', collection: 'theme', kind: 'color', values: { Light: '#ffffff', Dark: '#111111' } }
    sys.styles.paintStyle = { name: 'BrandFill', kind: 'paint', value: [paint('#2563eb')] }
    doc.designSystem = sys

    const master = node('frame', 0, 0, 200, 120)
    master.variableModes = { theme: 'Dark' }
    const slotHost = node('frame', 10, 10, 180, 50)
    const styledRect = node('rectangle', 10, 70, 180, 40)
    styledRect.fills = [paint('#2563eb')]
    styledRect.styleRefs = { fills: 'paintStyle' }
    const boundRect = node('rectangle', 0, 0, 20, 20)
    boundRect.bindings = { 'fills.0.color': 'bg' }
    master.children = [slotHost.id, styledRect.id, boundRect.id]
    doc.nodes = { [master.id]: master, [slotHost.id]: slotHost, [styledRect.id]: styledRect, [boundRect.id]: boundRect }
    doc.pages[0].children = [master.id]
    createMain(doc, [master.id], doc.pages[0].id)
    declareSlot(doc, slotHost.id, 'Body', 'body')

    const instStyle = insertInstance(doc, master.id, doc.pages[0].id, { x: 260, y: 0 })
    const instSlot = insertInstance(doc, master.id, doc.pages[0].id, { x: 260, y: 160 })
    const instMode = insertInstance(doc, master.id, doc.pages[0].id, { x: 260, y: 320 })
    const chip = node('rectangle', 0, 0, 40, 20)
    doc.nodes[chip.id] = chip
    doc.pages[0].children.push(chip.id)

    const ed = track(doc)

    // 1. Detached shared style push deletes styleRefs (no empty {} leaked on master)
    const instStyledChild = Object.values(ed.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instStyle && n.instanceOrigin.source === styledRect.id,
    )
    expect(instStyledChild).toBeDefined()
    ed.updateProperties([instStyledChild?.id ?? ''], n => {
      n.fills = [paint('#10b981')]
      delete n.styleRefs
    }, 'detach style')
    ed.change('push detached style', d => {
      expect(pushInstanceChanges(d, instStyle)).toBe(true)
    })
    expect(ed.state.doc.nodes[styledRect.id].styleRefs).toBeUndefined()
    expect(ed.state.doc.nodes[styledRect.id].fills[0].color).toBe('#10b981')

    // 2. Assigned slot makes instanceHasChanges true, and resetInstance clears it back to false
    expect(instanceHasChanges(ed.state.doc, instSlot)).toBe(false)
    const assignRes = ed.change('assign slot', d => { assignSlot(d, instSlot, 'body', [chip.id]) })
    expect(assignRes.status, 'message' in assignRes ? assignRes.message : '').toBe('committed')
    expect(instanceHasChanges(ed.state.doc, instSlot)).toBe(true)
    ed.resetInstance(instSlot)
    expect(instanceHasChanges(ed.state.doc, instSlot)).toBe(false)

    // 3. Local variableModes override makes instanceHasChanges true; resetInstance restores live master Dark inheritance
    expect(instanceHasChanges(ed.state.doc, instMode)).toBe(false)
    ed.change('override mode to Light', d => { setNodeVariableMode(d, instMode, 'theme', 'Light') })
    expect(instanceHasChanges(ed.state.doc, instMode)).toBe(true)
    expect(effectiveVariableModesForNode(ed.state.doc, instMode).theme).toBe('Light')
    const modeBoundChild = () => Object.values(ed.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instMode && n.instanceOrigin.source === boundRect.id,
    )
    expect(modeBoundChild()?.fills[0].color).toBe('#ffffff')

    ed.resetInstance(instMode)
    expect(instanceHasChanges(ed.state.doc, instMode)).toBe(false)
    expect(effectiveVariableModesForNode(ed.state.doc, instMode).theme).toBe('Dark')
    expect(modeBoundChild()?.fills[0].color).toBe('#111111')
  })
})

// ── #7068: Sketch color variable modes & swatch sync ─────────────────────────

describe('#7068 sketch-swatch Display P3, aliases, Unicode mode names, mode deletion cascade, and description cleanup', () => {
  test('preserves Display P3 and alias cells on new modes, admits Chinese mode names, cascades deleted mode refs, and clears deleted description', () => {
    const doc = blank('Sketch Swatch Modes')
    doc.schemaVersion = 15
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }

    const p3Id = createSketchSwatch(doc, 'Brand/P3', 'color(display-p3 1 0.2 0.1)', {
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      description: 'Initial desc',
    })
    const aliasId = createSketchSwatch(doc, 'Brand/Alias', '#112233')
    doc.designSystem!.variables[aliasId].values = {
      Light: { alias: p3Id },
      Dark: { alias: p3Id },
    }

    // 1. Clearing description removes stale userDescription from sharedSwatches
    delete doc.designSystem!.variables[p3Id].description
    syncSketchSwatchTables(doc)
    const swatchList = (doc.designSystem?.sketchContainers?.sharedSwatches as { objects: Array<{ do_objectID: string; userDescription?: string }> }).objects
    const p3Swatch = swatchList.find(item => item.do_objectID.toUpperCase() === p3Id.toUpperCase())
    expect(p3Swatch?.userDescription).toBeUndefined()

    // 2. Adding a 3rd mode preserves Display P3 & alias values (never turns them #000000)
    setSketchColorModes(doc, ['Light', 'Dark', 'HighContrast'], 'Light')
    expect(doc.designSystem!.variables[p3Id].values.HighContrast).toBe('color(display-p3 1 0.2 0.1)')
    expect(doc.designSystem!.variables[aliasId].values.HighContrast).toEqual({ alias: p3Id })
    expect(doc.designSystem!.variables[aliasId].values.HighContrast).not.toBe(doc.designSystem!.variables[aliasId].values.Light)

    // 3. Removing 'Dark' while pages, nodes, instance overrides, and prototypes reference it commits cleanly
    const targetNode = node('rectangle', 0, 0, 60, 60)
    targetNode.variableModes = { [SKETCH_COLORS_COLLECTION]: 'Dark' }
    doc.nodes[targetNode.id] = targetNode
    doc.pages[0].children.push(targetNode.id)
    doc.pages[0].variableModes = { [SKETCH_COLORS_COLLECTION]: 'Dark' }
    doc.prototype = {
      interactions: {
        [targetNode.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            targetVariableSetId: SKETCH_COLORS_COLLECTION,
            targetVariableModeId: 'Dark',
          }],
        }],
      },
    }

    const ed = track(doc)
    const removeRes = ed.change('remove Dark mode', d => {
      setSketchColorModes(d, ['Light', 'HighContrast'], 'Light')
    })
    expect(removeRes.status).toBe('committed')
    expect(ed.state.doc.nodes[targetNode.id].variableModes).toBeUndefined()
    expect(ed.state.doc.pages[0].variableModes).toBeUndefined()
    expect(ed.state.doc.prototype?.interactions[targetNode.id]?.[0]?.actions[0]?.targetVariableModeId).toBe('Light')

    // 4. Chinese/Unicode mode names are accepted and validate cleanly
    const zhRes = ed.change('chinese modes', d => {
      setSketchColorModes(d, ['浅色', '深色'], '浅色')
    })
    expect(zhRes.status).toBe('committed')
    expect(ed.state.doc.designSystem?.collections[SKETCH_COLORS_COLLECTION].modes).toEqual(['浅色', '深色'])
    expect(ed.state.doc.designSystem?.variables[p3Id].values['浅色']).toBe('color(display-p3 1 0.2 0.1)')
    expect(ed.state.doc.designSystem?.variables[aliasId].values['深色']).toEqual({ alias: p3Id })
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })
})
