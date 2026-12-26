import { afterEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { createEditorDesignAutomation } from './automation'
import { exportBinaryDocument, exportNativeDocument } from './automation/export'
import { applyBatchRename, pageRenameLayerIds, planBatchRename } from './batch-rename'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'
import {
  applySelectionScaleBake,
  prepareSelectionScaleBake,
  scaleSelectionTransforms,
  scaleSubtreePatches,
  SelectionScaleError,
} from './selection-scale'
import { applyShapeBuilder, previewShapeBuilder } from './shape-builder'
import { colorPlan, documentColorChoices, replaceDocumentColors } from './sketch-find-color'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { isInstanceSublayer } from './variant-names'
import { OperationBackend } from '../../design-mcp/src/operation-backend.mjs'
import { SketchCompatibilityBackend } from '../../design-mcp/src/sketch-compat.mjs'

const cleanups: Array<() => void> = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  cleanups.push(() => editor.dispose())
  return editor
}

afterEach(() => {
  while (cleanups.length) {
    cleanups.pop()?.()
  }
  interfacePreference.reset()
})

function addProtectedPages(doc: DesignDocument) {
  const libMaster = node('frame', 0, 0, 100, 50)
  libMaster.name = 'LibButton'
  libMaster.component = { variants: {}, properties: {} }
  const libShapeA = node('rectangle', 0, 0, 40, 40)
  libShapeA.name = 'LibRectA'
  libShapeA.fills = [paint('#ff0000')]
  const libShapeB = node('rectangle', 20, 0, 40, 40)
  libShapeB.name = 'LibRectB'
  libShapeB.fills = [paint('#00ff00')]
  const libPage = {
    id: uid(),
    name: 'External Library',
    background: '#ffffff',
    children: [libMaster.id, libShapeA.id, libShapeB.id],
  }

  const hiddenRectA = node('rectangle', 0, 0, 40, 40)
  hiddenRectA.name = 'HiddenRectA'
  hiddenRectA.fills = [paint('#ff0000')]
  const hiddenRectB = node('rectangle', 20, 0, 40, 40)
  hiddenRectB.name = 'HiddenRectB'
  hiddenRectB.fills = [paint('#0000ff')]
  const hiddenPage = {
    id: uid(),
    name: 'Internal Only Canvas',
    background: '#ffffff',
    children: [hiddenRectA.id, hiddenRectB.id],
  }

  const auxRectA = node('rectangle', 0, 0, 40, 40)
  auxRectA.name = 'AuxRectA'
  auxRectA.fills = [paint('#ff0000')]
  const auxRectB = node('rectangle', 20, 0, 40, 40)
  auxRectB.name = 'AuxRectB'
  auxRectB.fills = [paint('#00ff00')]
  const auxPage = {
    id: uid(),
    name: 'Symbols Aux',
    background: '#ffffff',
    children: [auxRectA.id, auxRectB.id],
  }

  doc.pages.push(libPage, hiddenPage, auxPage)
  for (const n of [libMaster, libShapeA, libShapeB, hiddenRectA, hiddenRectB, auxRectA, auxRectB]) {
    doc.nodes[n.id] = n
  }
  const sys = (doc.designSystem ??= emptySystem())
  sys.libraries.ext_lib = {
    name: 'External UI Kit',
    version: 1,
    digest: 'digest-ext',
    componentIds: [libMaster.id],
    nodeMap: { remote_master: libMaster.id },
    pageId: libPage.id,
  }
  sys.sketchContainers = {
    ...(sys.sketchContainers ?? {}),
    figDocument: { source: 'figma', internalPages: [hiddenPage.id] },
    sketchAuxiliaryPages: { [auxPage.id]: auxPage.name },
  }
  doc.schemaVersion = Math.max(doc.schemaVersion, 4) as DesignDocument['schemaVersion']
  return { libPage, libMaster, libShapeA, libShapeB, hiddenPage, hiddenRectA, hiddenRectB, auxPage, auxRectA, auxRectB }
}

function makeSlotFixture() {
  const doc = blank('Slot Fixture')
  doc.schemaVersion = 38
  const comp = node('frame', 0, 0, 240, 180)
  comp.name = 'CardComponent'
  comp.component = { variants: {}, properties: {} }
  const inheritedLabel = node('text', 10, 10, 100, 24)
  inheritedLabel.name = 'InheritedTitle'
  inheritedLabel.text = 'Title'
  inheritedLabel.fills = [paint('#334155')]
  const slotContainer = node('frame', 10, 40, 220, 120)
  slotContainer.name = 'BodySlot'
  slotContainer.fills = [paint('#f8fafc')]
  comp.children = [inheritedLabel.id, slotContainer.id]

  doc.nodes[comp.id] = comp
  doc.nodes[inheritedLabel.id] = inheritedLabel
  doc.nodes[slotContainer.id] = slotContainer
  doc.pages[0].children = [comp.id]
  stampKeys(doc, comp.id)
  const slotId = declareSlot(doc, slotContainer.id, 'Body', 'body')
  const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 320, y: 20 })

  const editor = makeEditor(doc)
  const slotRectA = node('rectangle', 10, 10, 40, 30)
  slotRectA.name = 'AuthoredSlotRectA'
  slotRectA.fills = [paint('#e11d48')]
  slotRectA.strokes = [{ ...stroke('#111827'), width: 2 }]
  const slotRectB = node('rectangle', 30, 10, 40, 30)
  slotRectB.name = 'AuthoredSlotRectB'
  slotRectB.fills = [paint('#0284c7')]
  const slotFrame = node('frame', 80, 10, 80, 60)
  slotFrame.name = 'AuthoredSlotFrame'
  slotFrame.fills = [paint('#f1f5f9')]
  const deepRect = node('rectangle', 8, 8, 24, 16)
  deepRect.name = 'AuthoredDeepRect'
  deepRect.fills = [paint('#9333ea')]
  slotFrame.children = [deepRect.id]

  const commit = editor.change('assign slot contents', draft => {
    for (const n of [slotRectA, slotRectB, slotFrame, deepRect]) draft.nodes[n.id] = n
    draft.pages[0].children.push(slotRectA.id, slotRectB.id, slotFrame.id)
    assignSlot(draft, instId, slotId, [slotRectA.id, slotRectB.id, slotFrame.id])
  })
  expect(commit.status).toBe('committed')

  const committedDoc = editor.state.doc
  const instNode = committedDoc.nodes[instId]
  const slotHost = Object.values(committedDoc.nodes).find(
    n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === (slotContainer.componentKey || slotContainer.id),
  )
  const derivedLabel = Object.values(committedDoc.nodes).find(
    n => n.instanceOrigin?.owner === instId && n.kind === 'text',
  )
  expect(instNode).toBeDefined()
  expect(slotHost).toBeDefined()
  expect(derivedLabel).toBeDefined()

  return {
    editor,
    compId: comp.id,
    slotId,
    instId,
    slotHostId: slotHost ? slotHost.id : '',
    derivedLabelId: derivedLabel ? derivedLabel.id : '',
    slotRectAId: slotRectA.id,
    slotRectBId: slotRectB.id,
    slotFrameId: slotFrame.id,
    deepRectId: deepRect.id,
  }
}

describe('#7404 document.import blocks non-editable protected pages', () => {
  test('rejects native-json and fd imports into external library, Figma internal hidden, and Sketch auxiliary pages', () => {
    const targetDoc = blank('Import Target')
    const { libPage, hiddenPage, auxPage } = addProtectedPages(targetDoc)
    const editor = makeEditor(targetDoc)
    const api = createEditorDesignAutomation(editor)
    cleanups.push(() => api.dispose())

    const sourceDoc = blank('Import Source')
    const box = node('rectangle', 0, 0, 50, 50)
    box.name = 'ImportedBox'
    sourceDoc.nodes[box.id] = box
    sourceDoc.pages[0].children = [box.id]
    const nativeJson = exportNativeDocument(sourceDoc)
    const binaryFd = exportBinaryDocument(sourceDoc)

    const beforeNodes = Object.keys(editor.state.doc.nodes).length
    const beforeVersion = editor.state.version

    for (const protectedPage of [libPage, hiddenPage, auxPage]) {
      const jsonRes = api.execute({
        method: 'document.import',
        params: { format: 'native-json', content: nativeJson.content, pageId: protectedPage.id },
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      })
      expect(jsonRes.ok).toBe(false)
      if (!jsonRes.ok) expect(jsonRes.error.code).toBe('read_only_page')

      const fdRes = api.execute({
        method: 'document.import',
        params: { format: 'fd', base64: binaryFd.base64, pageId: protectedPage.id },
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      })
      expect(fdRes.ok).toBe(false)
      if (!fdRes.ok) expect(fdRes.error.code).toBe('read_only_page')
    }

    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(beforeNodes)
    expect(editor.state.version).toBe(beforeVersion)

    // Normal editable user page still succeeds for both formats and validates cleanly.
    const okRes = api.execute({
      method: 'document.import',
      params: { format: 'native-json', content: nativeJson.content, pageId: editor.state.doc.pages[0].id },
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })
    expect(okRes.ok).toBe(true)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('#7403 selection-scale allows authored slotContents and blocks protected pages', () => {
  test('scales user-authored slotContents layers (direct and nested) while still blocking inherited instance sublayers', () => {
    const fx = makeSlotFixture()
    const beforeDoc = fx.editor.state.doc
    const pageId = beforeDoc.pages[0].id

    // Direct slot root 2x baked scale succeeds and commits through Rust validateDocument.
    const plan = prepareSelectionScaleBake(beforeDoc, pageId, [fx.slotRectAId], 2, 0)
    expect(plan.patches[fx.slotRectAId]).toBeDefined()
    const res = fx.editor.change('scale slot rect', draft => {
      applySelectionScaleBake(draft, plan)
    })
    expect(res.status).toBe('committed')
    const afterRect = fx.editor.state.doc.nodes[fx.slotRectAId]
    expect(afterRect.width).toBeCloseTo(80, 4)
    expect(afterRect.height).toBeCloseTo(60, 4)
    expect(afterRect.strokes[0].width).toBeCloseTo(4, 4)
    expect(() => validateDocument(fx.editor.state.doc)).not.toThrow()

    // Nested child inside a user-authored frame inside slotContents also scales cleanly.
    const deepPatches = scaleSubtreePatches(fx.editor.state.doc, [fx.deepRectId], 1.5, { x: 0, y: 0 })
    expect(deepPatches[fx.deepRectId]?.width).toBeCloseTo(36, 4)
    expect(deepPatches[fx.deepRectId]?.height).toBeCloseTo(24, 4)

    // Undo restores exact prior state.
    fx.editor.undo()
    expect(fx.editor.state.doc.nodes[fx.slotRectAId].width).toBeCloseTo(40, 4)

    // Inherited instance sublayers (derived text and slot host itself) remain blocked.
    for (const inheritedId of [fx.derivedLabelId, fx.slotHostId]) {
      expect(() => scaleSubtreePatches(fx.editor.state.doc, [inheritedId], 2, { x: 0, y: 0 })).toThrow(
        /Layers nested inside component instances cannot be scaled/,
      )
      expect(() => prepareSelectionScaleBake(fx.editor.state.doc, pageId, [inheritedId], 2, 4)).toThrow(
        SelectionScaleError,
      )
    }

    // Locking the owning instance still blocks scaling authored slot content.
    const lockedCommit = fx.editor.change('lock instance', draft => {
      draft.nodes[fx.instId].locked = true
    })
    expect(lockedCommit.status).toBe('committed')
    expect(() => prepareSelectionScaleBake(fx.editor.state.doc, pageId, [fx.slotRectAId], 2, 4)).toThrow(
      /locked/i,
    )
  })

  test('blocks scaling layers on external read-only library, internal hidden, and Sketch auxiliary pages', () => {
    const doc = blank('Scale Protected Pages')
    const { libPage, libMaster, hiddenPage, hiddenRectA, auxPage, auxRectA } = addProtectedPages(doc)
    const editor = makeEditor(doc)
    const current = editor.state.doc

    for (const [page, target] of [
      [libPage, libMaster],
      [hiddenPage, hiddenRectA],
      [auxPage, auxRectA],
    ] as const) {
      expect(() => scaleSubtreePatches(current, [target.id], 2, { x: 0, y: 0 })).toThrow(/Read-only library/)
      expect(() => scaleSelectionTransforms(current, [target.id], 2, { x: 0, y: 0 })).toThrow(/Read-only library/)
      try {
        prepareSelectionScaleBake(current, page.id, [target.id], 2, 4)
        expect.unreachable('prepareSelectionScaleBake must reject protected pages')
      } catch (error) {
        expect(error).toBeInstanceOf(SelectionScaleError)
        expect((error as SelectionScaleError).code).toBe('read_only_page')
      }
    }
    expect(editor.state.doc.nodes[libMaster.id].width).toBe(100)
    expect(editor.state.doc.nodes[libMaster.id].height).toBe(50)
  })
})

describe('#7402 shape-builder guards protected pages, allows slotContents, and migrates/prunes references & metadata', () => {
  test('blocks preview and apply on external library, internal hidden, and Sketch auxiliary pages', () => {
    const doc = blank('Shape Builder Protected')
    const { libShapeA, libShapeB, hiddenRectA, hiddenRectB, auxRectA, auxRectB } = addProtectedPages(doc)
    const editor = makeEditor(doc)
    const api = createEditorDesignAutomation(editor)
    cleanups.push(() => api.dispose())

    for (const pair of [
      [libShapeA.id, libShapeB.id],
      [hiddenRectA.id, hiddenRectB.id],
      [auxRectA.id, auxRectB.id],
    ]) {
      expect(() => previewShapeBuilder(editor.state.doc, pair)).toThrow(/只读外部库页/)
      const previewRes = api.execute({
        method: 'vector.shapeBuilder.preview',
        params: { ids: pair },
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
      })
      expect(previewRes.ok).toBe(false)
      if (!previewRes.ok) expect(previewRes.error.code).toBe('read_only_page')
    }
    expect(editor.state.doc.nodes[libShapeA.id]).toBeDefined()
    expect(editor.state.doc.nodes[libShapeB.id]).toBeDefined()
  })

  test('builds user-authored shapes inside component slotContents and updates instance.slotContents', () => {
    const fx = makeSlotFixture()
    const preview = previewShapeBuilder(fx.editor.state.doc, [fx.slotRectAId, fx.slotRectBId])
    expect(preview.regions.length).toBeGreaterThanOrEqual(2)
    const allRegionIds = preview.regions.map(region => region.id)

    let createdIds: string[] = []
    const commit = fx.editor.change('merge slot shapes', draft => {
      createdIds = applyShapeBuilder(draft, preview, allRegionIds, 'merge')
    })
    expect(commit.status).toBe('committed')
    expect(createdIds).toHaveLength(1)
    const mergedId = createdIds[0]
    expect(fx.editor.state.doc.nodes[mergedId]?.kind).toBe('vector')
    expect(fx.editor.state.doc.nodes[fx.slotRectAId]).toBeUndefined()
    expect(fx.editor.state.doc.nodes[fx.slotRectBId]).toBeUndefined()
    expect(fx.editor.state.doc.nodes[fx.instId].instance?.slotContents?.[fx.slotId]).toEqual([
      mergedId,
      fx.slotFrameId,
    ])
    expect(() => validateDocument(fx.editor.state.doc)).not.toThrow()

    // Undo restores both original slot shapes and slotContents ordering.
    fx.editor.undo()
    expect(fx.editor.state.doc.nodes[fx.instId].instance?.slotContents?.[fx.slotId]).toEqual([
      fx.slotRectAId,
      fx.slotRectBId,
      fx.slotFrameId,
    ])

    // Inherited instance sublayers remain blocked.
    expect(() => previewShapeBuilder(fx.editor.state.doc, [fx.slotHostId])).toThrow()
  })

  test('migrates animations, prototypes, reviews, connectors, and Sketch node metadata on merge and prunes cleanly on erase-all', () => {
    const doc = blank('Shape Builder Refs')
    doc.schemaVersion = 38
    const rectA = node('rectangle', 0, 0, 60, 60)
    rectA.name = 'ShapeA'
    rectA.fills = [paint('#ef4444')]
    const rectB = node('rectangle', 30, 0, 60, 60)
    rectB.name = 'ShapeB'
    rectB.fills = [paint('#3b82f6')]
    const targetFrame = node('frame', 200, 0, 100, 100)
    targetFrame.name = 'TargetScreen'
    const triggerBtn = node('rectangle', 200, 120, 40, 20)
    triggerBtn.name = 'ToggleBtn'
    const connectorNode = node('vector', 0, 0, 10, 10)
    connectorNode.name = 'Link'
    connectorNode.connector = {
      from: { nodeId: rectA.id, anchor: { x: 1, y: 0.5 }, point: { x: 60, y: 30 } },
      to: { nodeId: targetFrame.id, anchor: { x: 0, y: 0.5 }, point: { x: 200, y: 50 } },
      style: 'straight',
    }
    for (const n of [rectA, rectB, targetFrame, triggerBtn, connectorNode]) doc.nodes[n.id] = n
    doc.pages[0].children = [rectA.id, rectB.id, targetFrame.id, triggerBtn.id, connectorNode.id]

    doc.animations = [createClip(doc, doc.pages[0].id, [rectA.id])]
    doc.prototype = {
      interactions: {
        [rectA.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetFrame.id, transitionStyle: 'none' }] }],
        [triggerBtn.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: rectA.id, value: false }] }],
      },
    }
    doc.reviews = [
      {
        id: 'rev-comment',
        pageId: doc.pages[0].id,
        nodeId: rectA.id,
        kind: 'comment',
        resolved: false,
        position: { x: 15, y: 20 },
        messages: [{ id: 'm1', author: 'QA', text: 'Check shape', createdAt: 1 }],
      },
      {
        id: 'rev-annot',
        pageId: doc.pages[0].id,
        nodeId: rectA.id,
        kind: 'annotation',
        resolved: false,
        position: { x: 10, y: 10 },
        messages: [{ id: 'm2', author: 'QA', text: 'Spec', createdAt: 2 }],
      },
    ]
    setLayerExportOptions(doc, rectA, 0, { colorProfile: 'DISPLAY_P3', svgIncludeId: true })
    setSketchNodeBinding(doc, rectA, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))

    // 1. Direct draft merge: zero dangling IDs and all associations migrated to the merged vector node.
    const rawDraft = structuredClone(doc)
    const rawPreview = previewShapeBuilder(rawDraft, [rectA.id, rectB.id])
    const rawCreated = applyShapeBuilder(
      rawDraft,
      rawPreview,
      rawPreview.regions.map(r => r.id),
      'merge',
    )
    expect(rawCreated).toHaveLength(1)
    const rawMergedId = rawCreated[0]
    expect(rawDraft.animations?.[0]?.tracks.map(t => t.nodeId)).toEqual([rawMergedId])
    expect(rawDraft.animations?.[0]?.tracks[0]?.keyframes.every(kf => kf.value.kind === 'vector')).toBe(true)
    expect(Object.keys(rawDraft.prototype?.interactions ?? {}).sort()).toEqual([rawMergedId, triggerBtn.id].sort())
    expect(rawDraft.prototype?.interactions[triggerBtn.id]?.[0]?.actions[0]?.target).toBe(rawMergedId)
    expect(rawDraft.reviews?.map(r => r.nodeId)).toEqual([rawMergedId, rawMergedId])
    expect(rawDraft.nodes[connectorNode.id].connector?.from.nodeId).toBe(rawMergedId)
    expect(readLayerExportOptions(rawDraft, rawDraft.nodes[rawMergedId], 0)).toMatchObject({
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
    })
    expect(JSON.parse(readSketchNodeBinding(rawDraft, rawDraft.nodes[rawMergedId], 'sketchLayerFlags') ?? '{}')).toEqual({
      allowsOverrides: false,
    })
    const rawMetaTable = rawDraft.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined
    expect(rawMetaTable && Object.hasOwn(rawMetaTable, rectA.id)).toBe(false)
    expect(() => validateDocument(rawDraft)).not.toThrow()

    // 2. Editor / automation apply: survives Editor normalization and Rust validation intact.
    const editor = makeEditor(structuredClone(doc))
    const api = createEditorDesignAutomation(editor)
    cleanups.push(() => api.dispose())
    const previewRes = api.execute({
      method: 'vector.shapeBuilder.preview',
      params: { ids: [rectA.id, rectB.id] },
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) throw new Error('preview failed')
    const previewData = previewRes.result as { regions: Array<{ id: string }>; fingerprint: string }
    const applyRes = api.execute({
      method: 'vector.shapeBuilder.apply',
      params: {
        ids: [rectA.id, rectB.id],
        regionIds: previewData.regions.map(r => r.id),
        mode: 'merge',
        fingerprint: previewData.fingerprint,
      },
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })
    expect(applyRes.ok).toBe(true)
    if (!applyRes.ok) throw new Error('apply failed')
    const applyData = applyRes.result as { createdIds: string[]; operations: Array<{ result: { ids: string[] } }> }
    const createdViaApi = applyData.operations[0]?.result.ids ?? applyData.createdIds
    expect(createdViaApi).toHaveLength(1)
    const apiMergedId = createdViaApi[0]
    const afterDoc = editor.state.doc
    expect(afterDoc.animations?.[0]?.tracks.map(t => t.nodeId)).toEqual([apiMergedId])
    expect(afterDoc.prototype?.interactions[apiMergedId]?.[0]?.actions[0]?.target).toBe(targetFrame.id)
    expect(afterDoc.prototype?.interactions[triggerBtn.id]?.[0]?.actions[0]?.target).toBe(apiMergedId)
    expect(afterDoc.reviews?.map(r => r.nodeId)).toEqual([apiMergedId, apiMergedId])
    expect(afterDoc.nodes[connectorNode.id].connector?.from.nodeId).toBe(apiMergedId)
    expect(readLayerExportOptions(afterDoc, afterDoc.nodes[apiMergedId], 0)).toMatchObject({
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
    })

    // 3. Direct draft erase-all: zero dangling IDs left behind when all source regions are erased.
    const eraseDraft = structuredClone(doc)
    const erasePreview = previewShapeBuilder(eraseDraft, [rectA.id, rectB.id])
    const erased = applyShapeBuilder(
      eraseDraft,
      erasePreview,
      erasePreview.regions.map(r => r.id),
      'erase',
    )
    expect(erased).toEqual([])
    expect(eraseDraft.animations ?? []).toEqual([])
    expect(eraseDraft.prototype?.interactions[rectA.id]).toBeUndefined()
    expect(eraseDraft.prototype?.interactions[triggerBtn.id]).toBeUndefined()
    expect(eraseDraft.reviews?.some(r => r.nodeId === rectA.id)).toBe(false)
    expect(eraseDraft.reviews?.some(r => r.kind === 'annotation')).toBe(false)
    expect(eraseDraft.reviews?.find(r => r.id === 'rev-comment')?.nodeId).toBeUndefined()
    expect(eraseDraft.nodes[connectorNode.id].connector?.from.nodeId).toBeUndefined()
    const eraseMetaTable = eraseDraft.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined
    expect(eraseMetaTable && Object.hasOwn(eraseMetaTable, rectA.id)).toBe(false)
    expect(() => validateDocument(eraseDraft)).not.toThrow()
  })
})

describe('#7401 batch-rename blocks protected pages, catches variant collisions pre-commit, and allows slotContents', () => {
  test('blocks pageRenameLayerIds, planBatchRename, and applyBatchRename on protected pages', () => {
    const doc = blank('Batch Rename Protected')
    const { libPage, libMaster, hiddenPage, hiddenRectA, auxPage, auxRectA } = addProtectedPages(doc)
    const editor = makeEditor(doc)
    const current = editor.state.doc

    for (const [page, target] of [
      [libPage, libMaster],
      [hiddenPage, hiddenRectA],
      [auxPage, auxRectA],
    ] as const) {
      expect(pageRenameLayerIds(current, page.id)).toEqual([])
      expect(() => planBatchRename(current, page.id, [target.id], { renameTo: 'Hacked' })).toThrow(/只读外部库页/)
      expect(() =>
        applyBatchRename(structuredClone(current), {
          pageId: page.id,
          entries: [{ id: target.id, from: target.name, to: 'Hacked' }],
        }),
      ).toThrow(/只读外部库页/)
    }
    expect(editor.state.doc.nodes[libMaster.id].name).toBe('LibButton')
  })

  test('detects duplicate variant combinations and mismatched axes at preview time before Rust commit', () => {
    const doc = blank('Variant Batch Rename')
    const setNode = node('section', 0, 0, 300, 120)
    setNode.name = 'Button'
    setNode.componentSet = true
    const v1 = node('frame', 10, 10, 80, 40)
    v1.name = 'State=Primary'
    v1.component = { variants: { State: 'Primary' }, properties: {} }
    const v2 = node('frame', 110, 10, 80, 40)
    v2.name = 'State=Secondary'
    v2.component = { variants: { State: 'Secondary' }, properties: {} }
    setNode.children = [v1.id, v2.id]
    for (const n of [setNode, v1, v2]) doc.nodes[n.id] = n
    doc.pages[0].children = [setNode.id]

    const editor = makeEditor(doc)
    const pageId = editor.state.doc.pages[0].id

    // Colliding both variants onto State=Primary fails at planBatchRename.
    expect(() =>
      planBatchRename(editor.state.doc, pageId, [v1.id, v2.id], { renameTo: 'State=Primary' }),
    ).toThrow(/重复的变体属性组合/)

    // Crafted plan also fails atomically in applyBatchRename without mutating draft.
    const draft = structuredClone(editor.state.doc)
    expect(() =>
      applyBatchRename(draft, {
        pageId,
        entries: [
          { id: v1.id, from: 'State=Primary', to: 'State=Primary' },
          { id: v2.id, from: 'State=Secondary', to: 'State=Primary' },
        ],
      }),
    ).toThrow(/重复的变体属性组合/)
    expect(draft.nodes[v2.id].name).toBe('State=Secondary')

    // Changing only one variant's axis name fails at planBatchRename.
    expect(() =>
      planBatchRename(editor.state.doc, pageId, [v1.id], { find: 'State', replace: 'Mode' }),
    ).toThrow(/相同的属性轴/)

    // Consistently renaming the axis across all variants succeeds and commits cleanly in Rust.
    const validPlan = planBatchRename(editor.state.doc, pageId, [v1.id, v2.id], { find: 'State', replace: 'Status' })
    const commit = editor.change('rename variant axis', d => applyBatchRename(d, validPlan))
    expect(commit.status).toBe('committed')
    expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ Status: 'Primary' })
    expect(editor.state.doc.nodes[v2.id].component?.variants).toEqual({ Status: 'Secondary' })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('isInstanceSublayer, pageRenameLayerIds, and batch rename allow user-authored slotContents while blocking inherited sublayers', () => {
    const fx = makeSlotFixture()
    const doc = fx.editor.state.doc
    const pageId = doc.pages[0].id

    expect(isInstanceSublayer(doc, fx.slotRectAId)).toBe(false)
    expect(isInstanceSublayer(doc, fx.deepRectId)).toBe(false)
    expect(isInstanceSublayer(doc, fx.instId)).toBe(false)
    expect(isInstanceSublayer(doc, fx.derivedLabelId)).toBe(true)
    expect(isInstanceSublayer(doc, fx.slotHostId)).toBe(true)

    const renameable = pageRenameLayerIds(doc, pageId)
    expect(renameable).toContain(fx.slotRectAId)
    expect(renameable).toContain(fx.deepRectId)
    expect(renameable).not.toContain(fx.derivedLabelId)
    expect(renameable).not.toContain(fx.slotHostId)

    const plan = planBatchRename(doc, pageId, [fx.slotRectAId, fx.deepRectId], { prefix: 'Slot-' })
    expect(plan.entries.map(entry => entry.to)).toEqual(['Slot-AuthoredDeepRect', 'Slot-AuthoredSlotRectA'])
    const commit = fx.editor.change('rename slot layers', draft => applyBatchRename(draft, plan))
    expect(commit.status).toBe('committed')
    expect(fx.editor.state.doc.nodes[fx.slotRectAId].name).toBe('Slot-AuthoredSlotRectA')
    expect(fx.editor.state.doc.nodes[fx.deepRectId].name).toBe('Slot-AuthoredDeepRect')
    expect(() => validateDocument(fx.editor.state.doc)).not.toThrow()

    expect(() => planBatchRename(fx.editor.state.doc, pageId, [fx.derivedLabelId], { renameTo: 'Nope' })).toThrow(
      /实例内部图层/,
    )
  })
})

describe('#7400 sketch-find-color discovers & replaces slotContents, preserves stops[0] opacity, and lists extended collection overrides', () => {
  test('lists and replaces user-authored slotContents colors without miscounting them as skipped instances', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const fx = makeSlotFixture()
    const choices = documentColorChoices(fx.editor.state.doc)
    expect(choices.some(choice => choice.color === '#e11d48')).toBe(true)
    expect(choices.some(choice => choice.color === '#9333ea')).toBe(true)

    const options = {
      find: { color: '#e11d48', opacity: 1 },
      replace: { color: '#10b981', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    }
    const plan = colorPlan(fx.editor.state.doc, options)
    expect(plan.changes.map(change => change.id)).toEqual([fx.slotRectAId])
    expect(plan.skipped).toBe(0)

    expect(replaceDocumentColors(fx.editor, fx.editor.state.doc, options)).toBe(true)
    expect(fx.editor.state.doc.nodes[fx.slotRectAId].fills[0].color).toBe('#10b981')
    expect(() => validateDocument(fx.editor.state.doc)).not.toThrow()

    // Inherited derived label color (#334155) on the instance stays skipped, not directly mutated.
    const inheritedPlan = colorPlan(fx.editor.state.doc, {
      find: { color: '#334155', opacity: 1 },
      replace: { color: '#000000', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(inheritedPlan.changes.some(change => change.id === fx.derivedLabelId)).toBe(false)
    expect(inheritedPlan.skipped).toBe(1)
  })

  test('preserves stop.opacity on gradient stops[0] for matching and preserveOpacity replacement', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Gradient Stop 0 Opacity')
    const layer = node('rectangle', 0, 0, 100, 100)
    const grad = paint('#ff0000', 'linear')
    grad.stops = [
      { offset: 0, color: '#ff0000', opacity: 0.4 } as unknown as { offset: number; color: string },
      { offset: 1, color: '#ff0000', opacity: 0.4 } as unknown as { offset: number; color: string },
    ]
    layer.fills = [grad]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]

    const planAt04 = colorPlan(doc, {
      find: { color: '#ff0000', opacity: 0.4 },
      replace: { color: '#0000ff', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(planAt04.changes.map(change => change.path)).toEqual(['fills.0.stops.0.color', 'fills.0.stops.1.color'])
    expect(planAt04.changes.map(change => change.next)).toEqual([
      { color: '#0000ff', opacity: 0.4 },
      { color: '#0000ff', opacity: 0.4 },
    ])

    const planAt10 = colorPlan(doc, {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#0000ff', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    })
    expect(planAt10.changes).toEqual([])

    // Standard intrinsic-alpha stop color (`color(srgb ... / 0.4)`) also matches and preserves 0.4 through Editor commit.
    const alphaDoc = blank('Gradient Stop 0 Intrinsic Alpha')
    const alphaLayer = node('rectangle', 0, 0, 100, 100)
    const alphaGrad = paint('color(srgb 1 0 0 / 0.4)', 'linear')
    alphaGrad.stops = [
      { offset: 0, color: 'color(srgb 1 0 0 / 0.4)' },
      { offset: 1, color: 'color(srgb 1 0 0 / 0.4)' },
    ]
    alphaLayer.fills = [alphaGrad]
    alphaDoc.nodes[alphaLayer.id] = alphaLayer
    alphaDoc.pages[0].children = [alphaLayer.id]
    const alphaEditor = makeEditor(alphaDoc)
    expect(
      replaceDocumentColors(alphaEditor, alphaEditor.state.doc, {
        find: { color: '#ff0000', opacity: 0.4 },
        replace: { color: '#0000ff', opacity: 1 },
        allOpacities: false,
        preserveOpacity: true,
      }),
    ).toBe(true)
    expect(alphaEditor.state.doc.nodes[alphaLayer.id].fills[0].stops.map(s => s.color)).toEqual([
      'color(srgb 0 0 1 / 0.4)',
      'color(srgb 0 0 1 / 0.4)',
    ])
    expect(() => validateDocument(alphaEditor.state.doc)).not.toThrow()
  })

  test('includes extended variable collection overrides in documentColorChoices and accepts them in colorPlan', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Extended Collections Find Color')
    const sys = emptySystem()
    sys.collections.tokens = { name: 'Tokens', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections.brand = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'tokens',
      overrides: {
        accent: { Light: '#16a34a', Dark: '#22c55e' },
      },
    }
    sys.variables.accent = {
      name: 'Accent',
      collection: 'tokens',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#60a5fa' },
    }
    sys.activeModes = { tokens: 'Light', brand: 'Light' }
    doc.designSystem = sys
    doc.schemaVersion = 6

    const layer = node('rectangle', 0, 0, 80, 40)
    layer.fills = [paint('#ff0000')]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]

    const choices = documentColorChoices(doc)
    expect(choices.some(choice => choice.color === '#2563eb' && choice.variable === 'accent')).toBe(true)
    expect(choices.some(choice => choice.color === '#16a34a' && choice.label === 'Brand / Accent')).toBe(true)
    expect(choices.some(choice => choice.color === '#22c55e' && choice.label === 'Brand (Dark) / Accent')).toBe(true)

    const editor = makeEditor(doc)
    const plan = colorPlan(editor.state.doc, {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#16a34a', opacity: 1, variable: 'accent' },
      allOpacities: false,
      preserveOpacity: false,
    })
    expect(plan.changes).toHaveLength(1)
    expect(
      replaceDocumentColors(editor, editor.state.doc, {
        find: { color: '#ff0000', opacity: 1 },
        replace: { color: '#16a34a', opacity: 1, variable: 'accent' },
        allOpacities: false,
        preserveOpacity: false,
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[layer.id].bindings?.['fills.0.color']).toBe('accent')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('#7399 paste-over-selection preserves Sketch metadata, blocks protected pages, and allows slotContents', () => {
  function buildMetadataPacket() {
    const srcDoc = blank('Paste Source With Metadata')
    srcDoc.schemaVersion = 12
    const srcNode = node('rectangle', 10, 15, 44, 28)
    srcNode.name = 'P3Badge'
    srcNode.fills = [paint('#f97316')]
    srcDoc.nodes[srcNode.id] = srcNode
    srcDoc.pages[0].children = [srcNode.id]
    setLayerExportOptions(srcDoc, srcNode, 0, {
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
      useAbsoluteBounds: true,
    })
    setSketchNodeBinding(srcDoc, srcNode, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
    const srcEditor = makeEditor(srcDoc)
    srcEditor.select([srcNode.id])
    const packet = srcEditor.exportClipboard()
    if (!packet) throw new Error('expected serialized clipboard packet')
    return packet
  }

  test('preserves DISPLAY_P3, svgIncludeId, svgOutlineText, useAbsoluteBounds, and sketchLayerFlags', () => {
    const packet = buildMetadataPacket()
    const targetDoc = blank('Paste Target')
    const targetRect = node('rectangle', 50, 60, 80, 40)
    targetDoc.nodes[targetRect.id] = targetRect
    targetDoc.pages[0].children = [targetRect.id]
    const editor = makeEditor(targetDoc)

    const planned = planPasteOverSelection(editor.state.doc, editor.state.doc.pages[0].id, [targetRect.id], packet, 'sketch-like')
    const commit = editor.change('paste over selection', draft => {
      applyPasteOverPlan(draft, editor.state.doc, planned.document)
    })
    expect(commit.status).toBe('committed')
    expect(planned.selection).toHaveLength(1)
    const pastedId = planned.selection[0]
    const pastedNode = editor.state.doc.nodes[pastedId]
    expect(readLayerExportOptions(editor.state.doc, pastedNode, 0)).toMatchObject({
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
      svgOutlineText: false,
      useAbsoluteBounds: true,
    })
    expect(JSON.parse(readSketchNodeBinding(editor.state.doc, pastedNode, 'sketchLayerFlags') ?? '{}')).toEqual({
      allowsOverrides: false,
    })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('blocks pasting over targets on external library, internal hidden, and Sketch auxiliary pages', () => {
    const packet = buildMetadataPacket()
    const doc = blank('Paste Protected')
    const { libPage, libMaster, hiddenPage, hiddenRectA, auxPage, auxRectA } = addProtectedPages(doc)
    const editor = makeEditor(doc)

    for (const [page, target] of [
      [libPage, libMaster],
      [hiddenPage, hiddenRectA],
      [auxPage, auxRectA],
    ] as const) {
      expect(() =>
        planPasteOverSelection(editor.state.doc, page.id, [target.id], packet, 'sketch-like'),
      ).toThrow(/只读外部库页/)
    }
    expect(editor.state.doc.pages.find(p => p.id === libPage.id)?.children).toHaveLength(3)
  })

  test('allows pasting over user-authored slotContents (direct root and nested child) while still rejecting inherited sublayers', () => {
    const packet = buildMetadataPacket()
    const fx = makeSlotFixture()
    const pageId = fx.editor.state.doc.pages[0].id

    // 1. Direct slot root target in sketch-like profile inserts sibling inside slotHost and updates slotContents.
    const directPlan = planPasteOverSelection(fx.editor.state.doc, pageId, [fx.slotRectAId], packet, 'sketch-like')
    const directCommit = fx.editor.change('paste over slot root', draft => {
      applyPasteOverPlan(draft, fx.editor.state.doc, directPlan.document)
    })
    expect(directCommit.status).toBe('committed')
    const pastedDirectId = directPlan.selection[0]
    expect(fx.editor.state.doc.nodes[fx.slotHostId].children).toContain(pastedDirectId)
    expect(fx.editor.state.doc.nodes[fx.instId].instance?.slotContents?.[fx.slotId]).toEqual([
      fx.slotRectAId,
      pastedDirectId,
      fx.slotRectBId,
      fx.slotFrameId,
    ])
    expect(readLayerExportOptions(fx.editor.state.doc, fx.editor.state.doc.nodes[pastedDirectId], 0)).toMatchObject({
      colorProfile: 'DISPLAY_P3',
      svgIncludeId: true,
    })
    expect(() => validateDocument(fx.editor.state.doc)).not.toThrow()

    // 2. Nested target inside user-authored slot frame in figma-like profile inserts inside that frame.
    const nestedPlan = planPasteOverSelection(fx.editor.state.doc, pageId, [fx.deepRectId], packet, 'figma-like')
    const nestedCommit = fx.editor.change('paste over nested slot child', draft => {
      applyPasteOverPlan(draft, fx.editor.state.doc, nestedPlan.document)
    })
    expect(nestedCommit.status).toBe('committed')
    const pastedNestedId = nestedPlan.selection[0]
    expect(fx.editor.state.doc.nodes[fx.slotFrameId].children).toEqual([fx.deepRectId, pastedNestedId])
    expect(() => validateDocument(fx.editor.state.doc)).not.toThrow()

    // Undo restores cleanly.
    fx.editor.undo()
    expect(fx.editor.state.doc.nodes[fx.slotFrameId].children).toEqual([fx.deepRectId])

    // 3. Inherited instance sublayers remain blocked.
    for (const inheritedId of [fx.derivedLabelId, fx.slotHostId]) {
      expect(() =>
        planPasteOverSelection(fx.editor.state.doc, pageId, [inheritedId], packet, 'sketch-like'),
      ).toThrow(/不能向组件实例内部粘贴新结构/)
    }
  })
})

describe('#7405 real Editor + SketchCompatibilityBackend get_design_assets local ownership', () => {
  test('filters protected-page templates, template-flagged components, foreign/installed text styles, and external library symbols end-to-end', async () => {
    const doc = blank('MCP Local Ownership E2E')
    doc.schemaVersion = 32
    const { libPage, libMaster, hiddenPage, auxPage } = addProtectedPages(doc)

    const localTemplate = node('frame', 0, 0, 120, 80)
    localTemplate.name = 'LocalTemplate'
    localTemplate.sketchTemplate = true
    const localComp = node('frame', 160, 0, 80, 40)
    localComp.name = 'LocalSymbol'
    localComp.component = { variants: {}, properties: {} }
    const compWithTemplateFlag = node('frame', 260, 0, 80, 40)
    compWithTemplateFlag.name = 'ComponentWithTemplateFlag'
    compWithTemplateFlag.sketchTemplate = true
    compWithTemplateFlag.component = { variants: {}, properties: {} }

    const extTemplate = node('frame', 200, 0, 100, 60)
    extTemplate.name = 'ExtLibTemplate'
    extTemplate.sketchTemplate = true
    const hiddenTemplate = node('frame', 200, 0, 100, 60)
    hiddenTemplate.name = 'HiddenInternalTemplate'
    hiddenTemplate.sketchTemplate = true
    const auxTemplate = node('frame', 200, 0, 100, 60)
    auxTemplate.name = 'SketchAuxTemplate'
    auxTemplate.sketchTemplate = true

    for (const n of [localTemplate, localComp, compWithTemplateFlag, extTemplate, hiddenTemplate, auxTemplate] as DesignNode[]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children.push(localTemplate.id, localComp.id, compWithTemplateFlag.id)
    libPage.children.push(extTemplate.id)
    hiddenPage.children.push(hiddenTemplate.id)
    auxPage.children.push(auxTemplate.id)

    const sys = doc.designSystem ?? emptySystem()
    sys.styles.st_text_local = { kind: 'text', name: 'Heading', value: { fontSize: 20 } }
    sys.styles['ext_lib/st_text_remote'] = { kind: 'text', name: 'ExternalLibHeading', value: { fontSize: 20 } }
    sys.styles.st_text_foreign = { kind: 'text', name: 'ForeignSketchHeading', value: { fontSize: 20 } }
    sys.styles.st_text_installed = { kind: 'text', name: 'InstalledLibHeading', value: { fontSize: 20 } }
    sys.sketchContainers = {
      ...(sys.sketchContainers ?? {}),
      foreignTextStyles: [{ localSharedStyle: { do_objectID: 'st_text_foreign' } }],
      sketchInstalledStyles: {
        'ext_lib/st_text_remote': 'ext_lib',
        st_text_installed: 'ext_lib',
      },
    }
    doc.designSystem = sys

    const editor = makeEditor(doc)
    const api = createEditorDesignAutomation(editor)
    cleanups.push(() => api.dispose())

    const backend = new OperationBackend({
      capabilities: api.capabilities(),
      scope: 'read',
      target: { documentId: editor.state.doc.id, session: editor.sessionGeneration },
      execute: async request => api.execute(request),
    })
    const facade = new SketchCompatibilityBackend({ connect: async () => backend })
    type AssetReply = { ok: boolean; result: { items: Array<{ id: string; name: string }> } }
    const fence = {
      targetDocumentID: editor.state.doc.id,
      expectedSession: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    }

    const frameTemplates = (await facade.callTool('get_design_assets', { ...fence, kind: 'frame-template' })) as AssetReply
    expect(frameTemplates.ok).toBe(true)
    expect(frameTemplates.result.items).toEqual([{ id: localTemplate.id, name: 'LocalTemplate' }])

    const textStyles = (await facade.callTool('get_design_assets', { ...fence, kind: 'text-style' })) as AssetReply
    expect(textStyles.ok).toBe(true)
    expect(textStyles.result.items).toEqual([{ id: 'st_text_local', name: 'Heading' }])

    const symbols = (await facade.callTool('get_design_assets', { ...fence, kind: 'symbol' })) as AssetReply
    expect(symbols.ok).toBe(true)
    expect(symbols.result.items).toEqual([
      { id: localComp.id, name: 'LocalSymbol' },
      { id: compWithTemplateFlag.id, name: 'ComponentWithTemplateFlag' },
    ])
    expect(symbols.result.items.some(item => item.id === libMaster.id)).toBe(false)
  })
})
