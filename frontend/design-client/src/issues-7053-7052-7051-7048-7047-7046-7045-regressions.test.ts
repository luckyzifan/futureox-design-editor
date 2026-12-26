// Real Editor / Rust WASM regression suite for #7053, #7052, #7051, #7048, #7047, #7046, and #7045.
// Verifies pure-local client models, transactions, geometry, token export/import, and animation export;
// no GPU Electron window claim.
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClip, pose, type Easing } from './animation'
import {
  exportAnimationCss,
  exportAnimationLottieJson,
  exportAnimationSvgSmil,
} from './animation-export'
import { addDevMeasure, readDevMeasures, writeDevMeasures } from './dev-measures'
import { createExtendedCollection, emptySystem, setCollectionOverride } from './design-system'
import { applyGeometry } from './editor-geometry-actions'
import { Editor } from './engine'
import {
  boundedVectorColors,
  pdfVectorIssues,
  rotatedFrameViewport,
  selectionHasUnboundedColor,
  sliceExportTarget,
  subtreeNeedsExplicitColorEncoding,
} from './export-metadata'
import { FIG_DEV_MEASURES_META_KEY, injectFigDevMeasures } from './fig-dev-measures'
import {
  export_fig_report_json,
  geometry_json,
  VectorEngine,
} from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import {
  exportDocumentTokens,
  exportDocumentTokensCss,
  exportLibraryTokens,
} from './library-token-export'
import {
  blank,
  defaultLayerExportSetting,
  defaultLayout,
  defaultLayoutGrid,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { duplicatePagesAtomic, removePagesAtomic } from './page-batch-commands'
import { defaultShaderDefinition } from './shader-model'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import { canConvertToHotspot, convertSelectionToHotspot } from './sketch-prototype-actions'
import { defaultSketchFade } from './sketch-shared-fade'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

const realRunGeometry = async (payload: unknown) =>
  JSON.parse(geometry_json(JSON.stringify(payload)))

// ---------------------------------------------------------------------------
// Issue #7053: Dev Mode dev-measures & annotations lifecycle
// ---------------------------------------------------------------------------
describe('#7053 Dev Mode dev-measures and annotations lifecycle', () => {
  function devModeDoc() {
    const doc = blank('Dev Mode Lifecycle')
    doc.schemaVersion = 42
    const homePage = doc.pages[0]
    homePage.name = 'Home'
    const specsPageId = uid()
    const card = node('rectangle', 100, 80, 120, 60)
    card.name = 'AnnotatedCard'
    card.fills = [paint('#3b82f6')]
    doc.nodes[card.id] = card
    doc.pages.push({ id: specsPageId, name: 'Specs Page', children: [card.id], background: '#f5f5f5' })
    addDevMeasure(doc, {
      id: 'measure-specs-1',
      pageId: specsPageId,
      from: { x: 100, y: 110 },
      to: { x: 180, y: 110 },
    })
    doc.reviews = [
      {
        id: 'ann-card',
        pageId: specsPageId,
        nodeId: card.id,
        position: { x: 20, y: 10 },
        kind: 'annotation',
        resolved: false,
        category: 'development',
        pinnedProperties: ['width', 'fills'],
        messages: [{ id: 'msg-ann-card', author: 'Dev', text: 'Use primary spacing token', createdAt: 1 }],
      },
      {
        id: 'ann-page',
        pageId: specsPageId,
        position: { x: 300, y: 200 },
        kind: 'annotation',
        resolved: false,
        category: 'general',
        messages: [{ id: 'msg-ann-page', author: 'Dev', text: 'Page-level spec note', createdAt: 2 }],
      },
      {
        id: 'comment-card',
        pageId: specsPageId,
        nodeId: card.id,
        position: { x: 15, y: 25 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'msg-comment-card', author: 'Reviewer', text: 'Looks good', createdAt: 3 }],
      },
    ]
    validateDocument(doc)
    return { doc, homePageId: homePage.id, specsPageId, cardId: card.id }
  }

  test('deleting a page (single and batch) prunes dev-measures and injectFigDevMeasures filters orphan pageIds', () => {
    const { doc, specsPageId } = devModeDoc()
    const extraPageId = uid()
    doc.pages.push({ id: extraPageId, name: 'Empty Specs', children: [], background: '#ffffff' })
    addDevMeasure(doc, {
      id: 'measure-empty-page',
      pageId: extraPageId,
      from: { x: 10, y: 10 },
      to: { x: 90, y: 10 },
    })
    const editor = makeEditor(doc)

    // Single removePage on Specs Page prunes its measure
    expect(editor.removePage(specsPageId)).toBe(true)
    expect(readDevMeasures(editor.state.doc).map(m => m.id)).toEqual(['measure-empty-page'])
    validateDocument(structuredClone(editor.state.doc))

    // Undo restores both page and measure
    editor.undo()
    expect(readDevMeasures(editor.state.doc).map(m => m.id).sort()).toEqual([
      'measure-empty-page',
      'measure-specs-1',
    ])

    // Batch removePagesAtomic prunes measures on both deleted pages (including empty page)
    expect(removePagesAtomic(editor, [specsPageId, extraPageId])).toBe(true)
    expect(readDevMeasures(editor.state.doc)).toEqual([])
    expect(editor.state.doc.fdCompatibility?.extensions?.['design.futureox/dev-measures']).toBeUndefined()
    validateDocument(structuredClone(editor.state.doc))

    // Defensive .fig export guard: addDevMeasure rejects orphan pageIds, and even if a
    // legacy/corrupt document carries an orphan measure, injectFigDevMeasures drops it
    const orphanDoc = structuredClone(editor.state.doc)
    const orphanMeasure = {
      id: 'orphan-measure',
      pageId: 'deleted-page-id',
      from: { x: 0, y: 0 },
      to: { x: 50, y: 0 },
    }
    expect(addDevMeasure(orphanDoc, orphanMeasure)).toBe(false)
    writeDevMeasures(orphanDoc, [orphanMeasure])
    expect(readDevMeasures(orphanDoc)).toHaveLength(1)
    const [rawFig] = export_fig_report_json(JSON.stringify(orphanDoc))
    const injected = injectFigDevMeasures(rawFig, orphanDoc)
    const files = unzipSync(injected)
    const meta = files['meta.json'] ? JSON.parse(new TextDecoder().decode(files['meta.json'])) : {}
    expect(meta[FIG_DEV_MEASURES_META_KEY]).toBeUndefined()
  })

  test('duplicating pages (single and batch) clones dev-measures and annotations without cloning comments', () => {
    const { doc, specsPageId, cardId } = devModeDoc()
    const editor = makeEditor(doc)

    expect(editor.duplicatePage(specsPageId, 'figma')).toBe(true)
    const dupPage = editor.state.doc.pages.find(p => p.id !== specsPageId && p.name.startsWith('Specs Page'))!
    expect(dupPage).toBeDefined()

    const dupMeasures = readDevMeasures(editor.state.doc).filter(m => m.pageId === dupPage.id)
    expect(dupMeasures).toHaveLength(1)
    expect(dupMeasures[0].id).not.toBe('measure-specs-1')
    expect(dupMeasures[0].from).toEqual({ x: 100, y: 110 })
    expect(dupMeasures[0].to).toEqual({ x: 180, y: 110 })

    const dupCardId = dupPage.children[0]
    expect(dupCardId).not.toBe(cardId)
    const dupReviews = (editor.state.doc.reviews ?? []).filter(r => r.pageId === dupPage.id)
    expect(dupReviews.filter(r => r.kind === 'comment')).toHaveLength(0)
    const dupCardAnn = dupReviews.find(r => r.kind === 'annotation' && r.nodeId === dupCardId)
    expect(dupCardAnn).toBeDefined()
    expect(dupCardAnn?.category).toBe('development')
    expect(dupCardAnn?.pinnedProperties).toEqual(['width', 'fills'])
    expect(dupCardAnn?.messages[0].text).toBe('Use primary spacing token')
    expect(dupCardAnn?.messages[0].id).not.toBe('msg-ann-card')
    const dupPageAnn = dupReviews.find(r => r.kind === 'annotation' && !r.nodeId)
    expect(dupPageAnn?.messages[0].text).toBe('Page-level spec note')
    validateDocument(structuredClone(editor.state.doc))

    // Batch duplicatePagesAtomic clones measures & annotations for all duplicated pages
    expect(duplicatePagesAtomic(editor, [specsPageId, dupPage.id], 'figma')).toBe(true)
    expect(readDevMeasures(editor.state.doc)).toHaveLength(4)
    expect((editor.state.doc.reviews ?? []).filter(r => r.kind === 'annotation')).toHaveLength(8)
    expect((editor.state.doc.reviews ?? []).filter(r => r.kind === 'comment')).toHaveLength(1)
    validateDocument(structuredClone(editor.state.doc))
  })

  test('duplicating an annotated layer clones its annotations only, and deleting it prunes annotations while detaching comments', () => {
    const { doc, specsPageId, cardId } = devModeDoc()
    const editor = makeEditor(doc)
    editor.set({ page: specsPageId })
    editor.select([cardId])

    // Duplicate layer (⌘D)
    editor.duplicate()
    const copiedCardId = editor.state.selection[0]
    expect(copiedCardId).not.toBe(cardId)
    const copiedAnns = (editor.state.doc.reviews ?? []).filter(r => r.kind === 'annotation' && r.nodeId === copiedCardId)
    expect(copiedAnns).toHaveLength(1)
    expect(copiedAnns[0].category).toBe('development')
    expect(copiedAnns[0].pinnedProperties).toEqual(['width', 'fills'])
    expect(copiedAnns[0].messages[0].text).toBe('Use primary spacing token')
    // Ordinary comments must not be duplicated with the layer
    expect((editor.state.doc.reviews ?? []).filter(r => r.kind === 'comment')).toHaveLength(1)
    validateDocument(structuredClone(editor.state.doc))

    // Delete original AnnotatedCard: its annotation must be pruned, its comment detached to world coords
    editor.select([cardId])
    editor.remove()
    expect(editor.state.doc.nodes[cardId]).toBeUndefined()
    const remainingAnns = (editor.state.doc.reviews ?? []).filter(r => r.kind === 'annotation')
    expect(remainingAnns.some(r => r.id === 'ann-card')).toBe(false)
    expect(remainingAnns.some(r => r.nodeId === copiedCardId)).toBe(true)
    expect(remainingAnns.some(r => r.id === 'ann-page')).toBe(true)

    const detachedComment = (editor.state.doc.reviews ?? []).find(r => r.id === 'comment-card')
    expect(detachedComment).toBeDefined()
    expect(detachedComment?.nodeId).toBeUndefined()
    expect(detachedComment?.position).toEqual({ x: 115, y: 105 })
    validateDocument(structuredClone(editor.state.doc))
  })
})

// ---------------------------------------------------------------------------
// Issue #7052: Outline Stroke repeat/bindings & Divide gradient rebase/i18n/guards
// ---------------------------------------------------------------------------
describe('#7052 Outline Stroke repeat/bindings and Divide gradient rebase/i18n', () => {
  function renderRgba(doc: DesignDocument, width: number, height: number) {
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(doc))
      return engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        grid: false,
        rasterProfile: 'analytic',
      }))
    } finally {
      engine.free()
    }
  }

  function alphaBoundsAndDarkCount(rgba: Uint8Array, width: number, height: number) {
    let minX = width, minY = height, maxX = -1, maxY = -1, dark = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (rgba[i + 3] > 20) {
          if (x < minX) minX = x
          if (y < minY) minY = y
          if (x > maxX) maxX = x
          if (y > maxY) maxY = y
          if (rgba[i] < 40 && rgba[i + 1] < 40 && rgba[i + 2] < 40 && rgba[i + 3] > 200) dark++
        }
      }
    }
    return { minX, minY, maxX, maxY, dark }
  }

  test('Outline Stroke lifts radial repeat to wrapper, preserves pixel bbox/stroke coverage, and keeps effect/opacity/visible bindings + styleRefs', async () => {
    const doc = blank('7052 Outline Repeat')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Tokens', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.vBlur = { name: 'blur', kind: 'number', collection: 'c1', values: { Light: 4, Dark: 8 } }
    system.variables.vOpacity = { name: 'opacity', kind: 'number', collection: 'c1', values: { Light: 0.85, Dark: 0.5 } }
    system.variables.vVisible = { name: 'visible', kind: 'boolean', collection: 'c1', values: { Light: true, Dark: false } }
    system.styles.fx1 = { name: 'Elevation', kind: 'effect', value: [{ ...effect('shadow'), radius: 4, x: 0, y: 2, visible: true }] }

    const card = node('rectangle', 480, 40, 60, 40)
    card.name = 'BoundRepeatedCard'
    card.fills = [paint('#3b82f6')]
    card.strokes = [{ ...stroke('#000000', 4), align: 'center' }]
    card.opacity = 0.85
    card.effects = [{ ...effect('shadow'), radius: 4, x: 0, y: 2, visible: true }]
    card.styleRefs = { effects: 'fx1' }
    card.bindings = { 'effects.0.radius': 'vBlur', opacity: 'vOpacity', visible: 'vVisible' }
    card.variableModes = { c1: 'Light' }
    card.repeat = {
      count: 5,
      translation: { x: 0, y: 0 },
      pivot: { x: 540, y: 100 },
      rotation: (72 * Math.PI) / 180,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    validateDocument(doc)

    const beforeMetrics = alphaBoundsAndDarkCount(renderRgba(doc, 720, 260), 720, 260)
    expect(beforeMetrics.maxX).toBeLessThan(660)
    expect(beforeMetrics.dark).toBeGreaterThan(1000)

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = makeEditor(doc)
    editor.select([card.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: realRunGeometry }, 'outline')

    const wrapper = editor.state.doc.nodes[editor.state.selection[0]]
    expect(wrapper).toBeDefined()
    expect(wrapper.repeat).toEqual(card.repeat)
    expect(wrapper.styleRefs).toEqual({ effects: 'fx1' })
    expect(wrapper.bindings).toEqual({
      'effects.0.radius': 'vBlur',
      opacity: 'vOpacity',
      visible: 'vVisible',
    })
    expect(wrapper.variableModes).toEqual({ c1: 'Light' })
    for (const childId of wrapper.children) {
      expect(editor.state.doc.nodes[childId].repeat).toBeUndefined()
    }
    validateDocument(structuredClone(editor.state.doc))

    const afterMetrics = alphaBoundsAndDarkCount(renderRgba(editor.state.doc, 720, 260), 720, 260)
    expect(Math.abs(afterMetrics.minX - beforeMetrics.minX)).toBeLessThanOrEqual(3)
    expect(Math.abs(afterMetrics.maxX - beforeMetrics.maxX)).toBeLessThanOrEqual(3)
    expect(Math.abs(afterMetrics.minY - beforeMetrics.minY)).toBeLessThanOrEqual(3)
    expect(Math.abs(afterMetrics.maxY - beforeMetrics.maxY)).toBeLessThanOrEqual(3)
    expect(afterMetrics.dark).toBeGreaterThan(beforeMetrics.dark * 0.85)
  })

  test('Outline Stroke on stroke-only repeated shape preserves repeat, bindings, styleRefs, and variableModes', async () => {
    const doc = blank('7052 Stroke Only Repeat')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.vOpacity = { name: 'opacity', kind: 'number', collection: 'c1', values: { Light: 0.7 } }
    system.variables.vVisible = { name: 'visible', kind: 'boolean', collection: 'c1', values: { Light: true } }
    system.styles.fx1 = { name: 'HiddenFx', kind: 'effect', value: [{ ...effect('shadow'), visible: false }] }

    const ring = node('ellipse', 40, 40, 40, 40)
    ring.name = 'RepeatedRing'
    ring.fills = []
    ring.strokes = [{ ...stroke('#111111', 4), align: 'center' }]
    ring.opacity = 0.7
    ring.styleRefs = { effects: 'fx1' }
    ring.bindings = { opacity: 'vOpacity', visible: 'vVisible' }
    ring.variableModes = { c1: 'Light' }
    ring.repeat = {
      count: 4,
      translation: { x: 60, y: 0 },
      pivot: { x: 40, y: 40 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[ring.id] = ring
    doc.pages[0].children = [ring.id]
    validateDocument(doc)

    const editor = makeEditor(doc)
    editor.select([ring.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: realRunGeometry }, 'outline')

    const outlined = editor.state.doc.nodes[editor.state.selection[0]]
    expect(outlined.kind).toBe('vector')
    expect(outlined.repeat).toEqual(ring.repeat)
    expect(outlined.bindings).toEqual({ opacity: 'vOpacity', visible: 'vVisible' })
    expect(outlined.styleRefs).toEqual({ effects: 'fx1' })
    expect(outlined.variableModes).toEqual({ c1: 'Light' })
    validateDocument(structuredClone(editor.state.doc))
  })

  test('Divide localizes layer names in English, rebases gradient fills per piece, and guards readOnly/locked/repeat/mask before worker call', async () => {
    const doc = blank('7052 Divide')
    doc.schemaVersion = 42
    const left = node('rectangle', 120, 40, 200, 100)
    left.name = 'Left'
    left.fills = [{
      ...paint('#ff0000'),
      kind: 'linear',
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    }]
    const right = node('rectangle', 220, 40, 160, 100)
    right.name = 'Right'
    right.fills = [paint('#00aa00')]
    doc.nodes[left.id] = left
    doc.nodes[right.id] = right
    doc.pages[0].children = [left.id, right.id]

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = makeEditor(doc)
    editor.select([left.id, right.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: realRunGeometry }, 'divide')

    const pieces = editor.state.selection.map(id => editor.state.doc.nodes[id])
    expect(pieces.length).toBeGreaterThanOrEqual(3)
    for (const piece of pieces) {
      expect(piece.name).toBe('Shape')
      expect(piece.name).not.toContain('构建区域')
      expect(piece.fills[0].kind).toBe('linear')
      // Sub-pieces narrower than the 200px donor must carry a rebased paint transform
      if (piece.width < 199) {
        expect(piece.fills[0].transform).toBeDefined()
        expect(piece.fills[0].transform).not.toEqual([1, 0, 0, 1, 0, 0])
      }
    }
    validateDocument(structuredClone(editor.state.doc))

    // Guard tests: runGeometry must NEVER be called for locked, repeat, mask, or readOnly inputs
    const spyRun = vi.fn(realRunGeometry)
    editor.undo()
    editor.change('lock', d => { d.nodes[left.id].locked = true })
    editor.select([left.id, right.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()

    editor.undo()
    editor.change('repeat', d => {
      d.nodes[left.id].repeat = { count: 2, translation: { x: 20, y: 0 }, pivot: { x: 0, y: 0 }, rotation: 0, scale: { x: 1, y: 1 } }
    })
    editor.select([left.id, right.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()

    editor.undo()
    editor.change('mask', d => { d.nodes[left.id].mask = true })
    editor.select([left.id, right.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()

    editor.undo()
    editor.setMutationRestriction('只读')
    editor.select([left.id, right.id])
    await applyGeometry({ editor, disposed: () => false, runGeometry: spyRun }, 'divide')
    expect(spyRun).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Issue #7051: Sketch Convert to Hotspot (authorSketchHotspot)
// ---------------------------------------------------------------------------
describe('#7051 Sketch authorSketchHotspot safety and cleanup', () => {
  test('converts connectors without WASM rejection, refuses groups with locked children, avoids non-layout sizing.absolute, strips residual metadata, and localizes label', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('7051 Hotspot')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Sizes', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c1 = 'Default'
    system.variables.vMinW = { name: 'minW', kind: 'number', collection: 'c1', values: { Default: 50 } }
    system.sketchDatasets = { ds1: { id: 'ds1', name: 'Names', kind: 'text', items: ['A'] } }

    // 1. Connector layer
    const conn = node('vector', 10, 10, 100, 40)
    conn.name = 'WireConnector'
    conn.connector = {
      from: { point: { x: 10, y: 30 } },
      to: { point: { x: 110, y: 30 } },
      style: 'straight',
    }

    // 2. Group containing a locked child
    const lockedChild = node('rectangle', 0, 0, 40, 40)
    lockedChild.name = 'LockedSecret'
    lockedChild.locked = true
    const groupWithLocked = node('group', 140, 10, 80, 80)
    groupWithLocked.name = 'GroupWithLockedChild'
    groupWithLocked.children = [lockedChild.id]

    // 3. Layer with repeat, spatial, board, maskChain, exportSettings, variableModes, sketchFade, sketchData, sizing binding
    const rich = node('rectangle', 250, 10, 80, 60)
    rich.name = 'RichLayer'
    rich.repeat = { count: 4, translation: { x: 30, y: 0 }, pivot: { x: 250, y: 10 }, rotation: 0, scale: { x: 1, y: 1 } }
    rich.spatial = { pose: { rotateX: 24, rotateY: -18, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true } }
    rich.board = { kind: 'sticky' }
    rich.maskChain = 'break'
    rich.exportSettings = [defaultLayerExportSetting()]
    rich.variableModes = { c1: 'Default' }
    rich.sketchFade = defaultSketchFade()
    rich.sketchData = { datasetId: 'ds1', cursor: 0, order: 'sequential' }
    rich.bindings = { 'sizing.minWidth': 'vMinW' }

    // 4. Child inside an auto-layout frame (SHOULD receive sizing.absolute = true)
    const layoutFrame = node('frame', 10, 120, 200, 100)
    layoutFrame.layout = defaultLayout()
    const layoutChild = node('rectangle', 16, 16, 60, 40)
    layoutFrame.children = [layoutChild.id]

    // 5. Child inside a normal (non-layout) frame (must NOT receive sizing.absolute)
    const plainFrame = node('frame', 240, 120, 200, 100)
    const plainChild = node('rectangle', 16, 16, 60, 40)
    plainFrame.children = [plainChild.id]

    for (const item of [conn, lockedChild, groupWithLocked, rich, layoutFrame, layoutChild, plainFrame, plainChild]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [conn.id, groupWithLocked.id, rich.id, layoutFrame.id, plainFrame.id]
    validateDocument(doc)

    const editor = makeEditor(doc)

    // Group with locked child is rejected
    editor.select([groupWithLocked.id])
    expect(canConvertToHotspot(editor)).toBe(false)
    expect(convertSelectionToHotspot(editor)).toBe(false)
    expect(editor.state.doc.nodes[lockedChild.id]).toBeDefined()
    expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[groupWithLocked.id])).toBe(false)

    // Connector converts cleanly with connector stripped
    editor.select([conn.id])
    expect(canConvertToHotspot(editor)).toBe(true)
    expect(convertSelectionToHotspot(editor)).toBe(true)
    const hotConn = editor.state.doc.nodes[conn.id]
    expect(hotConn.kind).toBe('rectangle')
    expect(hotConn.connector).toBeUndefined()
    expect(hotConn.sizing).toBeUndefined()
    expect(isSketchHotspot(editor.state.doc, hotConn)).toBe(true)
    expect(editor.state.message).not.toContain('转换为热区')
    validateDocument(structuredClone(editor.state.doc))

    // Rich layer strips all residual metadata and does not leak sizing.absolute on page root
    editor.select([rich.id])
    expect(convertSelectionToHotspot(editor)).toBe(true)
    const hotRich = editor.state.doc.nodes[rich.id]
    expect(hotRich.repeat).toBeUndefined()
    expect(hotRich.spatial).toBeUndefined()
    expect(hotRich.board).toBeUndefined()
    expect(hotRich.maskChain).toBeUndefined()
    expect(hotRich.exportSettings).toBeUndefined()
    expect(hotRich.variableModes).toBeUndefined()
    expect(hotRich.sketchFade).toBeUndefined()
    expect(hotRich.sketchData).toBeUndefined()
    expect(hotRich.bindings?.['sizing.minWidth']).toBeUndefined()
    expect(hotRich.sizing).toBeUndefined()
    validateDocument(structuredClone(editor.state.doc))

    // Auto-layout child gets sizing.absolute = true; plain frame child does NOT
    editor.select([layoutChild.id])
    expect(convertSelectionToHotspot(editor)).toBe(true)
    expect(editor.state.doc.nodes[layoutChild.id].sizing?.absolute).toBe(true)

    editor.select([plainChild.id])
    expect(convertSelectionToHotspot(editor)).toBe(true)
    expect(editor.state.doc.nodes[plainChild.id].sizing).toBeUndefined()
    validateDocument(structuredClone(editor.state.doc))

    // Direct call on a standalone node also leaves sizing undefined
    const standalone = node('rectangle', 0, 0, 50, 50)
    const standaloneDoc = blank('Standalone')
    standaloneDoc.nodes[standalone.id] = standalone
    standaloneDoc.pages[0].children = [standalone.id]
    authorSketchHotspot(standaloneDoc, standalone)
    expect(standalone.sizing).toBeUndefined()
    validateDocument(standaloneDoc)
  })
})

// ---------------------------------------------------------------------------
// Issue #7048: export-metadata.ts PDF preflight, nodeColors HDR, mirrored frame viewport
// ---------------------------------------------------------------------------
describe('#7048 export-metadata.ts preflight, HDR detection, and mirrored frame viewport', () => {
  const hdrColor = 'color(srgb 1.8 0.2 0.1)'

  test('pdfVectorIssues skips hidden angular/diamond fills and strokes while still reporting visible ones', () => {
    const doc = blank('7048 PDF')
    const box = node('rectangle', 0, 0, 100, 100)
    box.fills = [
      { ...paint('#ff0000', 'angular'), visible: false },
      paint('#2563eb'),
    ]
    box.strokes = [
      { ...stroke('#00ff00', 2), visible: false, paint: { ...paint('#00ff00', 'diamond'), visible: true } },
      { ...stroke('#00ff00', 2), visible: true, paint: { ...paint('#00ff00', 'angular'), visible: false } },
    ]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    expect(pdfVectorIssues(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [box.id] })).not.toContain('角向/菱形渐变')

    // Turning the angular fill visible must still report it
    box.fills[0].visible = true
    expect(pdfVectorIssues(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [box.id] })).toContain('角向/菱形渐变')
  })

  test('nodeColors detects HDR in glass/noise/mesh/layoutGrids and ignores hidden HDR paints/effects/grids', () => {
    const makeManagedDoc = (setup: (n: DesignNode) => void) => {
      const doc = blank('7048 HDR')
      doc.schemaVersion = 42
      doc.colorManagement = { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
      const n = node('frame', 0, 0, 100, 100)
      n.fills = [paint('#2563eb')]
      setup(n)
      doc.nodes[n.id] = n
      doc.pages[0].children = [n.id]
      return { doc, n }
    }

    // 1. Glass tintColor HDR
    {
      const { doc, n } = makeManagedDoc(target => {
        const fx = effect('glass')
        fx.visible = true
        fx.glass = { depth: 10, refraction: 0.5, dispersion: 0, lightAngle: 45, lightIntensity: 0.5, tintColor: hdrColor }
        target.effects = [fx]
      })
      expect(boundedVectorColors(n)).toBe(false)
      expect(selectionHasUnboundedColor(doc, doc.pages[0].id, [n.id])).toBe(true)
      expect(subtreeNeedsExplicitColorEncoding(doc, n.id)).toBe(true)
      n.effects[0].visible = false
      expect(boundedVectorColors(n)).toBe(true)
      expect(subtreeNeedsExplicitColorEncoding(doc, n.id)).toBe(false)
    }

    // 2. Noise secondaryColor HDR
    {
      const { doc, n } = makeManagedDoc(target => {
        const fx = effect('noise')
        fx.visible = true
        fx.noise = { mode: 'duotone', density: 0.5, noiseSize: [4, 4], secondaryColor: hdrColor }
        target.effects = [fx]
      })
      expect(boundedVectorColors(n)).toBe(false)
      expect(selectionHasUnboundedColor(doc, doc.pages[0].id, [n.id])).toBe(true)
      expect(subtreeNeedsExplicitColorEncoding(doc, n.id)).toBe(true)
    }

    // 3. Mesh gradient point color HDR
    {
      const { doc, n } = makeManagedDoc(target => {
        const meshPaint = paint('#2563eb', 'mesh')
        meshPaint.mesh!.points[0].color = hdrColor
        target.fills = [meshPaint]
      })
      expect(boundedVectorColors(n)).toBe(false)
      expect(selectionHasUnboundedColor(doc, doc.pages[0].id, [n.id])).toBe(true)
      expect(subtreeNeedsExplicitColorEncoding(doc, n.id)).toBe(true)
    }

    // 4. Layout grids color HDR
    {
      const { doc, n } = makeManagedDoc(target => {
        target.layoutGrids = [{ ...defaultLayoutGrid(), visible: true, color: hdrColor }]
      })
      expect(boundedVectorColors(n)).toBe(false)
      expect(selectionHasUnboundedColor(doc, doc.pages[0].id, [n.id])).toBe(true)
      expect(subtreeNeedsExplicitColorEncoding(doc, n.id)).toBe(true)
      n.layoutGrids![0].visible = false
      expect(boundedVectorColors(n)).toBe(true)
    }

    // 5. Hidden HDR fill must NOT falsely flag an ordinary sRGB layer
    {
      const { doc, n } = makeManagedDoc(target => {
        target.fills = [
          { ...paint(hdrColor), visible: false },
          paint('#2563eb'),
        ]
      })
      expect(boundedVectorColors(n)).toBe(true)
      expect(selectionHasUnboundedColor(doc, doc.pages[0].id, [n.id])).toBe(false)
      expect(subtreeNeedsExplicitColorEncoding(doc, n.id)).toBe(false)
    }
  })

  test('rotatedFrameViewport normalizes mirrored frames to positive determinant matching sliceExportTarget', () => {
    const doc = blank('7048 Mirror')
    const frame = node('frame', 0, 0, 100, 60)
    frame.transform = [-1, 0, 0, 1, 200, 200]
    const slice = node('slice', 0, 0, 100, 60)
    slice.transform = [-1, 0, 0, 1, 200, 200]
    doc.nodes[frame.id] = frame
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [frame.id, slice.id]

    const frameVp = rotatedFrameViewport(frame, frame.transform)!
    const sliceVp = sliceExportTarget(doc, slice.id)
    const det = frameVp.transform[0] * frameVp.transform[3] - frameVp.transform[1] * frameVp.transform[2]
    expect(det).toBeCloseTo(1, 6)
    expect(frameVp.bounds).toEqual({ x: 0, y: 0, width: 100, height: 60 })
    expect(frameVp.transform).toEqual([1, 0, 0, 1, 100, 200])
    expect(sliceVp.bounds).toEqual({ x: 100, y: 200, width: 100, height: 60 })

    // Vertically mirrored frame also normalizes to det = +1
    const vFrame = node('frame', 0, 0, 100, 60)
    const vVp = rotatedFrameViewport(vFrame, [1, 0, 0, -1, 50, 260])!
    const vDet = vVp.transform[0] * vVp.transform[3] - vVp.transform[1] * vVp.transform[2]
    expect(vDet).toBeCloseTo(1, 6)
    expect(vVp.transform).toEqual([1, 0, 0, 1, 50, 200])
  })
})

// ---------------------------------------------------------------------------
// Issue #7047: animation-export.ts stacking order, Lottie transforms/turns/text/parent, SMIL strokes
// ---------------------------------------------------------------------------
describe('#7047 animation-export.ts CSS / Lottie / SVG SMIL parity', () => {
  const linear: Easing = { kind: 'linear' }

  test('stacked fills and strokes select top-most visible entry across CSS, Lottie (shape & text), and SVG SMIL, and SMIL emits dash/cap/join', () => {
    const doc = blank('7047 Stacked')
    const box = node('rectangle', 20, 20, 100, 60)
    box.name = 'StackedBox'
    box.fills = [paint('#ff0000'), paint('#0000ff')]
    box.strokes = [
      { ...stroke('#00ff00', 2), cap: 'butt', join: 'miter', dash: '' },
      { ...stroke('#ffff00', 6), cap: 'round', join: 'bevel', dash: '8 4', dashOffset: 3 },
    ]
    const label = node('text', 20, 100, 120, 40)
    label.name = 'StackedText'
    label.text = 'Hello'
    label.fontSize = 16
    label.textStyle = defaultTextStyle()
    label.fills = [paint('#ff0000'), { ...paint('#0000ff'), opacity: 0.4 }]
    doc.nodes[box.id] = box
    doc.nodes[label.id] = label
    doc.pages[0].children = [box.id, label.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id, label.id], false)

    // CSS
    const css = exportAnimationCss(doc, clip).css
    expect(css).toContain('background-color: rgb(0, 0, 255)')
    expect(css).not.toContain('background-color: rgb(255, 0, 0)')
    expect(css).toContain('border: 6px dashed rgb(255, 255, 0)')
    expect(css).not.toContain('border: 2px solid rgb(0, 255, 0)')

    // Lottie
    const lottie = exportAnimationLottieJson(doc, clip, { fps: 60 }).lottie
    const boxLayer = lottie.layers.find(l => l.nm === 'StackedBox')!
    expect(boxLayer.ty).toBe(4)
    if (boxLayer.ty === 4) {
      const items = (boxLayer.shapes[0] as { it: Array<Record<string, any>> }).it
      const fl = items.find(i => i.ty === 'fl')!
      const st = items.find(i => i.ty === 'st')!
      expect(fl.c.k).toEqual([0, 0, 1, 1])
      expect(st.c.k).toEqual([1, 1, 0, 1])
      expect(st.w.k).toBe(6)
    }
    const textLayer = lottie.layers.find(l => l.nm === 'StackedText')!
    expect(textLayer.ty).toBe(5)
    if (textLayer.ty === 5) {
      expect(textLayer.t.d.k[0].s.fc).toEqual([0, 0, 1])
      expect(textLayer.ks.o).toEqual({ a: 0, k: 40 })
      // Baseline offset 0.75 * 16 = 12 inside 40px box -> anchorY = 20 - 12 = 8 (not 20)
      expect(textLayer.ks.a.k[1]).toBe(8)
    }

    // SVG SMIL
    const smil = exportAnimationSvgSmil(doc, clip).svg
    expect(smil).toContain('fill="#0000ff"')
    expect(smil).not.toContain('fill="#ff0000"')
    expect(smil).toContain('stroke="#ffff00"')
    expect(smil).toContain('stroke-width="6"')
    expect(smil).toContain('stroke-linecap="round"')
    expect(smil).toContain('stroke-linejoin="bevel"')
    expect(smil).toContain('stroke-dasharray="8 4"')
    expect(smil).toContain('stroke-dashoffset="3"')
  })

  test('Lottie preserves gradient paint.transform, distributes rotationTurns smoothly, folds text color alpha, and tracks parent motion', () => {
    const doc = blank('7047 Lottie Fidelity')
    // 1. Transformed linear gradient
    const gradBox = node('rectangle', 0, 0, 100, 100)
    gradBox.name = 'GradBox'
    gradBox.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      transform: [0, 1, -1, 0, 0.25, 0.75],
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    const plainGradBox = node('rectangle', 0, 0, 100, 100)
    plainGradBox.name = 'PlainGradBox'
    plainGradBox.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]

    // 2. Multi-turn 3-keyframe rotation
    const spinner = node('rectangle', 200, 0, 40, 40)
    spinner.name = 'Spinner'
    spinner.fills = [paint('#111111')]

    // 3. Alpha color(srgb ... / 0.3) text
    const alphaText = node('text', 0, 150, 120, 40)
    alphaText.name = 'AlphaText'
    alphaText.text = 'Fade'
    alphaText.fontSize = 16
    alphaText.textStyle = defaultTextStyle()
    alphaText.fills = [paint('color(srgb 0 0 1 / 0.3)')]

    // 4. Animated parent frame + child rider
    const parentFrame = node('frame', 0, 0, 200, 200)
    parentFrame.name = 'ParentFrame'
    const rider = node('rectangle', 20, 20, 40, 40)
    rider.name = 'Rider'
    rider.fills = [paint('#10b981')]
    parentFrame.children = [rider.id]

    for (const item of [gradBox, plainGradBox, spinner, alphaText, parentFrame, rider]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [gradBox.id, plainGradBox.id, spinner.id, alphaText.id, parentFrame.id]

    const clip = createClip(doc, doc.pages[0].id, [gradBox.id, plainGradBox.id, spinner.id, alphaText.id, parentFrame.id], true)
    clip.durationMs = 1000

    const rotPose = (deg: number) => {
      const p = pose(spinner)
      const rad = (deg * Math.PI) / 180
      const c = Math.cos(rad), s = Math.sin(rad)
      p.transform = [c, s, -s, c, 200, 0]
      return p
    }
    const spinTrack = clip.tracks.find(t => t.nodeId === spinner.id)!
    spinTrack.rotationTurns = 1
    spinTrack.keyframes = [
      { timeMs: 0, value: rotPose(0), easing: linear },
      { timeMs: 500, value: rotPose(90), easing: linear },
      { timeMs: 1000, value: rotPose(180), easing: linear },
    ]
    delete spinTrack.authoredKeyframes

    const parentTrack = clip.tracks.find(t => t.nodeId === parentFrame.id)!
    const pStart = pose(parentFrame)
    const pMid = pose(parentFrame)
    pMid.transform = [1, 0, 0, 1, 300, 0]
    const pEnd = pose(parentFrame)
    parentTrack.keyframes = [
      { timeMs: 0, value: pStart, easing: linear },
      { timeMs: 500, value: pMid, easing: linear },
      { timeMs: 1000, value: pEnd, easing: linear },
    ]
    delete parentTrack.authoredKeyframes

    const riderTrack = clip.tracks.find(t => t.nodeId === rider.id)!
    riderTrack.keyframes = [
      { timeMs: 0, value: pose(rider), easing: linear },
      { timeMs: 1000, value: pose(rider), easing: linear },
    ]
    delete riderTrack.authoredKeyframes

    const { lottie } = exportAnimationLottieJson(doc, clip, { fps: 60 })

    // Gradient transform check
    const gfTransformed = ((lottie.layers.find(l => l.nm === 'GradBox') as any).shapes[0].it as any[]).find(i => i.ty === 'gf')
    const gfPlain = ((lottie.layers.find(l => l.nm === 'PlainGradBox') as any).shapes[0].it as any[]).find(i => i.ty === 'gf')
    expect(gfTransformed.s.k).not.toEqual(gfPlain.s.k)
    expect(gfTransformed.e.k).not.toEqual(gfPlain.e.k)
    expect(gfTransformed.e.k[1] - gfTransformed.s.k[1]).toBeCloseTo(100, 2)

    // Multi-turn rotation check (0 -> 270 -> 540, not 0 -> 90 -> 540)
    const spinLayer = lottie.layers.find(l => l.nm === 'Spinner')!
    expect(spinLayer.ks.r.a).toBe(1)
    if (spinLayer.ks.r.a === 1) {
      expect(spinLayer.ks.r.k.map(k => k.s[0])).toEqual([0, 270, 540])
    }

    // Text color alpha check
    const alphaLayer = lottie.layers.find(l => l.nm === 'AlphaText')!
    expect(alphaLayer.ks.o).toEqual({ a: 0, k: 30 })

    // Parent-child motion check
    const riderLayer = lottie.layers.find(l => l.nm === 'Rider')!
    expect(riderLayer.ks.p.a).toBe(1)
    if (riderLayer.ks.p.a === 1) {
      const xs = riderLayer.ks.p.k.map(k => k.s[0])
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(300, 1)
    }
  })
})

// ---------------------------------------------------------------------------
// Issue #7046: library-token-export.ts schema 44 styles, private aliases, multi-collection :root
// ---------------------------------------------------------------------------
describe('#7046 library-token-export.ts styles, private aliases, and multi-collection CSS :root', () => {
  test('exports strokeSide, checklist text styles, and shader paint/effect styles on WASM-validated schema 44 docs', () => {
    const doc = blank('7046 Styles')
    doc.schemaVersion = 44
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Core', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.v1 = { name: 'Brand/Primary', kind: 'color', collection: 'c1', values: { Light: '#2563eb' } }
    system.styles.stStroke = {
      name: 'Border/TopOnly',
      kind: 'paint',
      value: [paint('#ffffff')],
      strokes: [{ ...stroke('#111111', 2), sideWeights: [2, 0, 0, 0], strokeSide: 'top' }],
    }
    system.styles.stChecklist = {
      name: 'Type/Checklist',
      kind: 'text',
      value: { ...defaultTextStyle(), list: 'checklist', checklistChecked: true },
    }
    system.styles.stShaderPaint = {
      name: 'Fill/Shader',
      kind: 'paint',
      value: [{ ...paint('#ffffff', 'shader'), shader: defaultShaderDefinition('shader-fill-1', 'Fill Shader') }],
    }
    system.styles.stShaderEffect = {
      name: 'Effect/Shader',
      kind: 'effect',
      value: [{ ...effect('shader'), shader: defaultShaderDefinition('shader-fx-1', 'Effect Shader') }],
    }

    // Must pass real Rust WASM Editor admission first
    const editor = makeEditor(doc)
    const exported = exportDocumentTokens(editor.state.doc)
    const parsed = JSON.parse(exported.json) as Record<string, any>
    expect(parsed.styles.paint.Border.TopOnly.$value.strokes[0].strokeSide).toBe('top')
    expect(parsed.styles.text.Type.Checklist.$extensions['com.futureox.typography'].list).toBe('checklist')
    expect(parsed.styles.text.Type.Checklist.$extensions['com.futureox.typography'].checklistChecked).toBe(true)
    expect(parsed.styles.paint.Fill.Shader.$value.fills[0].kind).toBe('shader')
    expect(parsed.styles.paint.Fill.Shader.$value.fills[0].shader.id).toBe('shader-fill-1')
    expect(parsed.styles.effect.Effect.Shader.$value.effects[0].kind).toBe('shader')
    expect(parsed.styles.effect.Effect.Shader.$value.effects[0].shader.id).toBe('shader-fx-1')
  })

  test('materializes same-collection alias to hiddenFromPublishing private variable without external: true', () => {
    const doc = blank('7046 Private Alias')
    doc.schemaVersion = 44
    const system = (doc.designSystem = emptySystem())
    system.collections.brand = { name: 'Brand', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.brand = 'Light'
    system.variables.privBlue = {
      name: 'Private/Blue',
      kind: 'color',
      collection: 'brand',
      hiddenFromPublishing: true,
      values: { Light: '#2563eb' },
    }
    system.variables.semAction = {
      name: 'Semantic/Action',
      kind: 'color',
      collection: 'brand',
      values: { Light: { alias: 'privBlue' } },
    }

    const libTokens = JSON.parse(exportLibraryTokens(doc, 'brand').json) as Record<string, any>
    const action = libTokens.variables.Light.Semantic.Action
    expect(action.$type).toBe('color')
    expect(action.$value).toEqual({
      colorSpace: 'srgb',
      components: [0.145098, 0.388235, 0.921569],
      alpha: 1,
    })
    expect(action.$extensions['com.futureox.alias']).toBeUndefined()
    expect(libTokens.variables.Light.Private).toBeUndefined()
  })

  test('multi-collection CSS export emits :root default fallback block alongside collection/mode override selectors', () => {
    const doc = blank('7046 Multi CSS')
    doc.schemaVersion = 44
    const system = (doc.designSystem = emptySystem())
    system.collections.color = { name: 'Color', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.collections.space = { name: 'Space', modes: ['Compact'], defaultMode: 'Compact' }
    system.activeModes = { color: 'Light', space: 'Compact' }
    system.variables.primary = { name: 'Primary', kind: 'color', collection: 'color', values: { Light: '#2563eb', Dark: '#60a5fa' } }
    system.variables.gap = { name: 'Gap', kind: 'number', collection: 'space', values: { Compact: 8 } }

    const { css } = exportDocumentTokensCss(doc)
    expect(css).toContain(':root {')
    const rootBlock = /:root \{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    expect(rootBlock).toContain('--Color-Primary: #2563eb;')
    expect(rootBlock).toContain('--Space-Gap: 8;')
    expect(css).toContain('[data-collection="Color"][data-mode="Light"]')
    expect(css).toContain('[data-collection="Color"][data-mode="Dark"]')
    expect(css).toContain('[data-collection="Space"][data-mode="Compact"]')
  })
})

// ---------------------------------------------------------------------------
// Issue #7045: variable-tokens.ts extended collection roundtrip & 8-digit HEX on sRGB docs
// ---------------------------------------------------------------------------
describe('#7045 variable-tokens.ts extended collection roundtrip and #rrggbbaa on sRGB docs', () => {
  test('roundtrips extended variable collection without cloning duplicate local variables or locking future exports', () => {
    const doc = blank('7045 Extended')
    doc.schemaVersion = 44
    const system = (doc.designSystem = emptySystem())
    system.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.base = 'Light'
    system.variables.primary = {
      name: 'Brand/Primary',
      kind: 'color',
      collection: 'base',
      values: { Light: '#111111', Dark: '#eeeeee' },
    }
    system.variables.surface = {
      name: 'Brand/Surface',
      kind: 'color',
      collection: 'base',
      values: { Light: '#ffffff', Dark: '#18181b' },
    }
    system.variables.accent = {
      name: 'Brand/Accent',
      kind: 'color',
      collection: 'base',
      values: { Light: { alias: 'primary' }, Dark: { alias: 'primary' } },
    }
    const extId = createExtendedCollection(doc, 'base', 'BrandA')
    setCollectionOverride(doc, extId, 'primary', 'Light', '#2563eb')

    const editor = makeEditor(doc)
    expect(Object.keys(editor.state.doc.designSystem!.variables)).toHaveLength(3)

    // Export and re-import unchanged JSON back into BrandA (pure idempotent roundtrip)
    const exported1 = exportVariableModeTokens(editor.state.doc, extId, 'Light')
    const commit1 = editor.change('导入变量模式', draft => {
      importVariableModeTokens(draft, extId, exported1.json)
    })
    expect(commit1.status).toBe('unchanged')
    expect(Object.keys(editor.state.doc.designSystem!.variables)).toHaveLength(3)
    expect(editor.state.doc.designSystem!.collections[extId].overrides).toEqual({
      primary: { Light: '#2563eb' },
    })

    // Subsequent exports must succeed without duplicate path conflicts
    const exported2 = exportVariableModeTokens(editor.state.doc, extId, 'Light')
    expect(exported2.json).toBe(exported1.json)
    expect(() => exportDocumentTokens(editor.state.doc)).not.toThrow()

    // Re-importing plain DTCG JSON (no com.figma.variableId) resets primary back to parent value and overrides surface
    const plainDtcg = JSON.stringify({
      $extensions: { 'com.figma.modeName': 'Light' },
      Brand: {
        Primary: { $type: 'color', $value: '#111111' },
        Surface: { $type: 'color', $value: '#f8fafc' },
        LocalOnly: { $type: 'color', $value: '#22c55e' },
      },
    })
    const commit2 = editor.change('导入覆写变更', draft => {
      importVariableModeTokens(draft, extId, plainDtcg)
    })
    expect(commit2.status).toBe('committed')
    // Only LocalOnly was added (3 -> 4); Primary override cleared, Surface override set, Base untouched
    expect(Object.keys(editor.state.doc.designSystem!.variables)).toHaveLength(4)
    expect(editor.state.doc.designSystem!.variables.primary.values.Light).toBe('#111111')
    expect(editor.state.doc.designSystem!.collections[extId].overrides).toEqual({
      surface: { Light: '#f8fafc' },
    })
    expect(() => exportVariableModeTokens(editor.state.doc, extId, 'Light')).not.toThrow()
    expect(() => exportDocumentTokens(editor.state.doc)).not.toThrow()
    validateDocument(structuredClone(editor.state.doc))
  })

  test('accepts standard 8-digit (#rrggbbaa) and 4-digit (#rgba) translucent HEX tokens on default unmanaged sRGB documents', () => {
    const doc = blank('7045 Hex8')
    doc.schemaVersion = 44
    expect(doc.colorManagement).toBeUndefined()
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'

    const editor = makeEditor(doc)
    const tokenJson = JSON.stringify({
      OverlayHex8: { $type: 'color', $value: '#ff000080' },
      OpaqueHex8: { $type: 'color', $value: '#00ff00ff' },
      ShortHex4: { $type: 'color', $value: '#f008' },
    })
    const commit = editor.change('导入8位HEX', draft => {
      importVariableModeTokens(draft, 'c1', tokenJson)
    })
    expect(commit.status).toBe('committed')
    const vars = Object.values(editor.state.doc.designSystem!.variables)
    const byName = Object.fromEntries(vars.map(v => [v.name, v.values.Light]))
    expect(byName.OverlayHex8).toBe('color(srgb 1 0 0 / 0.501961)')
    expect(byName.OpaqueHex8).toBe('#00ff00')
    expect(byName.ShortHex4).toBe('color(srgb 1 0 0 / 0.533333)')
    validateDocument(structuredClone(editor.state.doc))
  })
})
