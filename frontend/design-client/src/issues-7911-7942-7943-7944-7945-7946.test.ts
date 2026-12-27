/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { Drag } from './canvas-types'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  collectExportablePdfFrames,
  exportFramesToPdfBook,
  maxPdfBookBytes,
  maxPdfBookFrames,
} from './export-frames-pdf'
import {
  PencilInput,
  defaultBrush,
  defaultPencil,
  freehandNode,
  freehandToolActionLabel,
  normalizeFreehandColor,
} from './freehand'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { SaveCoordinator, localOpen, paginateLocalEntries, type LocalRecord } from './local-store'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { registerPendingEdit } from './pending-edits'
import {
  orderedPageFrames,
  previewFrameRadiiCss,
  shouldUseTransparentOverlay,
} from './prototype-preview-layout'
import { resetResourceLimitsForTests } from './resource-budget'
import { colorPlan, documentColorChoices, replaceDocumentColors } from './sketch-find-color'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { applySketchRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import { pageFdDocument, pageSketchDocument, selectedSketchDocument } from './sketch-selection-export'
import {
  beginVectorEdgeInsert,
  previewVectorVertexDrag,
  vectorEdgeBendPatch,
  vectorVertexDragDelta,
} from './vector-edit-gestures'
import { editablePointCorner, editablePointCorners, setEditablePointCorners } from './vector-point-corners'

const editors: Editor[] = []

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  resetResourceLimitsForTests()
})

describe('Issue #7911: PDF frame collection, prototype preview layout, and local store', () => {
  test('collectExportablePdfFrames marks singular zero-scale rotated frames as inspection-blocked without aborting healthy siblings', () => {
    const doc = blank('PDF singular frame')
    const healthy = node('frame', 0, 0, 200, 120)
    healthy.name = 'HealthyFrame'
    const singular = node('frame', 10, 10, 100, 100)
    singular.name = 'SingularFrame'
    singular.transform = [0, 1, 0, 0, 10, 10]
    doc.nodes = { [healthy.id]: healthy, [singular.id]: singular }
    doc.pages[0].children = [singular.id, healthy.id]

    const frames = collectExportablePdfFrames(doc, { laidOut: true })
    expect(frames).toHaveLength(2)
    const foundHealthy = frames.find(frame => frame.id === healthy.id)
    const foundSingular = frames.find(frame => frame.id === singular.id)
    expect(foundHealthy?.blocked).toBeUndefined()
    expect(foundSingular?.blocked).toBe('inspection')
    expect(foundSingular?.worldToPage).toBeUndefined()
  })

  test('PDF book limits read resourceLimits() dynamically instead of freezing module-load ceilings', async () => {
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          coreDesktop: {
            resourceBudget: {
              memoryBytes: 64 * 1024 * 1024,
              diskAvailableBytes: 1024 * 1024,
              diskTotalBytes: 2 * 1024 * 1024,
            },
          },
        },
      })
      resetResourceLimitsForTests()
      expect(maxPdfBookFrames()).toBe(512)
      expect(maxPdfBookBytes()).toBe(1024 * 1024)

      // Raise the disk ceiling to verify dynamic re-read after reset.
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          coreDesktop: {
            resourceBudget: {
              memoryBytes: 512 * 1024 * 1024,
              diskAvailableBytes: 8 * 1024 * 1024 * 1024,
              diskTotalBytes: 16 * 1024 * 1024 * 1024,
            },
          },
        },
      })
      resetResourceLimitsForTests()
      expect(maxPdfBookBytes()).toBe(128 * 1024 * 1024)

      // Tiny byte budget triggers the size-limit error dynamically during PDF book export.
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          coreDesktop: {
            resourceBudget: {
              memoryBytes: 64 * 1024 * 1024,
              diskAvailableBytes: 32,
              diskTotalBytes: 64,
            },
          },
        },
      })
      resetResourceLimitsForTests()
      const doc = blank('Tiny PDF ceiling')
      const frame = node('frame', 0, 0, 100, 100)
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]
      await expect(exportFramesToPdfBook(doc, { frameIds: [frame.id] })).rejects.toThrow(
        'PDF exceeds the export size limit',
      )
    } finally {
      if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow)
      else Reflect.deleteProperty(globalThis, 'window')
      resetResourceLimitsForTests()
    }
  })

  test('shouldUseTransparentOverlay respects node and fill blend modes, previewFrameRadiiCss rejects non-finite/non-positive zoom, and orderedPageFrames guards cyclic sections', () => {
    const doc = blank('Overlay blend and cycles')
    const normalOpaque = node('frame', 0, 0, 200, 120)
    const passThroughOpaque = node('frame', 0, 0, 200, 120)
    passThroughOpaque.blend = 'pass-through'
    const multiplyNode = node('frame', 0, 0, 200, 120)
    multiplyNode.blend = 'multiply'
    const multiplyFill = node('frame', 0, 0, 200, 120)
    multiplyFill.fills = [{ ...paint('#ffffff'), blend: 'multiply' }]

    expect(shouldUseTransparentOverlay(doc, normalOpaque, false)).toBe(false)
    expect(shouldUseTransparentOverlay(doc, passThroughOpaque, false)).toBe(false)
    expect(shouldUseTransparentOverlay(doc, multiplyNode, false)).toBe(true)
    expect(shouldUseTransparentOverlay(doc, multiplyFill, false)).toBe(true)

    expect(previewFrameRadiiCss([8, 8, 8, 8], Infinity)).toBeUndefined()
    expect(previewFrameRadiiCss([8, 8, 8, 8], -Infinity)).toBeUndefined()
    expect(previewFrameRadiiCss([8, 8, 8, 8], Number.NaN)).toBeUndefined()
    expect(previewFrameRadiiCss([8, 8, 8, 8], 0)).toBeUndefined()
    expect(previewFrameRadiiCss([8, 8, 8, 8], -1)).toBeUndefined()
    expect(previewFrameRadiiCss([1e308, 0, 0, 0], 10)).toBeUndefined()
    expect(previewFrameRadiiCss([8, 8, 8, 8], 0.5)).toBe('4px 4px 4px 4px')

    const s1 = node('section', 0, 0, 400, 300)
    const s2 = node('section', 450, 0, 400, 300)
    const f1 = node('frame', 10, 10, 100, 100)
    f1.name = 'ScreenA'
    const f2 = node('frame', 500, 10, 100, 100)
    f2.name = 'ScreenB'
    s1.children = [f1.id, s2.id]
    s2.children = [f2.id, s1.id]
    doc.nodes = { [s1.id]: s1, [s2.id]: s2, [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [s1.id]

    const frames = orderedPageFrames(doc, doc.pages[0].id)
    expect(frames.map(frame => frame.name)).toEqual(['ScreenA', 'ScreenB'])
  })

  test('SaveCoordinator fences queued saves across reopen/restore epochs so stale edits never overwrite the reopened document', async () => {
    const writes: Array<{
      doc: DesignDocument
      expectedRevision: number
      resolve: (record: LocalRecord) => void
      reject: (error: Error) => void
    }> = []
    const durableCalls: Array<{ rev: number; version: number; name: string }> = []
    const statuses: Array<{ dirty: boolean; error?: string }> = []

    const coord = new SaveCoordinator(
      (doc, expectedRevision = 0) =>
        new Promise<LocalRecord>((resolve, reject) => {
          writes.push({ doc, expectedRevision, resolve, reject })
        }),
      status => statuses.push({ dirty: status.dirty, error: status.error }),
      (record, version) => durableCalls.push({ rev: record.revision, version, name: record.document.name }),
    )

    const docOld = blank('DocOld')
    const docId = docOld.id
    coord.open({ document: docOld, revision: 1, updatedAt: 100 }, 0)

    const edit1 = { ...docOld, name: 'Edit1' }
    const abandonedEdit2 = { ...docOld, name: 'AbandonedEdit2' }
    coord.observe(edit1, 1)
    const p1 = coord.save(edit1, 1)
    coord.observe(abandonedEdit2, 2)
    const p2 = coord.save(abandonedEdit2, 2)

    await Promise.resolve()
    await Promise.resolve()
    expect(writes).toHaveLength(1)
    expect(writes[0].expectedRevision).toBe(1)

    // Reopen / restore the same document at revision 5 while p1 is still in flight and p2 is queued.
    const docFresh = { ...docOld, name: 'DocFresh' }
    coord.open({ document: docFresh, revision: 5, updatedAt: 500 }, 0)
    expect(coord.dirty).toBe(false)
    expect(coord.durableRevision(docId, 0)).toBe(5)

    // Complete p1; neither p1's receipt nor queued p2 may touch revision/durable or invoke commit for AbandonedEdit2.
    writes[0].resolve({ document: edit1, revision: 2, updatedAt: 200 })
    await p1
    await p2

    expect(writes).toHaveLength(1)
    expect(durableCalls).toEqual([])
    expect(coord.dirty).toBe(false)
    expect(coord.durableRevision(docId, 0)).toBe(5)

    // A subsequent edit in the new epoch commits against revision 5 cleanly.
    const editFresh = { ...docFresh, name: 'EditFresh1' }
    coord.observe(editFresh, 1)
    const p3 = coord.save(editFresh, 1)
    await Promise.resolve()
    await Promise.resolve()
    expect(writes).toHaveLength(2)
    expect(writes[1].expectedRevision).toBe(5)
    expect(writes[1].doc.name).toBe('EditFresh1')
    writes[1].resolve({ document: editFresh, revision: 6, updatedAt: 600 })
    await p3
    expect(coord.dirty).toBe(false)
    expect(coord.durableRevision(docId, 1)).toBe(6)
    expect(durableCalls).toEqual([{ rev: 6, version: 1, name: 'EditFresh1' }])

    // Negative control: invalid pagination limit still throws.
    expect(() => paginateLocalEntries([], { limit: 0 })).toThrow()
  })

  test('localOpen returns admitted legacy document when session current is empty and documents current holds a valid legacy copy', async () => {
    const legacy = blank('Legacy Recovered')
    const stores = new Map<string, Map<string, unknown>>([
      ['documents', new Map<string, unknown>([['current', structuredClone(legacy)]])],
      ['session', new Map<string, unknown>()],
    ])
    let closed = false
    const fakeIdb = {
      open() {
        const req: { result?: unknown; onsuccess?: () => void } = {}
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: (name: string) => stores.has(name) },
            transaction: () => {
              const tx: {
                oncomplete?: () => void
                objectStore: (name: string) => { get: (key: string) => unknown }
              } = {
                objectStore: (name: string) => ({
                  get: (key: string) => {
                    const r: { result?: unknown; onsuccess?: () => void } = {}
                    queueMicrotask(() => {
                      r.result = structuredClone(stores.get(name)?.get(key))
                      r.onsuccess?.()
                      queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()))
                    })
                    return r
                  },
                }),
              }
              return tx
            },
            close: () => {
              closed = true
            },
          }
          req.onsuccess?.()
        })
        return req
      },
    }
    const prevIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
    try {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: fakeIdb,
      })
      const opened = await localOpen()
      expect(opened).not.toBeNull()
      expect(opened?.document).toEqual(legacy)
      expect(opened?.revision).toBe(0)
      expect(typeof opened?.updatedAt).toBe('number')
      expect(closed).toBe(true)
    } finally {
      if (prevIdb) Object.defineProperty(globalThis, 'indexedDB', prevIdb)
      else Reflect.deleteProperty(globalThis, 'indexedDB')
    }
  })
})

describe('Issue #7942: Sketch Rotate Copies guards, pending edits, and undo localization', () => {
  test('blocks anchored connectors, hidden layers, children in hidden groups, and ComponentSet variants / main components', () => {
    const doc = blank('Rotate copies guards')
    doc.schemaVersion = 10
    const petal = node('rectangle', 0, 0, 60, 60)
    const anchorB = node('rectangle', 200, 0, 60, 60)
    const conn = node('vector', 60, 30, 140, 20)
    conn.connector = {
      from: { point: { x: 60, y: 30 }, nodeId: petal.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 200, y: 30 }, nodeId: anchorB.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    const freeConn = node('vector', 60, 70, 140, 20)
    freeConn.connector = {
      from: { point: { x: 60, y: 70 } },
      to: { point: { x: 200, y: 70 } },
      style: 'straight',
    }
    const hiddenLayer = node('rectangle', 0, 100, 40, 40)
    hiddenLayer.visible = false
    const hiddenGroup = node('group', 100, 100, 80, 80)
    hiddenGroup.visible = false
    const childInHidden = node('rectangle', 10, 10, 40, 40)
    const shapeMaskInHidden = node('rectangle', 10, 10, 40, 40)
    shapeMaskInHidden.mask = true
    shapeMaskInHidden.maskType = 'shape'
    shapeMaskInHidden.visible = false
    hiddenGroup.children = [childInHidden.id, shapeMaskInHidden.id]

    const visibleFrame = node('frame', 100, 200, 120, 120)
    const activeHiddenShapeMask = node('rectangle', 20, 20, 40, 80)
    activeHiddenShapeMask.mask = true
    activeHiddenShapeMask.maskType = 'shape'
    activeHiddenShapeMask.visible = false
    visibleFrame.children = [activeHiddenShapeMask.id]

    const compSet = node('frame', 300, 0, 200, 120)
    compSet.componentSet = true
    const variant = node('frame', 10, 10, 80, 40)
    variant.component = { variants: { State: 'Primary' }, properties: {} }
    compSet.children = [variant.id]

    const standaloneMaster = node('frame', 300, 160, 80, 40)
    standaloneMaster.component = { variants: {}, properties: {} }
    const artInsideMaster = node('rectangle', 10, 10, 20, 20)
    standaloneMaster.children = [artInsideMaster.id]

    doc.nodes = Object.fromEntries(
      [
        petal,
        anchorB,
        conn,
        freeConn,
        hiddenLayer,
        hiddenGroup,
        childInHidden,
        shapeMaskInHidden,
        visibleFrame,
        activeHiddenShapeMask,
        compSet,
        variant,
        standaloneMaster,
        artInsideMaster,
      ].map(item => [item.id, item]),
    )
    doc.pages[0].children = [
      petal.id,
      anchorB.id,
      conn.id,
      freeConn.id,
      hiddenLayer.id,
      hiddenGroup.id,
      visibleFrame.id,
      compSet.id,
      standaloneMaster.id,
    ]

    interfacePreference.set({ uiMode: 'sketch' })
    const editor = trackEditor(doc)

    editor.select([conn.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    editor.select([freeConn.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    editor.select([hiddenLayer.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    editor.select([childInHidden.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    editor.select([shapeMaskInHidden.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    // Active hidden Sketch shape mask inside a visible parent remains allowed (#7313).
    editor.select([activeHiddenShapeMask.id])
    expect(rotateCopiesTarget(editor)).not.toBeNull()

    editor.select([variant.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    editor.select([compSet.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    editor.select([standaloneMaster.id])
    expect(rotateCopiesTarget(editor)).toBeNull()

    // Positive controls: ordinary visible layer and artwork inside a master component remain allowed.
    editor.select([petal.id])
    expect(rotateCopiesTarget(editor)).not.toBeNull()
    editor.select([artInsideMaster.id])
    expect(rotateCopiesTarget(editor)).not.toBeNull()
  })

  test('flushes pending edits before applying and localizes undo label in English and Chinese', () => {
    const doc = blank('Rotate copies pending edits')
    const petal = node('rectangle', 40, 40, 60, 60)
    doc.nodes[petal.id] = petal
    doc.pages[0].children = [petal.id]

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = trackEditor(doc)
    editor.select([petal.id])
    const target = rotateCopiesTarget(editor)
    expect(target).not.toBeNull()
    if (!target) return

    let flushed = false
    const unregister = registerPendingEdit(editor, {
      dirty: () => !flushed,
      commit: () => {
        flushed = true
        return true
      },
    })
    const committed = applySketchRotateCopies(editor, target, 2)
    unregister()
    expect(flushed).toBe(true)
    expect(committed?.status).toBe('committed')
    expect(editor.undoLabel).toBe('Rotate Copies')

    // Failing pending edit blocks the command cleanly.
    const before = editor.state.doc
    editor.select([petal.id])
    const target2 = rotateCopiesTarget(editor)
    expect(target2).not.toBeNull()
    if (!target2) return
    const unregisterFail = registerPendingEdit(editor, {
      dirty: () => true,
      commit: () => false,
    })
    expect(applySketchRotateCopies(editor, target2, 1)).toBeUndefined()
    unregisterFail()
    expect(editor.state.doc).toBe(before)

    // Chinese locale keeps Chinese undo label.
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const targetZh = rotateCopiesTarget(editor)
    expect(targetZh).not.toBeNull()
    if (!targetZh) return
    expect(applySketchRotateCopies(editor, targetZh, 1)?.status).toBe('committed')
    expect(editor.undoLabel).toBe('旋转副本')
  })
})

describe('Issue #7943: Sketch Find & Replace Color short hex, 3D extrusion, base modes, empty bindings cleanup, and localization', () => {
  test('supports 3/4-digit short hex, 3D extrusion color, inactive base collection modes, empty bindings cleanup, and localized undo label', () => {
    const doc = blank('Find color comprehensive')
    doc.schemaVersion = 44
    const system = (doc.designSystem = emptySystem())
    system.collections.brand = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    system.activeModes.brand = 'Light'
    system.variables.brandColor = {
      name: 'Primary',
      collection: 'brand',
      kind: 'color',
      values: { Light: '#ff0000', Dark: '#112233' },
    }

    const redRect = node('rectangle', 0, 0, 80, 60)
    redRect.fills = [paint('#ff0000')]
    const alphaRect = node('rectangle', 90, 0, 80, 60)
    alphaRect.fills = [{ ...paint('#ff0000'), opacity: 0x88 / 255 }]
    const box3d = node('rectangle', 180, 0, 80, 60)
    box3d.fills = [paint('#334455')]
    box3d.spatial = {
      pose: {
        rotateX: 15,
        rotateY: 20,
        rotateZ: 0,
        depth: 10,
        origin: [0.5, 0.5],
        backfaceVisible: true,
        visible: true,
        extrusion: { depth: 18, color: '#12ab34', lighting: 0.6 },
      },
    }
    const varRect = node('rectangle', 270, 0, 80, 60)
    varRect.fills = [paint('#ff0000')]
    varRect.bindings = { 'fills.0.color': 'brandColor' }

    doc.nodes = Object.fromEntries(
      [redRect, alphaRect, box3d, varRect].map(item => [item.id, item]),
    )
    doc.pages[0].children = [redRect.id, alphaRect.id, box3d.id, varRect.id]

    // 1. Short 3-digit (#f00 -> #0f0) and 4-digit (#f008 -> #0f08) hex.
    const short3Plan = colorPlan(doc, {
      find: { color: '#f00', opacity: 1 },
      replace: { color: '#0f0', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(short3Plan.changes.map(c => c.id)).toEqual([redRect.id])
    expect(short3Plan.changes[0].next.color).toBe('#00ff00')

    const short4Plan = colorPlan(doc, {
      find: { color: '#f008', opacity: 1 },
      replace: { color: '#0f08', opacity: 1 },
      allOpacities: false,
      preserveOpacity: false,
    })
    expect(short4Plan.changes.map(c => c.id)).toEqual([alphaRect.id])

    // 2. 3D extrusion color appears in documentColorChoices and can be replaced directly (non-bindable).
    expect(documentColorChoices(doc).some(choice => choice.color === '#12ab34')).toBe(true)
    const extPlan = colorPlan(doc, {
      find: { color: '#12ab34', opacity: 1 },
      replace: { color: '#56cd78', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(extPlan.changes).toEqual([
      { id: box3d.id, path: 'spatial.pose.extrusion.color', next: { color: '#56cd78', opacity: 1 } },
    ])
    const extBindPlan = colorPlan(doc, {
      find: { color: '#12ab34', opacity: 1 },
      replace: { color: '#ff0000', opacity: 1, variable: 'brandColor' },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(extBindPlan.changes).toHaveLength(0)
    expect(extBindPlan.skipped).toBe(1)

    // 3. Base collection accepts inactive Dark mode color (#112233) for brandColor variable.
    const darkModeVarPlan = colorPlan(doc, {
      find: { color: '#112233', opacity: 1, variable: 'brandColor' },
      replace: { color: '#0066ff', opacity: 1 },
      allOpacities: true,
      preserveOpacity: true,
    })
    expect(darkModeVarPlan.changes.map(c => c.id)).toEqual([varRect.id])

    // Rejects color not belonging to any mode of brandColor.
    const bogusVarPlan = colorPlan(doc, {
      find: { color: '#998877', opacity: 1, variable: 'brandColor' },
      replace: { color: '#0066ff', opacity: 1 },
      allOpacities: true,
      preserveOpacity: true,
    })
    expect(bogusVarPlan.changes).toHaveLength(0)

    // 4. Replace in English mode: unbinding removes empty bindings: {}, extrusion updates cleanly, and undoLabel is localized.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = trackEditor(doc)

    expect(
      replaceDocumentColors(editor, editor.state.doc, {
        find: { color: '#112233', opacity: 1, variable: 'brandColor' },
        replace: { color: '#0066ff', opacity: 1 },
        allOpacities: true,
        preserveOpacity: true,
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[varRect.id].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[varRect.id].fills[0].color).toBe('#0066ff')
    expect(editor.undoLabel).toBe('Find and Replace Color')

    expect(
      replaceDocumentColors(editor, editor.state.doc, {
        find: { color: '#12ab34', opacity: 1 },
        replace: { color: '#56cd78', opacity: 1 },
        allOpacities: false,
        preserveOpacity: true,
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[box3d.id].spatial?.pose?.extrusion?.color).toBe('#56cd78')

    expect(
      replaceDocumentColors(editor, editor.state.doc, {
        find: { color: '#f00', opacity: 1 },
        replace: { color: '#0f0', opacity: 1 },
        allOpacities: false,
        preserveOpacity: true,
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[redRect.id].fills[0].color).toBe('#00ff00')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('Issue #7944: Freehand closed-loop seam weld, smoothing=0, CSS colors, stylized dot cap/name, and i18n', () => {
  test('welds coincident closed-loop seam without zero-length ghost edge or duplicate vertices', () => {
    const loopSamples = Array.from({ length: 33 }, (_, i) => {
      const angle = (i / 32) * Math.PI * 2
      return {
        x: 100 + Math.cos(angle) * 50,
        y: 100 + Math.sin(angle) * 50,
        pressure: 0.5,
      }
    })
    // Ensure exact first === last match.
    loopSamples[32] = { ...loopSamples[0] }

    const closed = freehandNode(uid(), loopSamples, { ...defaultPencil(false), smoothing: 0.5 }, 1, 'pencil', 'figma', 'en')
    const network = closed.network
    expect(network).toBeDefined()
    if (!network) return
    expect(network.edges.length).toBe(network.vertices.length)
    expect(network.edges.length).toBeGreaterThanOrEqual(3)

    const uniqueCoords = new Set(network.vertices.map(v => `${v.x.toFixed(4)},${v.y.toFixed(4)}`))
    expect(uniqueCoords.size).toBe(network.vertices.length)

    const byId = new Map(network.vertices.map(v => [v.id, v]))
    for (const edge of network.edges) {
      const from = byId.get(edge.from)
      const to = byId.get(edge.to)
      expect(from).toBeDefined()
      expect(to).toBeDefined()
      expect(edge.from).not.toBe(edge.to)
      if (from && to) {
        expect(Math.hypot(from.x - to.x, from.y - to.y)).toBeGreaterThan(1e-3)
      }
    }

    const doc = blank('Welded loop')
    doc.nodes[closed.id] = closed
    doc.pages[0].children = [closed.id]
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('accepts smoothing=0, normalizes 3/4-digit hex & rgb()/rgba(), preserves stylized dot cap/name, and localizes labels/errors', () => {
    const openSamples = [
      { x: 10, y: 10, pressure: 0.5 },
      { x: 40, y: 20, pressure: 0.5 },
      { x: 80, y: 10, pressure: 0.5 },
    ]
    const rawPencil = freehandNode(
      uid(),
      openSamples,
      { ...defaultPencil(false), smoothing: 0, color: '#f00' },
      1,
      'pencil',
      'figma',
      'en',
    )
    expect(rawPencil.kind).toBe('vector')
    expect(rawPencil.name).toBe('Pencil path')
    expect(rawPencil.strokes[0].paint.color).toBe('#ff0000')

    // Negative smoothing throws localized error.
    expect(() =>
      freehandNode(uid(), openSamples, { ...defaultPencil(false), smoothing: -0.5 }, 1, 'pencil', 'figma', 'en'),
    ).toThrow('Invalid brush settings')
    expect(() =>
      freehandNode(uid(), openSamples, { ...defaultPencil(false), smoothing: -0.5 }, 1, 'pencil', 'figma', 'zh-CN'),
    ).toThrow('无效的画笔设置')

    // CSS short hex and rgb()/rgba() normalization.
    expect(normalizeFreehandColor('#f00')).toBe('#ff0000')
    expect(normalizeFreehandColor('#f008')).toBe('color(srgb 1 0 0 / 0.53333333)')
    expect(normalizeFreehandColor('rgb(255, 0, 0)')).toBe('#ff0000')
    expect(normalizeFreehandColor('rgba(255, 0, 0, 0.5)')).toBe('color(srgb 1 0 0 / 0.5)')
    expect(normalizeFreehandColor('rgb(300, 0, 0)')).toBeNull()

    // Stylized DrawBrush single-click dot preserves cap and localized dot name.
    const stylizedDotEn = freehandNode(
      uid(),
      [{ x: 50, y: 50, pressure: 0.5 }],
      { ...defaultBrush(), style: 'heist', cap: 'square', color: 'rgb(255, 0, 0)' },
      1,
      'brush',
      'figma',
      'en',
    )
    expect(stylizedDotEn.name).toBe('Brush dot')
    expect(stylizedDotEn.strokes[0].cap).toBe('square')
    expect(stylizedDotEn.fills[0].color).toBe('#ff0000')
    expect(stylizedDotEn.vectorBrush?.mode).toBe('stretch')

    const stylizedDotZh = freehandNode(
      uid(),
      [{ x: 50, y: 50, pressure: 0.5 }],
      { ...defaultBrush(), style: 'heist', cap: 'butt' },
      1,
      'brush',
      'figma',
      'zh-CN',
    )
    expect(stylizedDotZh.name).toBe('画笔点')
    expect(stylizedDotZh.strokes[0].cap).toBe('butt')

    // Action labels localize for all 4 tools.
    expect(freehandToolActionLabel('pencil', 'en')).toBe('Draw pencil path')
    expect(freehandToolActionLabel('brush', 'en')).toBe('Draw brush path')
    expect(freehandToolActionLabel('marker', 'en')).toBe('Draw marker path')
    expect(freehandToolActionLabel('washi-tape', 'en')).toBe('Draw washi tape')
    expect(freehandToolActionLabel('pencil', 'zh-CN')).toBe('绘制铅笔路径')

    interfacePreference.set({ locale: 'en' })
    expect(freehandToolActionLabel('brush')).toBe('Draw brush path')

    // PencilInput errors localize in English.
    const identity = (p: { clientX: number; clientY: number }) => ({ x: p.clientX, y: p.clientY })
    const badSample = new PencilInput(1, true, 'en')
    expect(() =>
      badSample.append(
        [{ clientX: Number.NaN, clientY: 0, pressure: 0.5, pointerId: 1, pointerType: 'pen' }],
        identity,
      ),
    ).toThrow('Invalid pointer sample')

    const overflow = new PencilInput(1, false, 'en')
    overflow.append(
      Array.from({ length: 8192 }, (_, i) => ({
        clientX: i,
        clientY: 0,
        pressure: 0.5,
        pointerId: 1,
        pointerType: 'mouse',
      })),
      identity,
    )
    expect(() =>
      overflow.append(
        [{ clientX: 8193, clientY: 0, pressure: 0.5, pointerId: 1, pointerType: 'mouse' }],
        identity,
      ),
    ).toThrow(/8192/)
    expect(() =>
      overflow.append(
        [{ clientX: 8193, clientY: 0, pressure: 0.5, pointerId: 1, pointerType: 'mouse' }],
        identity,
      ),
    ).not.toThrow(/\p{Script=Han}/u)

    const straightRange = new PencilInput(1, false, 'en')
    expect(() =>
      straightRange.append(
        [
          { clientX: -1e308, clientY: 0, pressure: 0.5, pointerId: 1, pointerType: 'mouse' },
          { clientX: 1e308, clientY: 0, pressure: 0.5, pointerId: 1, pointerType: 'mouse' },
        ],
        identity,
        false,
        true,
      ),
    ).toThrow('Straight-line sample exceeds valid coordinate bounds')
  })
})

describe('Issue #7945: Sketch selection/page export elseIf pruning, set-variable.targetNodeId, bindings allowlist, empty-page reviews, and i18n', () => {
  test('prunes cross-page elseIf and set-variable.targetNodeId while preserving valid same-page elseIf branches', () => {
    const doc = blank('Multipage prototype export')
    doc.schemaVersion = 44
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = {
      name: 'Theme',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    system.activeModes.theme = 'Light'
    system.variables.flag = {
      name: 'Flag',
      collection: 'theme',
      kind: 'boolean',
      values: { Light: true, Dark: false },
    }

    const p1 = doc.pages[0]
    const p2 = { id: uid(), name: 'Page 2', background: '#f5f5f5', children: [] as string[] }
    doc.pages.push(p2)

    const screen1A = node('frame', 0, 0, 300, 200)
    const screen1B = node('frame', 350, 0, 300, 200)
    const btnCrossElseIf = node('rectangle', 20, 20, 80, 30)
    const btnKeepElseIf = node('rectangle', 20, 60, 80, 30)
    const btnScopedMode = node('rectangle', 20, 100, 80, 30)
    screen1A.children = [btnCrossElseIf.id, btnKeepElseIf.id, btnScopedMode.id]

    const p2Frame = node('frame', 0, 0, 300, 200)
    p1.children = [screen1A.id, screen1B.id]
    p2.children = [p2Frame.id]
    doc.nodes = Object.fromEntries(
      [screen1A, screen1B, btnCrossElseIf, btnKeepElseIf, btnScopedMode, p2Frame].map(item => [item.id, item]),
    )

    doc.prototype = {
      startNode: screen1A.id,
      interactions: {
        // Cross-page elseIf must be pruned without crashing single-page export.
        [btnCrossElseIf.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'flag' },
                thenActions: [{ kind: 'navigate', target: screen1B.id }],
                elseIf: [
                  {
                    condition: { kind: 'literal', value: true },
                    actions: [{ kind: 'navigate', target: p2Frame.id }],
                  },
                ],
                elseActions: [],
              },
            ],
          },
        ],
        // Cross-page thenActions + valid same-page elseIf must preserve the if action & elseIf branch.
        [btnKeepElseIf.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'flag' },
                thenActions: [{ kind: 'navigate', target: p2Frame.id }],
                elseIf: [
                  {
                    condition: { kind: 'literal', value: true },
                    actions: [{ kind: 'navigate', target: screen1B.id }],
                  },
                ],
                elseActions: [],
              },
            ],
          },
        ],
        // Cross-page set-variable targetNodeId must be pruned cleanly; same-page targetNodeId stays.
        [btnScopedMode.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'set-variable',
                targetVariableSetId: 'theme',
                targetVariableModeId: 'Dark',
                targetNodeId: p2Frame.id,
              },
              {
                kind: 'set-variable',
                targetVariableSetId: 'theme',
                targetVariableModeId: 'Dark',
                targetNodeId: screen1B.id,
              },
            ],
          },
        ],
      },
    }
    expect(() => validateDocument(doc)).not.toThrow()

    const sketchPage = pageSketchDocument(doc, p1.id, 'Page 1')
    const fdPage = pageFdDocument(doc, p1.id, 'Page 1')

    for (const exported of [sketchPage, fdPage]) {
      // Cross-page elseIf dropped, valid thenActions preserved.
      const crossAction = exported.prototype?.interactions[btnCrossElseIf.id]?.[0]?.actions[0]
      expect(crossAction?.kind).toBe('if')
      expect(crossAction?.thenActions).toEqual([{ kind: 'navigate', target: screen1B.id }])
      expect(crossAction?.elseIf).toBeUndefined()

      // Valid same-page elseIf preserved even though thenActions pruned empty.
      const keepAction = exported.prototype?.interactions[btnKeepElseIf.id]?.[0]?.actions[0]
      expect(keepAction?.kind).toBe('if')
      expect(keepAction?.thenActions).toEqual([])
      expect(keepAction?.elseIf).toHaveLength(1)
      expect(keepAction?.elseIf?.[0].actions).toEqual([{ kind: 'navigate', target: screen1B.id }])

      // Cross-page set-variable.targetNodeId pruned, same-page kept.
      const modeActions = exported.prototype?.interactions[btnScopedMode.id]?.[0]?.actions
      expect(modeActions).toEqual([
        {
          kind: 'set-variable',
          targetVariableSetId: 'theme',
          targetVariableModeId: 'Dark',
          targetNodeId: screen1B.id,
        },
      ])
    }
  })

  test('retains Hotspot, FlowOverlay, Overlay, OrdinaryGroup, and Stack bindings, preserves empty-page reviews, and localizes errors', () => {
    const doc = blank('Bindings and empty page reviews')
    doc.schemaVersion = 10
    const layer = node('frame', 0, 0, 120, 80)
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]

    const bindings = {
      sketchSourceHotspot: 'true',
      sketchFlowOverlay: '{"interaction":1}',
      sketchOverlay: '{"interaction":0}',
      sketchPluginOrdinaryGroup: 'true',
      sketchStack: 'true',
    } as const
    for (const [key, value] of Object.entries(bindings)) {
      setSketchNodeBinding(doc, layer, key, value)
    }
    setSketchNodeBinding(doc, layer, 'sketchUnknownIgnored', 'nope')

    const selected = selectedSketchDocument(doc, [layer.id], 'Selection')
    const exportedNode = selected.nodes[layer.id]
    for (const [key, value] of Object.entries(bindings)) {
      expect(readSketchNodeBinding(selected, exportedNode, key)).toBe(value)
    }
    expect(readSketchNodeBinding(selected, exportedNode, 'sketchUnknownIgnored')).toBeUndefined()

    // Empty page unanchored reviews preserved on export.
    const emptyPage = { id: uid(), name: 'Empty Page', background: '#ffffff', children: [] as string[] }
    doc.pages.push(emptyPage)
    doc.reviews = [
      {
        id: uid(),
        kind: 'comment',
        pageId: emptyPage.id,
        position: { x: 40, y: 60 },
        resolved: false,
        messages: [{ id: uid(), author: 'Reviewer', text: 'Empty page note', createdAt: 1000 }],
      },
      {
        id: uid(),
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: layer.id,
        position: { x: 10, y: 10 },
        resolved: false,
        messages: [{ id: uid(), author: 'Reviewer', text: 'Other page note', createdAt: 1001 }],
      },
    ]
    const exportedEmpty = pageFdDocument(doc, emptyPage.id, 'Empty')
    expect(exportedEmpty.reviews).toHaveLength(1)
    expect(exportedEmpty.reviews?.[0].pageId).toBe(exportedEmpty.pages[0].id)
    expect(exportedEmpty.reviews?.[0].messages[0].text).toBe('Empty page note')

    // Localized errors in English and Chinese.
    interfacePreference.set({ locale: 'en' })
    expect(() => pageSketchDocument(doc, 'missing-page', 'Missing')).toThrow('Page no longer exists')
    expect(() => pageFdDocument(doc, 'missing-page', 'Missing')).toThrow('Page no longer exists')
    interfacePreference.set({ locale: 'zh-CN' })
    expect(() => pageSketchDocument(doc, 'missing-page', 'Missing')).toThrow('页面已不存在')
  })
})

describe('Issue #7946: Vector edit gestures uiMode isolation, Sketch Shift snap & 45°, edge bend cornerSource/cleanup, baseline restore, and i18n', () => {
  test('insert-point drag enforces Figma Alt vs Sketch Cmd symmetry break isolation', () => {
    const doc = blank('Insert drag isolation')
    const line = node('vector', 0, 0, 100, 20)
    line.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    line.strokes = [stroke('#111111', 2)]
    doc.nodes[line.id] = line
    doc.pages[0].children = [line.id]

    const editor = trackEditor(doc)
    const split = beginVectorEdgeInsert(line, 'e0', { x: 50, y: 0 }, false)
    expect(split).not.toBeNull()
    if (!split) return

    const makeInsertDrag = () =>
      ({
        pointerId: 1,
        pointerButton: 0,
        session: editor.sessionGeneration,
        page: doc.pages[0].id,
        kind: 'insert',
        start: { x: 50, y: 0 },
        screen: { x: 50, y: 0 },
        view: { x: 0, y: 0, zoom: 1 },
        ids: [line.id],
        matrices: { [line.id]: [1, 0, 0, 1, 0, 0] },
        sizes: {
          [line.id]: {
            width: line.width,
            height: line.height,
            transform: [...line.transform],
            sizing: line.sizing,
            network: line.network,
          },
        },
        box: { x: 0, y: 0, width: 100, height: 20 },
        node: structuredClone(line),
        insertSplit: structuredClone(split.network),
        insertNetwork: structuredClone(split.network),
        insertVertex: split.vertexId,
        originSelection: [line.id],
        moved: true,
        lastSpace: false,
      }) as unknown as Drag

    editor.begin('Insert drag isolation')
    // Figma + Meta must stay mirrored (only Alt breaks symmetry in Figma).
    const figmaMeta = makeInsertDrag()
    previewVectorVertexDrag(
      editor,
      figmaMeta,
      { x: 80, y: 15 },
      { x: 80, y: 15 },
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: true },
      'figma',
    )
    expect(figmaMeta.insertNetwork?.curveModes?.[split.vertexId]).toBe('mirrored')
    const figmaMirrorC2 = figmaMeta.insertNetwork?.edges.find(e => e.to === split.vertexId)?.c2
    expect(figmaMirrorC2?.x).toBeCloseTo(20, 4)
    expect(figmaMirrorC2?.y).toBeCloseTo(-15, 4)

    // Sketch + Alt must stay mirrored (only Meta breaks symmetry in Sketch).
    const sketchAlt = makeInsertDrag()
    previewVectorVertexDrag(
      editor,
      sketchAlt,
      { x: 80, y: 15 },
      { x: 80, y: 15 },
      { shiftKey: false, altKey: true, ctrlKey: false, metaKey: false },
      'sketch',
    )
    expect(sketchAlt.insertNetwork?.curveModes?.[split.vertexId]).toBe('mirrored')
    const sketchMirrorC2 = sketchAlt.insertNetwork?.edges.find(e => e.to === split.vertexId)?.c2
    expect(sketchMirrorC2?.x).toBeCloseTo(20, 4)
    expect(sketchMirrorC2?.y).toBeCloseTo(-15, 4)

    editor.cancel()
  })

  test('vectorVertexDragDelta keeps Sketch Shift pixel snap and supports 45° diagonal constraint in both layouts', () => {
    const idMat = [1, 0, 0, 1, 0, 0] as const

    // Sketch Shift horizontal drag snaps X to pixel step while locking Y.
    const sketchHoriz = vectorVertexDragDelta(
      { x: 0, y: 0 },
      [...idMat],
      { x: 0, y: 0 },
      { x: 10.37, y: 2.1 },
      { shift: true, sketch: true, step: 1, ctrlKey: false },
    )
    expect(sketchHoriz).toEqual({ x: 10, y: 0 })

    // Sketch Shift with subpixel anchor preserves locked Y coordinate without jumping.
    const sketchLockedSubpixel = vectorVertexDragDelta(
      { x: 10.3, y: 10.7 },
      [...idMat],
      { x: 10.3, y: 10.7 },
      { x: 15.1, y: 11.0 },
      { shift: true, sketch: true, step: 1, ctrlKey: false },
    )
    expect(10.3 + sketchLockedSubpixel.x).toBe(15)
    expect(10.7 + sketchLockedSubpixel.y).toBeCloseTo(10.7, 6)

    // Ctrl suspends Sketch pixel snap while keeping Shift constraint.
    const sketchCtrlNoSnap = vectorVertexDragDelta(
      { x: 0, y: 0 },
      [...idMat],
      { x: 0, y: 0 },
      { x: 10.37, y: 2.1 },
      { shift: true, sketch: true, step: 1, ctrlKey: true },
    )
    expect(sketchCtrlNoSnap.x).toBeCloseTo(10.37, 6)
    expect(sketchCtrlNoSnap.y).toBe(0)

    // 45° diagonal drag stays diagonal (50, 50) instead of collapsing to vertical (0, 50) in both layouts.
    const figmaDiag = vectorVertexDragDelta(
      { x: 0, y: 0 },
      [...idMat],
      { x: 0, y: 0 },
      { x: 50, y: 50 },
      { shift: true, sketch: false, step: 0, ctrlKey: false, figmaSnapStep: 1 },
    )
    expect(figmaDiag).toEqual({ x: 50, y: 50 })

    const sketchDiag = vectorVertexDragDelta(
      { x: 0, y: 0 },
      [...idMat],
      { x: 0, y: 0 },
      { x: 50, y: 50 },
      { shift: true, sketch: true, step: 1, ctrlKey: false },
    )
    expect(sketchDiag).toEqual({ x: 50, y: 50 })

    // Negative quadrant 45° diagonal (-40, 40) also holds exact 45°.
    const negDiag = vectorVertexDragDelta(
      { x: 0, y: 0 },
      [...idMat],
      { x: 0, y: 0 },
      { x: -40, y: 40 },
      { shift: true, sketch: false, step: 0, ctrlKey: false, figmaSnapStep: 1 },
    )
    expect(negDiag).toEqual({ x: -40, y: 40 })
  })

  test('vectorEdgeBendPatch preserves cornerSource radii on rounded vectors and strips stale radii/pathOffset from converted rectangles', () => {
    // 1. Vector with cornerSource radii [12, 12, 12, 12].
    const roundedVec = node('vector', 0, 0, 120, 120)
    roundedVec.fills = [paint('#3b82f6')]
    const baseNet = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 120, y: 0 },
        { id: 'v2', x: 120, y: 120 },
        { id: 'v3', x: 0, y: 120 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'nonzero' as const,
    }
    roundedVec.network = baseNet
    const allCorners = editablePointCorners(roundedVec, baseNet, ['v0', 'v1', 'v2', 'v3'])
    expect(allCorners).toHaveLength(4)
    if (allCorners) setEditablePointCorners(roundedVec, allCorners, 12)
    expect(roundedVec.vectorGeometry?.cornerSource?.radii).toEqual([12, 12, 12, 12])

    const bentPatch = vectorEdgeBendPatch(roundedVec, 'e0', 0.5, { x: 60, y: 0 }, { x: 60, y: -20 }, false)
    expect(bentPatch).not.toBeNull()
    expect(bentPatch?.vectorGeometry?.cornerSource?.radii).toEqual([12, 12, 12, 12])
    const bentNode: DesignNode = { ...roundedVec, ...bentPatch }
    const bentNet = bentNode.vectorGeometry?.cornerSource?.network
    expect(bentNet).toBeDefined()
    if (bentNet) {
      expect(editablePointCorner(bentNode, bentNet, 'v2')?.radius).toBe(12)
      expect(editablePointCorner(bentNode, bentNet, 'v3')?.radius).toBe(12)
    }

    // 2. Rectangle with radii [14, 14, 14, 14] and pathOffset: 6 must not leak either into the bent vector patch.
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.radii = [14, 14, 14, 14]
    rect.pathOffset = 6
    const rectPatch = vectorEdgeBendPatch(rect, `${rect.id}:edit:e0`, 0.5, { x: 60, y: 0 }, { x: 60, y: -15 }, false)
    expect(rectPatch).not.toBeNull()
    expect(rectPatch?.kind).toBe('vector')
    expect(rectPatch?.radii).toEqual([0, 0, 0, 0])
    expect(rectPatch?.pathOffset).toBeUndefined()
    expect(rectPatch?.arc).toBeUndefined()
    expect(rectPatch?.cornerRadius).toBeUndefined()
    expect(rectPatch?.network?.edges.some(edge => edge.c1 || edge.c2)).toBe(true)

    const doc = blank('Bent shapes valid')
    doc.schemaVersion = 16
    const cleanBent: DesignNode = { ...bentNode }
    if (cleanBent.network === undefined) delete cleanBent.network
    if (cleanBent.pathOffset === undefined) delete cleanBent.pathOffset
    if (cleanBent.arc === undefined) delete cleanBent.arc
    if (cleanBent.cornerRadius === undefined) delete cleanBent.cornerRadius
    const mergedRect: DesignNode = { ...rect, ...rectPatch }
    if (mergedRect.vectorGeometry === undefined) delete mergedRect.vectorGeometry
    if (mergedRect.pathOffset === undefined) delete mergedRect.pathOffset
    if (mergedRect.arc === undefined) delete mergedRect.arc
    if (mergedRect.cornerRadius === undefined) delete mergedRect.cornerRadius
    doc.nodes = { [cleanBent.id]: cleanBent, [mergedRect.id]: mergedRect }
    doc.pages[0].children = [cleanBent.id, mergedRect.id]
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('restoreBaselinePreview restores cornerSource vectorGeometry even when sampledMovement is false, and corner-preserve failure notice is localized', () => {
    const doc = blank('Restore baseline cornerSource')
    const shape = node('vector', 0, 0, 100, 100)
    shape.fills = [paint('#10b981')]
    const baseNet = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 100, y: 100 },
        { id: 'v3', x: 0, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'nonzero' as const,
    }
    shape.network = baseNet
    const corners = editablePointCorners(shape, baseNet, ['v0', 'v1', 'v2', 'v3'])
    if (corners) setEditablePointCorners(shape, corners, 10)
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]

    const editor = trackEditor(doc)
    const baselineGeometry = editor.state.doc.nodes[shape.id].vectorGeometry
    expect(baselineGeometry).toBeDefined()

    editor.begin('Drag cornerSource vertex')
    const drag = {
      pointerId: 1,
      pointerButton: 0,
      session: editor.sessionGeneration,
      page: doc.pages[0].id,
      kind: 'vertex',
      start: { x: 0, y: 0 },
      screen: { x: 0, y: 0 },
      view: { x: 0, y: 0, zoom: 1 },
      ids: [shape.id],
      matrices: { [shape.id]: [1, 0, 0, 1, 0, 0] },
      sizes: {
        [shape.id]: {
          width: shape.width,
          height: shape.height,
          transform: [...shape.transform],
          sizing: shape.sizing,
          network: undefined,
        },
      },
      box: { x: 0, y: 0, width: 100, height: 100 },
      node: { ...structuredClone(shape), network: structuredClone(baseNet) },
      vertex: 'v0',
      vertices: ['v0'],
      originSelection: [shape.id],
      moved: true,
      sampledMovement: false,
      lastSpace: false,
    } as unknown as Drag
    const mods = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }

    // Drag vertex away so live.vectorGeometry changes.
    previewVectorVertexDrag(editor, drag, { x: 20, y: 15 }, { x: 20, y: 15 }, mods, 'figma')
    expect(editor.state.doc.nodes[shape.id].vectorGeometry).not.toBe(baselineGeometry)

    // Return to exact start with sampledMovement explicitly false; stale preview must restore to baseline.
    drag.sampledMovement = false
    previewVectorVertexDrag(editor, drag, { x: 0, y: 0 }, { x: 0, y: 0 }, mods, 'figma')
    expect(editor.state.doc.nodes[shape.id].vectorGeometry).toEqual(baselineGeometry)

    // Localized corner-preserve failure notice in English and Chinese.
    const previewSpy = vi.spyOn(editor, 'preview').mockImplementationOnce(() => {
      throw new Error('corner rebuild failed')
    })
    interfacePreference.set({ locale: 'en' })
    previewVectorVertexDrag(editor, drag, { x: 10, y: 5 }, { x: 10, y: 5 }, mods, 'figma')
    expect(editor.state.message).toBe('Vector corner radii cannot be preserved at this position')
    expect(editor.state.messagePresentation?.status.key).toBe('vectorCornerCannotPreserve')

    previewSpy.mockImplementationOnce(() => {
      throw new Error('corner rebuild failed')
    })
    interfacePreference.set({ locale: 'zh-CN' })
    previewVectorVertexDrag(editor, drag, { x: 12, y: 6 }, { x: 12, y: 6 }, mods, 'figma')
    expect(editor.state.message).toBe('此位置无法保留矢量圆角')
    previewSpy.mockRestore()
    editor.cancel()
  })
})
