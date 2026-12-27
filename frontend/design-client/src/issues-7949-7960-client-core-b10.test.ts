import { readFileSync } from 'node:fs'
import { deflateSync } from 'fflate'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { geometry_json, validate_document_json } from './generated/design-kernel/design_kernel'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { applyGeometry, flattenSelection } from './editor-geometry-actions'
import { applySampledVariableToNode, sampleColorVariableAt } from './eyedropper-variables'
import { applyCanvasBoldItalicToggle, findSiblingFontFace, isNodeBold } from './font-style-toggle'
import {
  beginGradientCanvasEdit,
  endGradientCanvasEdit,
  gradientCanvasEdit,
  handleGradientCanvasKey,
  tryDeleteActiveGradientStop,
} from './gradient-canvas-edit'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Paint,
} from './model'
import { clearMultiEditVariants, multiEditVariantsStatus, toggleMultiEditVariants } from './multi-edit-variants'
import { registerPendingEdit } from './pending-edits'
import type { Interaction } from './prototype'
import { readPrototypeExtendedKey, writePrototypeInteractionKey } from './prototype-key-bindings'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { writeSketchSourceOverrides } from './sketch-source-overrides'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'
import {
  canEditCanvasWidthStroke,
  prepareCanvasWidthStrokePick,
  remapMovePreviewPatchesForTarget,
  startCanvasWidthToolDrag,
} from './width-tool-hit'
import { WorkspacePager, type WorkspacePageEntry } from './workspace-pager'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(validateDocument(doc))
  editors.push(editor)
  return editor
}

const realRunGeometry = async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload)))

const staticFontBase64 = () =>
  readFileSync(new URL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)).toString('base64')
const variableFontBase64 = () =>
  readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(JSON.stringify(doc))
}

function addExternalLibraryPage(doc: DesignDocument) {
  const libPageId = uid()
  doc.pages.push({ id: libPageId, name: 'External Library', children: [], background: '#ffffff' })
  doc.designSystem = {
    ...(doc.designSystem ?? emptySystem()),
    libraries: {
      ...(doc.designSystem?.libraries ?? {}),
      extLib: {
        name: 'External Library',
        version: 1,
        digest: 'digest-ext',
        pageId: libPageId,
        componentIds: [],
        nodeMap: {},
      },
    },
  }
  return libPageId
}

afterEach(() => {
  endGradientCanvasEdit()
  for (const editor of editors.splice(0)) {
    clearMultiEditVariants(editor)
    editor.dispose()
  }
  interfacePreference.reset()
  vi.restoreAllMocks()
})

// ============================================================================
// Issue #7949 — prototype-nested-scroll, prototype-key-bindings, workspace-pager
// ============================================================================
describe('#7949 prototype nested scroll, extended key bindings, and workspace pager', () => {
  test('nestedPrototypeView tolerates dangling child IDs directly and inside nested groups', () => {
    const doc = blank('Dangling Scroll Children')
    const scroller = node('frame', 0, 0, 300, 400)
    scroller.prototypeOverflow = 'vertical'
    const validBody = node('rectangle', 0, 0, 300, 750)
    const nestedGroup = node('group', 0, 0, 100, 100)
    nestedGroup.children = ['ghost-leaf']
    scroller.children = ['missing-child-id', nestedGroup.id, validBody.id]

    doc.nodes[scroller.id] = scroller
    doc.nodes[validBody.id] = validBody
    doc.nodes[nestedGroup.id] = nestedGroup
    doc.pages[0].children = [scroller.id]

    const view = nestedPrototypeView(doc, scroller.id, {}, true, true, { width: 300, height: 400 })
    const range = view.ranges.get(scroller.id)
    expect(range).toBeDefined()
    expect(range?.max.y).toBe(350)
  })

  test('writePrototypeInteractionKey fails closed on invalid indices and respects empty $root prototypeInteractions overrides', () => {
    const doc = blank('Key Binding Guards')
    doc.schemaVersion = 42
    const frameA = node('frame', 0, 0, 200, 200)
    const frameB = node('frame', 260, 0, 200, 200)
    const master = node('frame', 0, 260, 120, 48)
    master.component = { variants: {}, properties: {} }
    for (const item of [frameA, frameB, master]) doc.nodes[item.id] = item
    doc.pages[0].children = [frameA.id, frameB.id, master.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
    const instNode = doc.nodes[instId]
    if (instNode.instance) {
      instNode.instance.overrides.$root = { prototypeInteractions: [] }
    }
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [frameA.id]: [
          { trigger: 'key', key: 'A', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
        ],
        [instId]: [
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
        ],
      },
    }

    // 1. Negative, float, and NaN indices fail closed BEFORE mutating explicitEvent.key or extended metadata.
    const explicitEvent: Interaction = {
      trigger: 'key',
      key: 'A',
      actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }],
    }
    for (const badIndex of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(writePrototypeInteractionKey(doc, frameA.id, badIndex, 'Cmd+Shift+K', explicitEvent)).toBe(false)
      expect(explicitEvent.key).toBe('A')
      expect(readPrototypeExtendedKey(doc, frameA.id, badIndex)).toBeUndefined()
    }

    // 2. Empty $root prototypeInteractions override blocks fallback mutation of doc.prototype.interactions[instId].
    expect(writePrototypeInteractionKey(doc, instId, 0, 'Cmd+S')).toBe(false)
    expect(doc.prototype.interactions[instId][0].key).toBe('Enter')
    expect(readPrototypeExtendedKey(doc, instId, 0)).toBeUndefined()

    // 3. Valid write on normal frame still stores kernel base key + extended modifier key cleanly.
    expect(writePrototypeInteractionKey(doc, frameA.id, 0, 'Cmd+Shift+K')).toBe(true)
    expect(doc.prototype.interactions[frameA.id][0].key).toBe('K')
    expect(readPrototypeExtendedKey(doc, frameA.id, 0)).toBe('Cmd+Shift+K')
    assertWasmValid(doc)
  })

  test('WorkspacePager preserves Zswap slots on revision mismatch and reports non-zero bytes while async compression is pending', async () => {
    const json1 = JSON.stringify({ id: 'p1', payload: 'A'.repeat(512) })
    const json2 = JSON.stringify({ id: 'p2', payload: 'B'.repeat(512) })
    const makePage = (id: string, json: string, revision: number): WorkspacePageEntry<string> => ({
      revision,
      name: id,
      hash: id.padEnd(64, '0'),
      updatedAt: 1000,
      bytes: json.length * 2,
      snapshot: { bytes: json.length * 2, read: () => ({ json }), swapSource: { kind: 'json', json } },
    })

    // 1. Symmetric non-destructive revision mismatch across RAM and Zswap.
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 1,
      ramMaxBytes: 4096,
      swapMaxEntries: 4,
      swapMaxBytes: 4096,
      minSwapCompressBytes: 64,
    })
    pager.put('p1', makePage('p1', json1, 5))
    pager.put('p2', makePage('p2', json2, 1))
    expect(pager.stats().swapEntries).toBe(1)

    // RAM mismatch keeps p2 intact.
    expect(pager.get('p2', 999)).toBeUndefined()
    expect(pager.get('p2', 1)?.revision).toBe(1)

    // Zswap mismatch keeps p1 intact too!
    expect(pager.get('p1', 999)).toBeUndefined()
    expect(pager.stats().swapEntries).toBe(1)
    const hit = pager.get('p1', 5)
    expect(hit).toBeDefined()
    expect((await hit?.snapshot.read())?.json).toBe(json1)

    // 2. Pending async swap compression exposes positive bytes so returned entry can be re-inserted via put().
    const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    const finishWorkers: (() => void)[] = []
    class DeferredWorker {
      onmessage: ((event: { data: { id: string; bytes?: Uint8Array } }) => void) | null = null
      onerror: ((event: unknown) => void) | null = null
      onmessageerror: (() => void) | null = null
      terminate() {}
      postMessage(message: { id: string; utf8: Uint8Array }) {
        const compressed = deflateSync(new Uint8Array(message.utf8), { level: 1 })
        finishWorkers.push(() => this.onmessage?.({ data: { id: message.id, bytes: compressed } }))
      }
    }
    Object.defineProperty(globalThis, 'Worker', { value: DeferredWorker, configurable: true, writable: true })
    try {
      const asyncPager = new WorkspacePager<string>({
        ramMaxEntries: 1,
        ramMaxBytes: 4096,
        swapMaxEntries: 4,
        swapMaxBytes: 4096,
        minSwapCompressBytes: 64,
      })
      asyncPager.put('p1', makePage('p1', json1, 5))
      asyncPager.put('p2', makePage('p2', json2, 1))
      const inFlight = asyncPager.get('p1', 5)
      expect(inFlight).toBeDefined()
      expect(inFlight!.bytes).toBeGreaterThan(0)
      expect(asyncPager.put('p1-reput', inFlight!)).toBe(true)
      for (const finish of finishWorkers.splice(0)) finish()
      expect((await inFlight!.snapshot.read())?.json).toBe(json1)
    } finally {
      if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker)
      else delete (globalThis as { Worker?: unknown }).Worker
    }
  })
})

// ============================================================================
// Issue #7955 — gradient-canvas-edit.ts
// ============================================================================
describe('#7955 gradient canvas edit selection isolation, hidden/readOnly/lock/override/drag guards, and localized undo labels', () => {
  function threeStopGrad(): Paint {
    return {
      ...paint('#ff0000', 'linear'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    }
  }

  test('tryDeleteActiveGradientStop enforces current selection so Delete never mutates unselected layers or swallows Delete on new selection', () => {
    const doc = blank('Gradient Selection Isolation')
    const rectA = node('rectangle', 0, 0, 120, 80)
    rectA.fills = [threeStopGrad()]
    const rectB = node('rectangle', 160, 0, 120, 80)
    rectB.fills = [paint('#334455')]
    doc.nodes[rectA.id] = rectA
    doc.nodes[rectB.id] = rectB
    doc.pages[0].children = [rectA.id, rectB.id]

    const editor = makeEditor(doc)
    editor.select([rectA.id])
    beginGradientCanvasEdit(editor, rectA.id, rectA.fills[0].id, 1)
    expect(gradientCanvasEdit()?.nodeId).toBe(rectA.id)

    // Switch selection to RectB: Delete must NOT delete RectA's stop and must return false.
    editor.select([rectB.id])
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(editor.state.doc.nodes[rectA.id].fills[0].stops).toHaveLength(3)

    // Even when RectA has only 2 stops, selecting RectB must NOT swallow Delete (returns false).
    editor.update([rectA.id], n => {
      n.fills[0].stops = [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ]
    }, 'Two stops')
    editor.select([rectB.id])
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
  })

  test('blocks hidden, locked, readOnly, Sketch disabled-override symbol children, and active drag/busy states', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Gradient Access Guards')
    doc.schemaVersion = 42

    const hiddenRect = node('rectangle', 0, 0, 100, 80)
    hiddenRect.visible = false
    hiddenRect.fills = [threeStopGrad()]

    const hiddenGroup = node('group', 120, 0, 100, 80)
    hiddenGroup.visible = false
    const childInHidden = node('rectangle', 0, 0, 60, 60)
    childInHidden.fills = [threeStopGrad()]
    hiddenGroup.children = [childInHidden.id]

    const lockedRect = node('rectangle', 240, 0, 100, 80)
    lockedRect.locked = true
    lockedRect.fills = [threeStopGrad()]

    const editableRect = node('rectangle', 360, 0, 100, 80)
    editableRect.fills = [threeStopGrad()]

    const master = node('frame', 0, 140, 120, 80)
    master.component = { variants: {}, properties: {} }
    const symShape = node('rectangle', 10, 10, 80, 50)
    symShape.fills = [threeStopGrad()]
    master.children = [symShape.id]

    for (const item of [hiddenRect, hiddenGroup, childInHidden, lockedRect, editableRect, master, symShape]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [hiddenRect.id, hiddenGroup.id, lockedRect.id, editableRect.id, master.id]
    stampKeys(doc, master.id)
    writeSketchSourceOverrides(doc, master, [
      { _class: 'overrideProperty', overrideName: `${symShape.id}_layerStyle`, canOverride: false },
    ])

    const editor = makeEditor(doc)
    let instId = ''
    editor.change('Insert symbol', draft => {
      instId = insertInstance(draft, master.id, draft.pages[0].id, { x: 200, y: 140 })
    })
    const instShape = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === symShape.id,
    )!

    // 1. beginGradientCanvasEdit rejects hidden, ancestor-hidden, locked, and disabled-override symbol child.
    for (const blocked of [hiddenRect, childInHidden, lockedRect, instShape]) {
      editor.select([blocked.id])
      beginGradientCanvasEdit(editor, blocked.id, blocked.fills[0].id, 1)
      expect(gradientCanvasEdit()).toBeNull()
    }

    // 2. beginGradientCanvasEdit rejects editor.readOnly.
    editor.setMutationRestriction('Read-only')
    editor.select([editableRect.id])
    beginGradientCanvasEdit(editor, editableRect.id, editableRect.fills[0].id, 1)
    expect(gradientCanvasEdit()).toBeNull()
    editor.setMutationRestriction(undefined)

    // 3. Active interaction (drag) blocks Tab / ArrowRight / Backspace in handleGradientCanvasKey.
    editor.select([editableRect.id])
    beginGradientCanvasEdit(editor, editableRect.id, editableRect.fills[0].id, 1)
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
    editor.begin('Drag')
    expect(editor.interactionActive).toBe(true)
    expect(handleGradientCanvasKey(editor, { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })).toBe(false)
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    editor.cancel()

    // 4. Hiding mid-session causes tryDeleteActiveGradientStop & handleGradientCanvasKey to fail closed and clear session.
    editor.update([editableRect.id], n => { n.visible = false }, 'Hide mid-session')
    expect(handleGradientCanvasKey(editor, { key: 'ArrowRight', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })).toBe(false)
    expect(gradientCanvasEdit()).toBeNull()
    expect(editor.state.doc.nodes[editableRect.id].fills[0].stops[1].offset).toBe(0.5)

    // 5. English undo labels for arrow nudge and stop deletion.
    editor.update([editableRect.id], n => { n.visible = true }, 'Show again')
    beginGradientCanvasEdit(editor, editableRect.id, editableRect.fills[0].id, 1)
    expect(handleGradientCanvasKey(editor, { key: 'ArrowRight', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })).toBe(true)
    expect(editor.undoLabel).toBe('Adjust gradient stop position')
    expect(tryDeleteActiveGradientStop(editor)).toBe(true)
    expect(editor.undoLabel).toBe('Delete gradient stop')
  })
})

// ============================================================================
// Issue #7956 — multi-edit-variants.ts
// ============================================================================
describe('#7956 Figma multi-edit variants Sketch isolation, multi-frame subset Q expansion, scope isolation, and origin validation', () => {
  test('blocks Sketch layout, expands 2/3 matching frame layers on Q, isolates frames from components/instances, and filters unselectable origins', () => {
    const doc = blank('MultiEdit7956')
    doc.schemaVersion = 42

    // 3 regular frames each containing Title
    const screens = [0, 1, 2].map(i => {
      const f = node('frame', i * 240, 0, 200, 160)
      f.name = `Screen${i + 1}`
      const title = node('text', 16, 16, 120, 24)
      title.name = 'Title'
      title.text = `Title ${i + 1}`
      f.children = [title.id]
      doc.nodes[f.id] = f
      doc.nodes[title.id] = title
      return { f, title }
    })

    // Standalone component master with Title + 2 instances
    const cardMaster = node('frame', 0, 240, 200, 120)
    cardMaster.name = 'CardMaster'
    cardMaster.component = { variants: {}, properties: {} }
    const masterTitle = node('text', 16, 16, 120, 24)
    masterTitle.name = 'Title'
    masterTitle.text = 'Card Title'
    cardMaster.children = [masterTitle.id]
    doc.nodes[cardMaster.id] = cardMaster
    doc.nodes[masterTitle.id] = masterTitle

    // Component set with 2 variants for Sketch isolation & origin-lock test
    const set = node('section', 0, 420, 320, 120)
    set.componentSet = true
    const v1 = node('frame', 20, 20, 100, 44)
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 160, 20, 100, 44)
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    set.children = [v1.id, v2.id]
    for (const item of [set, v1, v2]) doc.nodes[item.id] = item

    const page2Id = uid()
    doc.pages[0].children = [...screens.map(s => s.f.id), cardMaster.id, set.id]
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [], background: '#ffffff' })
    stampKeys(doc, cardMaster.id)
    const inst1Id = insertInstance(doc, cardMaster.id, doc.pages[0].id, { x: 240, y: 240 })
    const inst2Id = insertInstance(doc, cardMaster.id, doc.pages[0].id, { x: 480, y: 240 })

    const editor = makeEditor(doc)
    const inst1Title = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst1Id && n.instanceOrigin.source === masterTitle.id,
    )!
    const inst2Title = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst2Id && n.instanceOrigin.source === masterTitle.id,
    )!

    // 1. Sketch layout strictly disables multi-edit variants.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    editor.select([v1.id])
    expect(multiEditVariantsStatus(editor).available).toBe(false)
    expect(toggleMultiEditVariants(editor)).toBe(false)
    expect(editor.state.selection).toEqual([v1.id])

    // 2. Figma layout: framePlan isolates plain frame children from component master & instance children.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const [t1, t2, t3] = screens.map(s => s.title.id)
    editor.select([t1])
    const frameStatus = multiEditVariantsStatus(editor)
    expect(frameStatus).toMatchObject({ available: true, active: false, kind: 'frames' })
    expect(new Set(frameStatus.targets)).toEqual(new Set([t1, t2, t3]))
    expect(frameStatus.targets).not.toContain(masterTitle.id)
    expect(frameStatus.targets).not.toContain(inst1Title.id)
    expect(frameStatus.targets).not.toContain(inst2Title.id)

    // Instance child matches sibling instance child only (never master or plain frames).
    editor.select([inst1Title.id])
    const instStatus = multiEditVariantsStatus(editor)
    expect(instStatus).toMatchObject({ available: true, active: false, kind: 'frames' })
    expect(new Set(instStatus.targets)).toEqual(new Set([inst1Title.id, inst2Title.id]))

    // 3. Selecting 2 of 3 matching frame layers expands to all 3 on Q (never collapses to 1!), then Q restores 2.
    editor.select([t1, t2])
    const subsetStatus = multiEditVariantsStatus(editor)
    expect(subsetStatus).toMatchObject({ available: true, active: false, kind: 'frames' })
    expect(new Set(subsetStatus.targets)).toEqual(new Set([t1, t2, t3]))
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(new Set(editor.state.selection)).toEqual(new Set([t1, t2, t3]))
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([t1, t2])

    // 4. clearMultiEditVariants(editor, true) never restores locked or hidden origin nodes.
    editor.select([v1.id])
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([v1.id, v2.id])
    editor.update([v1.id], n => { n.locked = true }, 'Lock origin')
    clearMultiEditVariants(editor, true)
    expect(editor.state.selection).not.toEqual([v1.id])

    // Unlock, test hidden origin skipped during clearMultiEditVariants(editor, true) too.
    editor.change('Unlock origin', d => { d.nodes[v1.id].locked = false })
    editor.select([v1.id])
    expect(toggleMultiEditVariants(editor)).toBe(true)
    editor.change('Hide origin', d => { d.nodes[v1.id].visible = false })
    clearMultiEditVariants(editor, true)
    expect(editor.state.selection).not.toEqual([v1.id])
  })
})

// ============================================================================
// Issue #7957 — width-tool-hit.ts
// ============================================================================
describe('#7957 width tool hidden/protected/readOnly guards, locked parent & hotspot pick, singular remap, and localized label', () => {
  test('blocks hidden layers, external library pages, readOnly, locked parent, and Sketch hotspots with or without doc; handles singular remap and en undo label', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('WidthTool7957')
    doc.schemaVersion = 42
    const libPageId = addExternalLibraryPage(doc)

    const hiddenRect = node('rectangle', 0, 0, 100, 60)
    hiddenRect.visible = false
    hiddenRect.strokes = [stroke('#ff0000', 8)]

    const lockedGroup = node('group', 140, 0, 120, 80)
    lockedGroup.locked = true
    const childInLocked = node('rectangle', 0, 0, 100, 60)
    childInLocked.strokes = [stroke('#00aa00', 8)]
    lockedGroup.children = [childInLocked.id]

    const hotspot = node('rectangle', 280, 0, 100, 60)
    hotspot.strokes = [stroke('#0000ff', 8)]

    const editable = node('rectangle', 420, 0, 100, 60)
    editable.strokes = [stroke('#112233', 8)]

    const libRect = node('rectangle', 0, 0, 100, 60)
    libRect.strokes = [stroke('#9933ff', 8)]

    // 2-level valid 1e-4 scaled nested frames (combined det = 1e-16)
    const outerTiny = node('frame', 0, 200, 100, 100)
    outerTiny.transform = [1e-4, 0, 0, 1e-4, 0, 200]
    const innerTiny = node('frame', 0, 0, 100, 100)
    innerTiny.transform = [1e-4, 0, 0, 1e-4, 0, 0]
    outerTiny.children = [innerTiny.id]

    for (const item of [hiddenRect, lockedGroup, childInLocked, hotspot, editable, libRect, outerTiny, innerTiny]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [hiddenRect.id, lockedGroup.id, hotspot.id, editable.id, outerTiny.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libRect.id)
    setSketchNodeBinding(doc, hotspot, 'sketchSourceHotspot', 'true')
    assertWasmValid(doc)

    // 1. canEditCanvasWidthStroke rejects hidden & external library nodes.
    expect(canEditCanvasWidthStroke(doc, editable)).toBe(true)
    expect(canEditCanvasWidthStroke(doc, hiddenRect)).toBe(false)
    expect(canEditCanvasWidthStroke(doc, libRect)).toBe(false)
    expect(canEditCanvasWidthStroke(doc, childInLocked)).toBe(false)
    expect(canEditCanvasWidthStroke(doc, hotspot)).toBe(false)

    // 2. prepareCanvasWidthStrokePick enforces locked parent (with doc) and Sketch hotspot (with AND without doc).
    expect(prepareCanvasWidthStrokePick(childInLocked, { x: 50, y: 0 }, 0, 14, undefined, doc)).toBeNull()
    expect(prepareCanvasWidthStrokePick(hiddenRect, { x: 50, y: 0 }, 0, 14, undefined, doc)).toBeNull()
    expect(prepareCanvasWidthStrokePick(libRect, { x: 50, y: 0 }, 0, 14, undefined, doc)).toBeNull()
    expect(prepareCanvasWidthStrokePick(hotspot, { x: 50, y: 0 }, 0, 14, undefined, doc)).toBeNull()
    expect(prepareCanvasWidthStrokePick(hotspot, { x: 50, y: 0 }, 0, 14)).toBeNull()

    // 3. remapMovePreviewPatchesForTarget uses tryInverse and never throws on valid 2-level tiny nested frames.
    const editor = makeEditor(doc)
    const parents = editor.parentMap()
    const origPatches: Record<string, { transform: Matrix }> = {
      [editable.id]: { transform: [1, 0, 0, 1, 420, 0] },
    }
    expect(() =>
      remapMovePreviewPatchesForTarget(editor.state.doc, parents, origPatches, {
        target: innerTiny.id,
        moving: [editable.id],
      }),
    ).not.toThrow()
    expect(
      remapMovePreviewPatchesForTarget(editor.state.doc, parents, origPatches, {
        target: innerTiny.id,
        moving: [editable.id],
      }),
    ).toEqual(origPatches)

    // 4. startCanvasWidthToolDrag rejects readOnly & hidden & protected page, and uses English undo label in en locale.
    const capturedView = { x: 0, y: 0, zoom: 1 }
    const selectionBox = { x: 0, y: 0, width: 100, height: 60 }
    editor.setMutationRestriction('Read-only')
    editor.select([editable.id])
    expect(
      startCanvasWidthToolDrag({
        editor,
        p: { x: 470, y: 0 },
        screen: { x: 470, y: 0 },
        pointerId: 1,
        capturedView,
        selectionBox,
        hitId: editable.id,
      }),
    ).toBeNull()
    editor.setMutationRestriction(undefined)

    editor.select([hiddenRect.id])
    expect(
      startCanvasWidthToolDrag({
        editor,
        p: { x: 50, y: 0 },
        screen: { x: 50, y: 0 },
        pointerId: 2,
        capturedView,
        selectionBox,
        hitId: hiddenRect.id,
      }),
    ).toBeNull()

    const beginSpy = vi.spyOn(editor, 'begin')
    editor.select([editable.id])
    const drag = startCanvasWidthToolDrag({
      editor,
      p: { x: 470, y: 0 },
      screen: { x: 470, y: 0 },
      pointerId: 3,
      capturedView,
      selectionBox,
      hitId: editable.id,
    })
    expect(drag).not.toBeNull()
    expect(beginSpy).toHaveBeenCalledWith('Adjust stroke width')
    editor.cancel()
  })
})

// ============================================================================
// Issue #7958 — eyedropper-variables.ts
// ============================================================================
describe('#7958 eyedropper color variables guards, variable validation, Sketch shared style preservation, outside/inside stroke hit, and singular matrix', () => {
  test('rejects hidden/hotspot/disabled-override targets and non-color/missing variables; preserves Sketch styleRefs.fills; samples outside/inside strokes and fails closed on singular transforms', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('EyedropperVars7958')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.c1 = 'Light'
    sys.variables.BrandBlue = { name: 'BrandBlue', collection: 'c1', kind: 'color', values: { Light: '#2563eb' } }
    sys.variables.BorderRed = { name: 'BorderRed', collection: 'c1', kind: 'color', values: { Light: '#ef4444' } }
    sys.variables.SpacingNum = { name: 'Spacing', collection: 'c1', kind: 'number', values: { Light: 16 } }
    sys.styles.sharedFill = { name: 'Shared Fill', kind: 'paint', value: [paint('#999999')] }

    const hiddenRect = node('rectangle', 0, 0, 80, 60)
    hiddenRect.visible = false
    hiddenRect.fills = [paint('#cccccc')]

    const hotspot = node('rectangle', 100, 0, 80, 60)
    hotspot.fills = []

    const styledSketchRect = node('rectangle', 200, 0, 80, 60)
    styledSketchRect.fills = [paint('#999999')]
    styledSketchRect.styleRefs = { fills: 'sharedFill' }

    const normalRect = node('rectangle', 300, 0, 80, 60)
    normalRect.fills = [paint('#aaaaaa')]

    const master = node('frame', 0, 120, 120, 80)
    master.component = { variants: {}, properties: {} }
    const symBox = node('rectangle', 10, 10, 60, 40)
    symBox.fills = [paint('#888888')]
    master.children = [symBox.id]

    const outsideStrokeRect = node('rectangle', 100, 240, 100, 100)
    outsideStrokeRect.fills = [paint('#2563eb')]
    outsideStrokeRect.strokes = [{ ...stroke('#ef4444', 20), align: 'outside' }]
    outsideStrokeRect.bindings = {
      'fills.0.color': 'BrandBlue',
      'strokes.0.paint.color': 'BorderRed',
    }

    const insideStrokeRect = node('rectangle', 300, 240, 100, 100)
    insideStrokeRect.fills = [paint('#2563eb')]
    insideStrokeRect.strokes = [{ ...stroke('#ef4444', 20), align: 'inside' }]
    insideStrokeRect.bindings = {
      'fills.0.color': 'BrandBlue',
      'strokes.0.paint.color': 'BorderRed',
    }

    const tinyWrap = node('frame', 0, 420, 100, 100)
    tinyWrap.transform = [1e-4, 0, 0, 1e-4, 0, 420]
    const singularRect = node('rectangle', 0, 0, 100, 100)
    singularRect.transform = [1e-4, 0, 0, 1e-4, 0, 0]
    singularRect.fills = [paint('#2563eb')]
    singularRect.bindings = { 'fills.0.color': 'BrandBlue' }
    tinyWrap.children = [singularRect.id]

    for (const item of [
      hiddenRect, hotspot, styledSketchRect, normalRect, master, symBox,
      outsideStrokeRect, insideStrokeRect, tinyWrap, singularRect,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [
      hiddenRect.id, hotspot.id, styledSketchRect.id, normalRect.id, master.id,
      outsideStrokeRect.id, insideStrokeRect.id, tinyWrap.id,
    ]
    setSketchNodeBinding(doc, hotspot, 'sketchSourceHotspot', 'true')
    stampKeys(doc, master.id)
    writeSketchSourceOverrides(doc, master, [
      { _class: 'overrideProperty', overrideName: `${symBox.id}_layerStyle`, canOverride: false },
    ])
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 120 })
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const instBoxId = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === symBox.id,
    )!.id

    // 1 & 2. Reject hidden, hotspot, disabled override, non-color variable, and missing variable ID.
    editor.change('Apply sampled variable checks', draft => {
      expect(applySampledVariableToNode(draft.nodes[hiddenRect.id], 'BrandBlue', '#2563eb', 'fill', null, draft)).toBe(false)
      expect(applySampledVariableToNode(draft.nodes[hotspot.id], 'BrandBlue', '#2563eb', 'fill', null, draft)).toBe(false)
      expect(applySampledVariableToNode(draft.nodes[instBoxId], 'BrandBlue', '#2563eb', 'fill', null, draft)).toBe(false)
      expect(applySampledVariableToNode(draft.nodes[normalRect.id], 'SpacingNum', '#2563eb', 'fill', null, draft)).toBe(false)
      expect(applySampledVariableToNode(draft.nodes[normalRect.id], 'non-existent-var-id', '#2563eb', 'fill', null, draft)).toBe(false)
      // 3. Sketch mode preserves styleRefs.fills alongside sketchLayerStyleOverridden: true.
      expect(applySampledVariableToNode(draft.nodes[styledSketchRect.id], 'BrandBlue', '#2563eb', 'fill', null, draft)).toBe(true)
    })
    expect(editor.state.doc.nodes[hiddenRect.id].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[hotspot.id].fills).toEqual([])
    expect(editor.state.doc.nodes[hotspot.id].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[instBoxId].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[normalRect.id].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[styledSketchRect.id].styleRefs).toEqual({ fills: 'sharedFill' })
    expect(editor.state.doc.nodes[styledSketchRect.id].sketchLayerStyleOverridden).toBe(true)
    expect(editor.state.doc.nodes[styledSketchRect.id].bindings?.['fills.0.color']).toBe('BrandBlue')

    // 4. Outside & inside stroke hit sampling + singular world matrix fail-closed.
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    const fakeHost = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800, right: 800, bottom: 800 }),
    } as unknown as HTMLElement

    // Left outside stroke center is at world (90, 290) -> local (-10, 50).
    const hitSpy = vi.spyOn(editor, 'hit')
    hitSpy.mockReturnValueOnce(outsideStrokeRect.id)
    expect(sampleColorVariableAt(editor, fakeHost, 90, 290)?.id).toBe('BorderRed')

    // Interior center of outsideStrokeRect at world (150, 290) -> local (50, 50) samples BrandBlue.
    hitSpy.mockReturnValueOnce(outsideStrokeRect.id)
    expect(sampleColorVariableAt(editor, fakeHost, 150, 290)?.id).toBe('BrandBlue')

    // Inner band of 20px inside stroke at local (15, 50) -> world (315, 290) samples BorderRed.
    hitSpy.mockReturnValueOnce(insideStrokeRect.id)
    expect(sampleColorVariableAt(editor, fakeHost, 315, 290)?.id).toBe('BorderRed')

    // Singular nested transform fails closed with undefined (never falls back to identity).
    hitSpy.mockReturnValueOnce(singularRect.id)
    expect(sampleColorVariableAt(editor, fakeHost, 10, 420)).toBeUndefined()
  })
})

// ============================================================================
// Issue #7959 — font-style-toggle.ts
// ============================================================================
describe('#7959 font-style-toggle no-bold fallback preservation, hidden/pending-edit guards, clean plain-text italic, bound weight & variable font recognition', () => {
  test('keeps Thin fontId and preserves mixed-font runs when family has no bold face; recognizes bound weight and embedded variable font', () => {
    const staticData = staticFontBase64()
    const varData = variableFontBase64()
    const doc = blank('FontStyle7959')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.typo = { name: 'Typo', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.typo = 'Default'
    sys.variables.BoldWeight = { name: 'BoldWeight', collection: 'typo', kind: 'number', values: { Default: 700 } }

    doc.fonts = {
      'acme-thin': { family: 'Acme', postscript: 'Acme-Thin', data: staticData },
      'acme-light': { family: 'Acme', postscript: 'Acme-Light', data: staticData },
      'other-bold': { family: 'OtherSans', postscript: 'OtherSans-Bold', data: staticData },
      'var-noto': { family: 'CustomVar', postscript: 'CustomVar-Regular', data: varData },
    }

    const mixedThin = node('text', 0, 0, 200, 40)
    mixedThin.text = 'Hello World'
    mixedThin.textStyle = { ...defaultTextStyle(), fontId: 'acme-thin', weight: 100 }
    mixedThin.textRuns = [{ start: 6, end: 11, fontId: 'other-bold', weight: 700 }]

    const plainText = node('text', 0, 60, 200, 40)
    plainText.text = 'Plain Text'
    plainText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400, italic: false }

    const hiddenText = node('text', 0, 120, 200, 40)
    hiddenText.visible = false
    hiddenText.text = 'Hidden'
    hiddenText.textStyle = { ...defaultTextStyle(), weight: 400 }

    const varBoldText = node('text', 0, 180, 200, 40)
    varBoldText.text = 'Bound Bold'
    varBoldText.textStyle = { ...defaultTextStyle(), weight: 400 }
    varBoldText.bindings = { 'textStyle.weight': 'BoldWeight' }

    for (const item of [mixedThin, plainText, hiddenText, varBoldText]) doc.nodes[item.id] = item
    doc.pages[0].children = [mixedThin.id, plainText.id, hiddenText.id, varBoldText.id]
    assertWasmValid(doc)

    // 1. No bold face in Acme (only Thin 100 + Light 300) -> findSiblingFontFace returns undefined.
    expect(findSiblingFontFace(doc, 'acme-thin', 700, false)).toBeUndefined()

    // 4a. Embedded variable font with wght axis is recognized by findSiblingFontFace.
    expect(findSiblingFontFace(doc, 'var-noto', 700, false)).toMatchObject({
      fontId: 'var-noto',
      weight: 700,
      italic: false,
      needsLoad: false,
    })

    // 4b. isNodeBold resolves node.bindings['textStyle.weight'] even when literal weight is 400.
    expect(isNodeBold(doc, varBoldText)).toBe(true)

    const editor = makeEditor(doc)

    // 1b. Toggling bold on mixedThin keeps 'acme-thin' and preserves mixed run 'other-bold'!
    expect(applyCanvasBoldItalicToggle(editor, [mixedThin.id], 'bold', 'Bold')).toBe(true)
    const afterMixed = editor.state.doc.nodes[mixedThin.id]
    expect(afterMixed.textStyle?.fontId).toBe('acme-thin')
    expect(afterMixed.textStyle?.weight).toBe(700)
    expect(afterMixed.textRuns?.[0]?.fontId).toBe('other-bold')

    // 2. Hidden text flushes pending edits and fails closed without changing weight.
    let flushed = false
    const unregister = registerPendingEdit(editor, {
      dirty: () => !flushed,
      commit: () => { flushed = true; return true },
    })
    try {
      expect(applyCanvasBoldItalicToggle(editor, [hiddenText.id], 'bold', 'Bold')).toBe(false)
      expect(flushed).toBe(true)
      expect(editor.state.doc.nodes[hiddenText.id].textStyle?.weight).toBe(400)
    } finally {
      unregister()
    }

    // 3. Plain text italic toggle keeps textRuns === undefined (no redundant full-length textRuns).
    expect(applyCanvasBoldItalicToggle(editor, [plainText.id], 'italic', 'Italic')).toBe(true)
    expect(editor.state.doc.nodes[plainText.id].textStyle?.italic).toBe(true)
    expect(editor.state.doc.nodes[plainText.id].textRuns).toBeUndefined()
    expect(applyCanvasBoldItalicToggle(editor, [plainText.id], 'italic', 'Italic')).toBe(true)
    expect(editor.state.doc.nodes[plainText.id].textStyle?.italic).toBe(false)
    expect(editor.state.doc.nodes[plainText.id].textRuns).toBeUndefined()

    // 4c. Toggling bold on variable-bound bold text turns it OFF (unbinds + sets 400).
    expect(applyCanvasBoldItalicToggle(editor, [varBoldText.id], 'bold', 'Bold')).toBe(true)
    expect(editor.state.doc.nodes[varBoldText.id].bindings?.['textStyle.weight']).toBeUndefined()
    expect(editor.state.doc.nodes[varBoldText.id].textStyle?.weight).toBe(400)
  })
})

// ============================================================================
// Issue #7960 — editor-geometry-actions.ts
// ============================================================================
describe('#7960 geometry divide empty-guard, slice/slot cleanup, hidden/connector/singular guards, pending edit flush, and en localization', () => {
  test('divide fails closed on empty results, hidden layers, connectors, and singular parent frames; prunes slice refs & updates slots; flushes pending edits and localizes labels', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Geometry7960')
    doc.schemaVersion = 42

    const divA = node('rectangle', 0, 0, 100, 80)
    divA.fills = [paint('#ff0000')]
    const divB = node('rectangle', 50, 0, 100, 80)
    divB.fills = [paint('#0000ff')]

    const slice = node('slice', 0, 0, 200, 100)

    const hiddenA = node('rectangle', 0, 120, 80, 60)
    hiddenA.visible = false
    const hiddenB = node('rectangle', 40, 120, 80, 60)
    hiddenB.visible = false

    const rectForConn = node('rectangle', 120, 200, 80, 40)
    const connA = node('vector', 0, 220, 80, 10)
    connA.connector = {
      style: 'straight',
      from: { nodeId: divA.id, anchor: { x: 1, y: 0.5 }, point: { x: 100, y: 40 } },
      to: { nodeId: rectForConn.id, anchor: { x: 0, y: 0.5 }, point: { x: 120, y: 220 } },
    }

    const visFlat = node('rectangle', 260, 0, 80, 60)
    visFlat.fills = [paint('#22c55e')]

    // 2-level valid 1e-4 scaled nested frames
    const outerTiny = node('frame', 0, 320, 100, 100)
    outerTiny.transform = [1e-4, 0, 0, 1e-4, 0, 320]
    const innerTiny = node('frame', 0, 0, 100, 100)
    innerTiny.transform = [1e-4, 0, 0, 1e-4, 0, 0]
    const tinyA = node('rectangle', 0, 0, 40, 40)
    const tinyB = node('rectangle', 20, 0, 40, 40)
    innerTiny.children = [tinyA.id, tinyB.id]
    outerTiny.children = [innerTiny.id]

    // Component slot host for divide slot-root replacement
    const master = node('frame', 400, 0, 200, 120)
    master.component = { variants: {}, properties: {} }
    const slotHost = node('frame', 10, 10, 180, 100)
    master.children = [slotHost.id]
    const slotA = node('rectangle', 0, 0, 60, 40)
    const slotB = node('rectangle', 30, 0, 60, 40)

    for (const item of [
      divA, divB, slice, hiddenA, hiddenB, connA, rectForConn, visFlat,
      outerTiny, innerTiny, tinyA, tinyB, master, slotHost, slotA, slotB,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [
      divA.id, divB.id, slice.id, hiddenA.id, hiddenB.id, connA.id, rectForConn.id,
      visFlat.id, outerTiny.id, master.id, slotA.id, slotB.id,
    ]
    setSliceLayerMode(doc, slice, 2, [divA.id, visFlat.id])
    stampKeys(doc, master.id)
    declareSlot(doc, slotHost.id, 'Content', 'slotContent')
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    let instId = ''
    editor.change('Insert slot instance', draft => {
      instId = insertInstance(draft, master.id, draft.pages[0].id, { x: 400, y: 180 })
      assignSlot(draft, instId, 'slotContent', [slotA.id, slotB.id])
    })

    // 1. Empty divide result never deletes selected layers.
    editor.select([divA.id, divB.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: async () => [] }, 'divide')
    expect(editor.state.doc.nodes[divA.id]).toBeDefined()
    expect(editor.state.doc.nodes[divB.id]).toBeDefined()
    expect(editor.state.selection).toEqual([divA.id, divB.id])

    // 2. Hidden layers, connectors, and singular nested parent fail closed before calling runGeometry.
    const spyRun = vi.fn(realRunGeometry)
    editor.select([hiddenA.id, hiddenB.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()
    expect(editor.state.doc.nodes[hiddenA.id]).toBeDefined()

    editor.select([connA.id, rectForConn.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()
    expect(editor.state.doc.nodes[connA.id]).toBeDefined()

    editor.select([tinyA.id, tinyB.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()
    expect(editor.state.doc.nodes[tinyA.id]).toBeDefined()
    expect(editor.state.message).toContain('singular')

    // 3. Valid divide prunes deleted IDs from Sketch slice includedLayerIds, flushes pending edits, and records English undo label.
    let divideFlushed = false
    const unregDivide = registerPendingEdit(editor, {
      dirty: () => !divideFlushed,
      commit: () => { divideFlushed = true; return true },
    })
    const busyMessages: string[] = []
    const origSet = editor.set.bind(editor)
    vi.spyOn(editor, 'set').mockImplementation(patch => {
      if (patch.busy && patch.message) busyMessages.push(patch.message)
      origSet(patch)
    })
    try {
      editor.select([divA.id, divB.id])
      await applyGeometry({ editor, disposed: () => false, runGeometry: realRunGeometry }, 'divide')
      expect(divideFlushed).toBe(true)
      expect(editor.undoLabel).toBe('Vector Operation')
      expect(busyMessages).toContain('Calculating geometry…')
      expect(editor.state.doc.nodes[divA.id]).toBeUndefined()
      expect(editor.state.doc.nodes[divB.id]).toBeUndefined()
      expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([visFlat.id])
      assertWasmValid(structuredClone(editor.state.doc))
    } finally {
      unregDivide()
    }

    // 3b. Valid divide inside a component slot host updates slotContents cleanly.
    editor.select([slotA.id, slotB.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: realRunGeometry }, 'divide')
    expect(editor.state.selection.length).toBeGreaterThanOrEqual(2)
    expect(editor.state.doc.nodes[instId].instance?.slotContents?.slotContent).toEqual(editor.state.selection)
    assertWasmValid(structuredClone(editor.state.doc))

    // 4. flattenSelection flushes pending edits and records English undo & busy labels.
    let flattenFlushed = false
    const unregFlatten = registerPendingEdit(editor, {
      dirty: () => !flattenFlushed,
      commit: () => { flattenFlushed = true; return true },
    })
    try {
      editor.select([visFlat.id])
      await flattenSelection({ editor, disposed: () => false, runGeometry: realRunGeometry })
      expect(flattenFlushed).toBe(true)
      expect(editor.undoLabel).toBe('Flatten')
      expect(busyMessages).toContain('Flattening…')
      assertWasmValid(structuredClone(editor.state.doc))
    } finally {
      unregFlatten()
    }
  })
})
