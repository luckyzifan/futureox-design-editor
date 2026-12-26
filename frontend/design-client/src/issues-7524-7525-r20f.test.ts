import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import type React from 'react'
import {
  handleCanvasHandleDoubleClick,
  recordCanvasHandleTap,
  toggleFigmaAnchorSmoothing,
  toggleSketchCornerMaxRadius,
} from './canvas-handle-double-click'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { captureImmutable } from './immutable-document'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { blank, defaultLayout, defaultSizing, node, uid, type DesignDocument, type DesignNode } from './model'
import { createEditorDesignAutomation } from './automation/index'
import { checkDesign, contextEntries, getDesignContext } from './automation/context'
import { regionCandidates } from './automation/region-query'
import { importSketchDocument } from './automation/sketch'
import { AutomationError } from './automation/types'
import { insertInstance } from './components'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeAll(async () => {
  await initializePicking()
})

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
})

function makeVector(name: string, x = 0, y = 0): DesignNode {
  const vec = node('vector', x, y, 80, 80)
  vec.name = name
  vec.network = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 80, y: 0 },
      { id: 'v2', x: 80, y: 80 },
      { id: 'v3', x: 0, y: 80 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'nonzero',
  }
  return vec
}

function makeProtectedFixture() {
  const doc = blank('Protected Pages Fixture')
  doc.schemaVersion = 44
  const mainPageId = doc.pages[0].id
  const libPageId = uid()
  const internalPageId = uid()
  const auxPageId = uid()

  const mainBoard = node('rectangle', 10, 10, 80, 80)
  mainBoard.name = 'SketchBoard'
  const mainVec = makeVector('EditableVector', 120, 10)
  const lockedVec = makeVector('LockedVector', 240, 10)
  lockedVec.locked = true
  const unlockedRect = node('rectangle', 10, 140, 100, 60)
  unlockedRect.name = 'UnlockedRect'
  const unlockedRect2 = node('rectangle', 130, 140, 100, 60)
  unlockedRect2.name = 'UnlockedRect2'
  const lockedRect = node('rectangle', 250, 140, 100, 60)
  lockedRect.name = 'LockedRect'
  lockedRect.locked = true

  // Component master on main page with a vector child so we can instantiate it
  const compMaster = node('frame', 400, 10, 120, 120)
  compMaster.name = 'IconComponent'
  compMaster.component = { variants: {}, properties: {} }
  const masterVec = makeVector('MasterVec', 10, 10)
  compMaster.children = [masterVec.id]

  // Protected external library page nodes
  const libMaster = node('frame', 10, 10, 80, 80)
  libMaster.name = 'LibComponent'
  libMaster.component = { variants: {}, properties: {} }
  const libRect = node('rectangle', 10, 10, 80, 80)
  libRect.name = 'LibrarySecretRect'
  const libVec = makeVector('LibrarySecretVec', 10, 10)

  // Protected Figma internal hidden page nodes
  const internalRect = node('rectangle', 10, 10, 80, 80)
  internalRect.name = 'HiddenInternalSecret'
  const internalVec = makeVector('HiddenInternalVec', 10, 10)

  // Protected Sketch auxiliary page nodes
  const auxRect = node('rectangle', 10, 10, 80, 80)
  auxRect.name = 'AuxSecretRect'
  const auxVec = makeVector('AuxSecretVec', 10, 10)

  doc.pages[0].children = [
    mainBoard.id,
    mainVec.id,
    lockedVec.id,
    unlockedRect.id,
    unlockedRect2.id,
    lockedRect.id,
    compMaster.id,
  ]
  doc.pages.push(
    { id: libPageId, name: 'External Library', background: '#ffffff', children: [libMaster.id, libRect.id, libVec.id] },
    { id: internalPageId, name: 'Internal Only Canvas', background: '#ffffff', children: [internalRect.id, internalVec.id] },
    { id: auxPageId, name: 'Symbols Aux', background: '#ffffff', children: [auxRect.id, auxVec.id] },
  )
  for (const item of [
    mainBoard, mainVec, lockedVec, unlockedRect, unlockedRect2, lockedRect, compMaster, masterVec,
    libMaster, libRect, libVec, internalRect, internalVec, auxRect, auxVec,
  ]) {
    doc.nodes[item.id] = item
  }

  doc.designSystem = {
    ...emptySystem(),
    libraries: {
      'ext-lib': {
        name: 'External Library',
        version: 1,
        digest: 'digest-ext-lib',
        pageId: libPageId,
        componentIds: [libMaster.id],
        nodeMap: { [libMaster.id]: libMaster.id },
      },
    },
    sketchContainers: {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: { kind: 'symbols' } },
    },
  }

  return {
    doc,
    mainPageId,
    libPageId,
    internalPageId,
    auxPageId,
    mainBoard,
    mainVec,
    lockedVec,
    unlockedRect,
    unlockedRect2,
    lockedRect,
    compMaster,
    masterVec,
    libRect,
    libVec,
    internalRect,
    internalVec,
    auxRect,
    auxVec,
  }
}

function makeFakeHost() {
  const target = {} as Node
  const host = { contains: (nodeArg: Node | null) => nodeArg === target } as unknown as HTMLDivElement
  return { host, target }
}

function makeDoubleClickEvent(
  target: Node,
  mods: { altKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } = {},
) {
  let prevented = false
  const e = {
    button: 0,
    shiftKey: false,
    altKey: !!mods.altKey,
    metaKey: !!mods.metaKey,
    ctrlKey: !!mods.ctrlKey,
    target,
    preventDefault: () => { prevented = true },
  } as unknown as React.MouseEvent<HTMLDivElement>
  return { e, wasPrevented: () => prevented }
}

function makeMinimalSketchBase64(): string {
  const pageId = '75250000-0000-0000-0000-000000000001'
  const rectId = '75250000-0000-0000-0000-000000000002'
  const bytes = zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 144, appVersion: '93' })),
    'document.json': strToU8(JSON.stringify({ _class: 'document', pages: [{ _ref: `pages/${pageId}` }] })),
    [`pages/${pageId}.json`]: strToU8(JSON.stringify({
      _class: 'page',
      do_objectID: pageId,
      name: 'Imported Page',
      layers: [{
        _class: 'rectangle',
        do_objectID: rectId,
        name: 'ImportedSketchRect',
        isVisible: true,
        frame: { x: 10, y: 20, width: 100, height: 50 },
        style: {
          _class: 'style',
          fills: [{
            _class: 'fill',
            isEnabled: true,
            fillType: 0,
            color: { _class: 'color', red: 0.2, green: 0.5, blue: 0.9, alpha: 1 },
          }],
        },
      }],
    })),
  }, { level: 0 })
  return Buffer.from(bytes).toString('base64')
}

describe('#7524: canvas-handle-double-click read-only, protected page, instance, and atomic multi-select guards', () => {
  test('toggleFigmaAnchorSmoothing blocks external library, internal, aux pages, instance sublayers, readOnly, and locked vectors while allowing local unlocked vectors', () => {
    const f = makeProtectedFixture()
    const editor = makeEditor(f.doc)
    let instId = ''
    editor.change('Insert component instance', draft => {
      instId = insertInstance(draft, f.compMaster.id, f.mainPageId, { x: 420, y: 160 })
    })
    const instNode = editor.state.doc.nodes[instId]
    expect(instNode?.instance).toBeDefined()
    const instVecId = instNode.children[0]
    const instVec = editor.state.doc.nodes[instVecId]
    expect(instVec?.instanceOrigin).toBeTruthy()

    expect(isProtectedPage(editor.state.doc, f.libPageId)).toBe(true)
    expect(isProtectedPage(editor.state.doc, f.internalPageId)).toBe(true)
    expect(isProtectedPage(editor.state.doc, f.auxPageId)).toBe(true)

    const versionBefore = editor.state.version

    // Protected pages (external library, internal hidden, Sketch auxiliary)
    toggleFigmaAnchorSmoothing(editor, f.libVec.id, 'v2')
    toggleFigmaAnchorSmoothing(editor, f.internalVec.id, 'v2')
    toggleFigmaAnchorSmoothing(editor, f.auxVec.id, 'v2')

    // Component instance sublayer (instanceOrigin) and instance root (instance)
    toggleFigmaAnchorSmoothing(editor, instVecId, 'v2')
    toggleFigmaAnchorSmoothing(editor, instId, 'v0')

    // Negative control: locked local vector
    toggleFigmaAnchorSmoothing(editor, f.lockedVec.id, 'v2')

    // Read-only restriction on otherwise editable local vector
    editor.setMutationRestriction('Read-only session', 'file-readonly')
    toggleFigmaAnchorSmoothing(editor, f.mainVec.id, 'v2')
    editor.setMutationRestriction(undefined, 'file-readonly')

    expect(editor.state.version).toBe(versionBefore)
    for (const id of [f.libVec.id, f.internalVec.id, f.auxVec.id, instVecId, f.lockedVec.id, f.mainVec.id]) {
      const net = editor.state.doc.nodes[id].network!
      expect(net.curveModes?.v2).toBeUndefined()
      expect(net.edges.find(edge => edge.id === 'e1')?.c2).toBeUndefined()
    }

    // Positive control: editable unlocked local vector toggles v2 smoothing cleanly
    toggleFigmaAnchorSmoothing(editor, f.mainVec.id, 'v2')
    const editedNet = editor.state.doc.nodes[f.mainVec.id].network!
    expect(editedNet.curveModes?.v2).toBe('mirrored')
    expect(editedNet.edges.find(edge => edge.id === 'e1')?.c2).toBeDefined()
  })

  test('toggleSketchCornerMaxRadius blocks protected pages, readOnly, and mixed locked/unlocked batches atomically', () => {
    const f = makeProtectedFixture()
    const editor = makeEditor(f.doc)
    interfacePreference.set({ uiMode: 'sketch' })
    const versionBefore = editor.state.version

    // Protected pages
    toggleSketchCornerMaxRadius(editor, [f.libRect.id], 0)
    toggleSketchCornerMaxRadius(editor, [f.internalRect.id], 0)
    toggleSketchCornerMaxRadius(editor, [f.auxRect.id], 0)

    // Mixed locked + unlocked batch fails closed atomically
    toggleSketchCornerMaxRadius(editor, [f.unlockedRect.id, f.lockedRect.id], 0)

    // Read-only editor blocks unlocked local rectangle
    editor.setMutationRestriction('Read-only', 'file-readonly')
    toggleSketchCornerMaxRadius(editor, [f.unlockedRect.id], 0)
    editor.setMutationRestriction(undefined, 'file-readonly')

    expect(editor.state.version).toBe(versionBefore)
    for (const id of [f.libRect.id, f.internalRect.id, f.auxRect.id, f.unlockedRect.id, f.lockedRect.id]) {
      expect(editor.state.doc.nodes[id].radii).toEqual([0, 0, 0, 0])
    }

    // Positive control: unlocked local rectangle mutates corner 0 to max radius
    toggleSketchCornerMaxRadius(editor, [f.unlockedRect.id], 0)
    expect(editor.state.doc.nodes[f.unlockedRect.id].radii[0]).toBeGreaterThan(0)
    expect(editor.state.doc.nodes[f.unlockedRect.id].radii.slice(1)).toEqual([0, 0, 0])
  })

  test('handleCanvasHandleDoubleClick fails closed atomically on mixed [unlockedRect, lockedRect] multi-select, protected pages, instance vertices, and readOnly', () => {
    const f = makeProtectedFixture()
    const editor = makeEditor(f.doc)
    const { host, target } = makeFakeHost()
    const editSketchAnchors = vi.fn()

    // 1. Sketch rectangleCorner multi-select with [unlockedRect, lockedRect] must fail closed atomically
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([f.unlockedRect.id, f.lockedRect.id])
    const cornerDragBase = {
      kind: 'parameter' as const,
      parameter: 'rectangleCorner' as const,
      handle: 0,
      sampledMovement: false,
      ids: [f.unlockedRect.id, f.lockedRect.id],
      originSelection: [f.unlockedRect.id, f.lockedRect.id],
      node: editor.state.doc.nodes[f.unlockedRect.id],
      screen: { x: 20, y: 150 },
      session: editor.sessionGeneration,
      page: editor.state.page,
    }
    const cornerDrag = cornerDragBase as never
    const pointer = { button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false }
    const firstTap = recordCanvasHandleTap(null, cornerDrag, editor, 'sketch', { x: 20, y: 150 }, pointer)
    const pairedCornerTap = recordCanvasHandleTap(firstTap, cornerDrag, editor, 'sketch', { x: 20, y: 150 }, pointer)
    const { e: mixedEvent } = makeDoubleClickEvent(target)
    const mixedVersion = editor.state.version
    const mixedHandled = handleCanvasHandleDoubleClick({
      tap: pairedCornerTap,
      e: mixedEvent,
      point: { x: 20, y: 150 },
      host,
      editor,
      uiMode: 'sketch',
      dragActive: false,
      pencilActive: false,
      originVisible: false,
      setOrigin: () => {},
      editSketchAnchors,
    })
    expect(mixedHandled).toBe(false)
    expect(editor.state.version).toBe(mixedVersion)
    expect(editor.state.doc.nodes[f.unlockedRect.id].radii).toEqual([0, 0, 0, 0])
    expect(editor.state.doc.nodes[f.lockedRect.id].radii).toEqual([0, 0, 0, 0])

    // 2. Positive control: multi-select [unlockedRect, unlockedRect2] mutates both atomically
    editor.select([f.unlockedRect.id, f.unlockedRect2.id])
    const unlockedDrag = {
      ...cornerDragBase,
      ids: [f.unlockedRect.id, f.unlockedRect2.id],
      originSelection: [f.unlockedRect.id, f.unlockedRect2.id],
    } as never
    const u1 = recordCanvasHandleTap(null, unlockedDrag, editor, 'sketch', { x: 20, y: 150 }, pointer)
    const u2 = recordCanvasHandleTap(u1, unlockedDrag, editor, 'sketch', { x: 20, y: 150 }, pointer)
    const { e: unlockedEvent } = makeDoubleClickEvent(target)
    const unlockedHandled = handleCanvasHandleDoubleClick({
      tap: u2,
      e: unlockedEvent,
      point: { x: 20, y: 150 },
      host,
      editor,
      uiMode: 'sketch',
      dragActive: false,
      pencilActive: false,
      originVisible: false,
      setOrigin: () => {},
      editSketchAnchors,
    })
    expect(unlockedHandled).toBe(true)
    expect(editor.state.doc.nodes[f.unlockedRect.id].radii[0]).toBeGreaterThan(0)
    expect(editor.state.doc.nodes[f.unlockedRect2.id].radii[0]).toBeGreaterThan(0)

    // 3. Vertex double-click on instance vector sublayer blocked in both Figma and Sketch modes
    let instId = ''
    editor.change('Insert component instance', draft => {
      instId = insertInstance(draft, f.compMaster.id, f.mainPageId, { x: 420, y: 160 })
    })
    const instVecId = editor.state.doc.nodes[instId].children[0]
    editor.select([instVecId])
    editor.set({ tool: 'vector' })
    const vertexDrag = {
      kind: 'vertex',
      vertex: 'v2',
      sampledMovement: false,
      ids: [instVecId],
      originSelection: [instVecId],
      node: editor.state.doc.nodes[instVecId],
      screen: { x: 50, y: 50 },
      session: editor.sessionGeneration,
      page: editor.state.page,
    } as never
    for (const mode of ['figma', 'sketch'] as const) {
      const vt1 = recordCanvasHandleTap(null, vertexDrag, editor, mode, { x: 50, y: 50 }, pointer)
      const vt2 = recordCanvasHandleTap(vt1, vertexDrag, editor, mode, { x: 50, y: 50 }, pointer)
      const { e: ve } = makeDoubleClickEvent(target)
      const handled = handleCanvasHandleDoubleClick({
        tap: vt2,
        e: ve,
        point: { x: 50, y: 50 },
        host,
        editor,
        uiMode: mode,
        dragActive: false,
        pencilActive: false,
        originVisible: false,
        setOrigin: () => {},
        editSketchAnchors,
      })
      expect(handled).toBe(false)
    }
    expect(editSketchAnchors).not.toHaveBeenCalled()
    expect(editor.state.doc.nodes[instVecId].network?.curveModes?.v2).toBeUndefined()

    // 4. Negative control: Alt+double-click resize handle on locked auto-layout child returns false
    const autoParent = node('frame', 0, 300, 300, 120)
    autoParent.layout = { ...defaultLayout(), mode: 'horizontal' }
    const lockedChild = node('rectangle', 0, 0, 80, 40)
    lockedChild.locked = true
    lockedChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const unlockedChild = node('rectangle', 0, 0, 80, 40)
    unlockedChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    autoParent.children = [lockedChild.id, unlockedChild.id]
    editor.change('Add auto layout', draft => {
      draft.nodes[autoParent.id] = autoParent
      draft.nodes[lockedChild.id] = lockedChild
      draft.nodes[unlockedChild.id] = unlockedChild
      draft.pages[0].children.push(autoParent.id)
    })
    editor.set({ tool: 'select' })
    editor.select([lockedChild.id])
    const altPointer = { button: 0, shiftKey: false, altKey: true, metaKey: false, ctrlKey: false }
    const lockedResizeDragBase = {
      kind: 'resize' as const,
      handle: 5,
      sampledMovement: false,
      ids: [lockedChild.id],
      originSelection: [lockedChild.id],
      screen: { x: 80, y: 320 },
      session: editor.sessionGeneration,
      page: editor.state.page,
    }
    const lockedResizeDrag = lockedResizeDragBase as never
    const rt1 = recordCanvasHandleTap(null, lockedResizeDrag, editor, 'figma', { x: 80, y: 320 }, altPointer)
    const rt2 = recordCanvasHandleTap(rt1, lockedResizeDrag, editor, 'figma', { x: 80, y: 320 }, altPointer)
    const { e: altLockedEvent } = makeDoubleClickEvent(target, { altKey: true })
    expect(handleCanvasHandleDoubleClick({
      tap: rt2,
      e: altLockedEvent,
      point: { x: 80, y: 320 },
      host,
      editor,
      uiMode: 'figma',
      dragActive: false,
      pencilActive: false,
      originVisible: false,
      setOrigin: () => {},
      editSketchAnchors,
    })).toBe(false)
    expect(editor.state.doc.nodes[lockedChild.id].sizing?.width).toBe('fixed')

    // 5. Positive control: Alt+double-click resize handle on unlocked auto-layout child fills axis,
    //    and fails closed when editor.readOnly is true.
    editor.select([unlockedChild.id])
    const unlockedResizeDrag = {
      ...lockedResizeDragBase,
      ids: [unlockedChild.id],
      originSelection: [unlockedChild.id],
    } as never
    editor.setMutationRestriction('Read-only', 'file-readonly')
    const ro1 = recordCanvasHandleTap(null, unlockedResizeDrag, editor, 'figma', { x: 80, y: 320 }, altPointer)
    const ro2 = recordCanvasHandleTap(ro1, unlockedResizeDrag, editor, 'figma', { x: 80, y: 320 }, altPointer)
    const { e: roEvent } = makeDoubleClickEvent(target, { altKey: true })
    expect(handleCanvasHandleDoubleClick({
      tap: ro2,
      e: roEvent,
      point: { x: 80, y: 320 },
      host,
      editor,
      uiMode: 'figma',
      dragActive: false,
      pencilActive: false,
      originVisible: false,
      setOrigin: () => {},
      editSketchAnchors,
    })).toBe(false)
    expect(editor.state.doc.nodes[unlockedChild.id].sizing?.width).toBe('fixed')
    editor.setMutationRestriction(undefined, 'file-readonly')

    const ok1 = recordCanvasHandleTap(null, unlockedResizeDrag, editor, 'figma', { x: 80, y: 320 }, altPointer)
    const ok2 = recordCanvasHandleTap(ok1, unlockedResizeDrag, editor, 'figma', { x: 80, y: 320 }, altPointer)
    const { e: okEvent } = makeDoubleClickEvent(target, { altKey: true })
    expect(handleCanvasHandleDoubleClick({
      tap: ok2,
      e: okEvent,
      point: { x: 80, y: 320 },
      host,
      editor,
      uiMode: 'figma',
      dragActive: false,
      pencilActive: false,
      originVisible: false,
      setOrigin: () => {},
      editSketchAnchors,
    })).toBe(true)
    expect(editor.state.doc.nodes[unlockedChild.id].sizing?.width).toBe('fill')
  })
})

describe('#7525: automation context, region query, and Sketch import protected-page isolation', () => {
  test('contextEntries, getDesignContext, and checkDesign reject external library, internal hidden, and Sketch auxiliary pages', () => {
    const f = makeProtectedFixture()
    for (const protectedId of [f.libPageId, f.internalPageId, f.auxPageId]) {
      expect(() => contextEntries(f.doc, { pageId: protectedId })).toThrow(AutomationError)
      try {
        getDesignContext(f.doc, { pageId: protectedId })
        expect.unreachable('getDesignContext must reject protected page')
      } catch (err) {
        expect(err).toBeInstanceOf(AutomationError)
        expect((err as AutomationError).code).toBe('protected_page')
      }
      try {
        checkDesign(f.doc, { pageId: protectedId })
        expect.unreachable('checkDesign must reject protected page')
      } catch (err) {
        expect(err).toBeInstanceOf(AutomationError)
        expect((err as AutomationError).code).toBe('protected_page')
      }
    }

    // Via full Editor automation dispatcher
    const editor = makeEditor(f.doc)
    const api = createEditorDesignAutomation(editor)
    try {
      for (const method of ['context.get', 'design.check']) {
        for (const protectedId of [f.libPageId, f.internalPageId, f.auxPageId]) {
          const res = api.execute({ method, params: { pageId: protectedId } })
          expect(res.ok).toBe(false)
          if (!res.ok) expect(res.error.code).toBe('protected_page')
        }
        const okRes = api.execute({ method, params: { pageId: f.mainPageId } })
        expect(okRes.ok).toBe(true)
      }
    } finally {
      api.dispose()
    }

    // When pageId is omitted and pages[0] is protected, default picks the first editable page
    const reordered = structuredClone(f.doc)
    reordered.pages = [reordered.pages[1], reordered.pages[0], reordered.pages[2], reordered.pages[3]]
    const ctx = getDesignContext(reordered)
    expect(ctx.page.id).toBe(f.mainPageId)
    expect(ctx.nodes.map(item => item.name)).toContain('SketchBoard')
    expect(ctx.nodes.map(item => item.name)).not.toContain('LibrarySecretRect')

    // When ALL pages are protected, omitted pageId fails closed with protected_page
    const allProtected = structuredClone(f.doc)
    allProtected.pages = allProtected.pages.filter(p => p.id !== f.mainPageId)
    expect(() => getDesignContext(allProtected)).toThrow(/protected/i)
  })

  test('regionCandidates excludes protected-page nodes on both mutable drafts and immutable snapshots, with or without ancestor', () => {
    const f = makeProtectedFixture()
    const box = [{ x: 0, y: 0, width: 100, height: 100 }]

    // 1. Mutable draft without ancestor
    const mutableHits = regionCandidates(f.doc, box).nodes.map(n => n.name)
    expect(mutableHits).toEqual(['SketchBoard'])

    // 2. Immutable snapshot without ancestor
    const immutableDoc = captureImmutable(f.doc)!
    const immutableHits = regionCandidates(immutableDoc, box).nodes.map(n => n.name)
    expect(immutableHits).toEqual(['SketchBoard'])

    // 3. Explicit protected page or protected node ancestor returns empty
    expect(regionCandidates(immutableDoc, box, f.libPageId).nodes).toEqual([])
    expect(regionCandidates(immutableDoc, box, f.internalPageId).nodes).toEqual([])
    expect(regionCandidates(immutableDoc, box, f.auxPageId).nodes).toEqual([])
    expect(regionCandidates(immutableDoc, box, f.libRect.id).nodes).toEqual([])

    // 4. Real Editor automation node.find({ regions, allPages: true }) excludes protected pages
    const editor = makeEditor(f.doc)
    const api = createEditorDesignAutomation(editor)
    try {
      const found = api.execute({
        method: 'node.find',
        params: { regions: box, allPages: true },
      })
      expect(found.ok).toBe(true)
      if (found.ok) {
        const names = (found.result as { nodes: { name: string }[] }).nodes.map(n => n.name)
        expect(names).toEqual(['SketchBoard'])
      }
    } finally {
      api.dispose()
    }
  })

  test('importSketchDocument fails closed with protected_page on external library, internal hidden, and Sketch auxiliary pages without mutating document', () => {
    const f = makeProtectedFixture()
    const base64 = makeMinimalSketchBase64()
    const before = structuredClone(f.doc)

    // Explicit protected pageId
    for (const protectedId of [f.libPageId, f.internalPageId, f.auxPageId]) {
      const ctx = { pageId: f.mainPageId, selection: [], createdIds: [] as string[] }
      try {
        importSketchDocument(f.doc, { base64, pageId: protectedId }, ctx)
        expect.unreachable(`importSketchDocument must reject protected page ${protectedId}`)
      } catch (err) {
        expect(err).toBeInstanceOf(AutomationError)
        expect((err as AutomationError).code).toBe('protected_page')
      }
      expect(ctx.createdIds).toEqual([])
      expect(f.doc).toEqual(before)
    }

    // Omitted params.pageId when context.pageId is protected
    const protectedCtx = { pageId: f.libPageId, selection: [], createdIds: [] as string[] }
    expect(() => importSketchDocument(f.doc, { base64 }, protectedCtx)).toThrow(AutomationError)
    expect(f.doc).toEqual(before)

    // Via real Editor automation sketch.import
    const editor = makeEditor(f.doc)
    const api = createEditorDesignAutomation(editor)
    try {
      const versionBefore = editor.state.version
      const res = api.execute({
        method: 'sketch.import',
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: versionBefore,
        params: { base64, pageId: f.libPageId },
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('protected_page')
      expect(editor.state.version).toBe(versionBefore)
      expect(editor.state.doc.pages.find(p => p.id === f.libPageId)?.children).toEqual(
        before.pages.find(p => p.id === f.libPageId)?.children,
      )

      // Positive control: importing into normal editable page succeeds
      const okRes = api.execute({
        method: 'sketch.import',
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
        params: { base64, pageId: f.mainPageId },
      })
      expect(okRes.ok).toBe(true)
      expect(editor.state.doc.pages.find(p => p.id === f.mainPageId)!.children.length).toBe(
        before.pages.find(p => p.id === f.mainPageId)!.children.length + 1,
      )
      expect(editor.state.doc.pages.find(p => p.id === f.libPageId)?.children).toEqual(
        before.pages.find(p => p.id === f.libPageId)?.children,
      )
    } finally {
      api.dispose()
    }
  })
})
