import { afterEach, describe, expect, it, vi } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { exportRunnableApp } from './automation/app-export'
import { runnableAppFixture } from './automation/app-export-fixture'
import { extractDesignSystemFromCanvas } from './design-ai/design-system-extract'
import { designAiAnchor, importDesignAiVariants, pngImageDimensions } from './design-ai/import-layers'
import { searchLocalComponents } from './design-ai/local-visual-search'
import {
  selectionAiLabel,
  selectionAiLocalBlockedMessage,
  selectionAiModelSettingsLabel,
  selectionAiPrompt,
  selectionAiReason,
} from './design-ai/selection-ai-actions'
import { PreparedCoverage } from './kernel/coverage-stack'
import { decodeScenePacket, expandPackedU16Curves, expandU16Curves, scenePacketTransport } from './kernel/gpu/scene-packet'
import { PreparationChannel } from './kernel/preparation-channel'
import { improvesSourceZoom, retainedZoomOut, SourceViewportPlanner } from './kernel/source-viewport-plan'
import {
  MAX_TILE_FRAME_BUDGET_MS,
  prioritizeTileFill,
  TileFillScheduler,
  tileFrameTimeBudgetMs,
  tileOverlapsViewport,
  tileViewportDistance,
} from './kernel/tile-scheduler'
import type { RasterTile } from './kernel/tile-cache'
import { PluginApiError } from './plugins/rich-host/errors'
import { mapEffects, mapFills } from './plugins/rich-host/figma-paints'
import {
  appendPluginMoveManyOps,
  figmaPluginGroupExtension,
  runFigmaPluginGroupOp,
} from './plugins/rich-host/figma-plugin-group'
import { handleGridStyleHostOp, type GridStyleHost } from './plugins/rich-host/grid-style-host'
import { parsePluginManifest, pluginLaunchContext } from './plugins/rich-host/manifest'
import {
  pluginDataExtension,
  relaunchDataSet,
  styleDescriptionSet,
  textStyleMetaSet,
  type PluginDataStore,
} from './plugins/rich-host/plugin-data'

const editors: Editor[] = []
const closers: Array<() => void> = []

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  while (closers.length) closers.pop()?.()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

function makeEditor(doc: DesignDocument = blank('R82 Test')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function validTinyPngDataUrl(): string {
  // Minimal 1x1 PNG with exact IHDR length=13.
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00,
    0x1f, 0x15, 0xc4, 0x89,
  ])
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

describe('Issue #8144 (R82-G4): Rich Plugin Host', () => {
  it('manifest.ts rejects prototype keys, Bidi/lone-surrogate text, duplicate commands, handles case-insensitive none, and requires inspect capability', () => {
    const base = { name: 'Valid Plugin', id: 'valid.plugin', api: '1.0.0', main: 'code.js', editorType: ['figma'] }

    expect(() => parsePluginManifest({ ...base, id: '__proto__' })).toThrow(PluginApiError)
    expect(() => parsePluginManifest({ ...base, id: 'constructor' })).toThrow(PluginApiError)
    expect(() => parsePluginManifest({ ...base, ui: { constructor: 'ui.html' } })).toThrow(PluginApiError)
    const protoUi = JSON.parse('{"name":"Valid","id":"ok.id","api":"1.0.0","main":"code.js","ui":{"__proto__":"ui.html"}}')
    expect(() => parsePluginManifest(protoUi)).toThrow(PluginApiError)
    expect(() => parsePluginManifest({ ...base, name: 'Spoof\u202EName' })).toThrow(PluginApiError)
    expect(() => parsePluginManifest({ ...base, name: 'Lone\uD800Surrogate' })).toThrow(PluginApiError)

    expect(() => parsePluginManifest({
      ...base,
      menu: [
        { name: 'Run A', command: 'dup-cmd' },
        { name: 'Run B', command: 'dup-cmd' },
      ],
    })).toThrow(/repeat a command/i)
    expect(() => parsePluginManifest({
      ...base,
      menu: [
        { name: 'Top', command: 'nested-dup' },
        { name: 'Sub', menu: [{ name: 'Inner', command: 'nested-dup' }] },
      ],
    })).toThrow(/repeat a command/i)

    const noneUpper = parsePluginManifest({
      ...base,
      networkAccess: { allowedDomains: ['NONE'] },
    })
    expect(noneUpper.networkIgnored).toBe(false)
    expect(noneUpper.networkDomains).toEqual([])

    const devNoCaps = parsePluginManifest({
      ...base,
      editorType: ['dev'],
      capabilities: [],
    })
    expect(() => pluginLaunchContext(devNoCaps, 'inspect')).toThrow(PluginApiError)
    expect(() => pluginLaunchContext(devNoCaps, 'default')).toThrow(PluginApiError)

    const devInspect = parsePluginManifest({
      ...base,
      editorType: ['dev'],
      capabilities: ['inspect'],
    })
    expect(pluginLaunchContext(devInspect, 'inspect')).toEqual({ editorType: 'dev', mode: 'inspect' })
    expect(pluginLaunchContext(devInspect, 'default')).toEqual({ editorType: 'dev', mode: 'inspect' })

    const devCodegen = parsePluginManifest({
      ...base,
      editorType: ['dev'],
      capabilities: ['codegen'],
      codegenLanguages: [{ label: 'CSS', value: 'css' }],
    })
    expect(pluginLaunchContext(devCodegen, 'default')).toEqual({ editorType: 'dev', mode: 'codegen' })
  })

  it('plugin-data.ts enforces quotas and schemas in plugin.data.replace and guards relaunch/style/textStyle helpers', () => {
    const doc = blank('Plugin Data Validation')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 50, 50)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] }

    // Oversize value (200,000 chars) must fail closed.
    const hugePayload = JSON.stringify({ nodes: { [rect.id]: { 'plug.a': { k: 'x'.repeat(200_000) } } } })
    expect(() => pluginDataExtension.execute(doc, { json: hugePayload }, ctx)).toThrow(PluginApiError)

    // Malformed gridStyles schema must fail closed.
    const bogusGridPayload = JSON.stringify({ gridStyles: { badStyle: { bogus: true } } })
    expect(() => pluginDataExtension.execute(doc, { json: bogusGridPayload }, ctx)).toThrow(PluginApiError)

    // Prototype keys in payload must fail closed.
    const protoPayload = '{"root":{"__proto__":{"k":"v"}}}'
    expect(() => pluginDataExtension.execute(doc, { json: protoPayload }, ctx)).toThrow(PluginApiError)

    // Valid payload succeeds and remains WASM valid.
    const goodPayload = JSON.stringify({
      nodes: { [rect.id]: { 'plug.a': { token: 'ok' } } },
      gridStyles: { gs1: { name: '8px Grid', layoutGrids: [{ pattern: 'GRID', sectionSize: 8 }] } },
    })
    pluginDataExtension.execute(doc, { json: goodPayload }, ctx)
    assertWasmValid(doc)

    // Direct helper guards.
    const store: PluginDataStore = {}
    expect(() => relaunchDataSet(store, 'node', rect.id, 'a'.repeat(300), { run: 'Go' })).toThrow(PluginApiError)
    expect(() => relaunchDataSet(store, 'node', rect.id, 'bad\u007fid', { run: 'Go' })).toThrow(PluginApiError)
    expect(() => relaunchDataSet(store, 'node', rect.id, 'bad\uD800id', { run: 'Go' })).toThrow(PluginApiError)
    expect(() => styleDescriptionSet(store, 's1', 'd'.repeat(2000))).toThrow(PluginApiError)
    expect(() => textStyleMetaSet(store, 'ts1', { fontSize: Number.NaN })).toThrow(PluginApiError)
    expect(() => textStyleMetaSet(store, 'ts1', { fontSize: Number.POSITIVE_INFINITY })).toThrow(PluginApiError)
  })

  it('figma-plugin-group.ts deletes all emptied multi-parent groups, rejects prototype parentId, and catches downward cycles', () => {
    const doc = blank('Multi Parent MoveMany')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id
    const g1 = node('group', 0, 0, 40, 40)
    const g2 = node('group', 60, 0, 40, 40)
    const x1 = node('rectangle', 0, 0, 40, 40)
    const x2 = node('rectangle', 0, 0, 40, 40)
    g1.children = [x1.id]
    g2.children = [x2.id]
    doc.nodes[g1.id] = g1
    doc.nodes[g2.id] = g2
    doc.nodes[x1.id] = x1
    doc.nodes[x2.id] = x2
    doc.pages[0].children = [g1.id, g2.id]

    const ops: Array<{ method: string; params?: Record<string, unknown> }> = []
    const parentById = new Map<string, string>([
      [g1.id, pageId],
      [g2.id, pageId],
      [x1.id, g1.id],
      [x2.id, g2.id],
    ])
    const groupRemaining = new Map<string, Set<string>>()
    appendPluginMoveManyOps(
      ops,
      doc,
      parentById,
      groupRemaining,
      { ids: [x1.id, x2.id], parentId: pageId },
      id => doc.nodes[id]?.kind,
    )
    const deletedIds = ops
      .filter(op => op.method === 'node.delete')
      .flatMap(op => (op.params?.ids as string[]) ?? [])
    expect(deletedIds).toContain(g1.id)
    expect(deletedIds).toContain(g2.id)

    // runFigmaPluginGroupOp must reject prototype chain keys like 'toString'.
    expect(() => runFigmaPluginGroupOp(
      { ids: [x1.id], parentId: 'toString' },
      {
        doc: () => doc,
        ids: value => value as string[],
        batch: () => ({ id: 'should-not-run' }),
        resultId: () => 'should-not-run',
      },
    )).toThrow(PluginApiError)

    // Downward cycle inside a group triggers invalid_structure instead of RangeError.
    const cyclicDoc = blank('Cyclic Group')
    const pId = cyclicDoc.pages[0].id
    const outer = node('group', 0, 0, 40, 40)
    const inner = node('group', 0, 0, 40, 40)
    outer.children = [inner.id]
    inner.children = [outer.id]
    cyclicDoc.nodes[outer.id] = outer
    cyclicDoc.nodes[inner.id] = inner
    cyclicDoc.pages[0].children = [outer.id]

    let caught: unknown
    try {
      figmaPluginGroupExtension.execute(
        cyclicDoc,
        { ids: [outer.id], parentId: pId, id: uid() },
        { pageId: pId, selection: [], createdIds: [] },
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(PluginApiError)
    expect((caught as PluginApiError).code).toBe('invalid_structure')
  })

  it('figma-paints.ts rejects overflowing singular gradient matrices and array/falsy effect coercions', () => {
    expect(() => mapFills([{
      type: 'GRADIENT_LINEAR',
      gradientStops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
      ],
      gradientTransform: [[1e200, 1e200, 0], [1e200, 1e200, 0]],
    }])).toThrow(PluginApiError)

    expect(() => mapEffects([{
      type: 'DROP_SHADOW',
      radius: 4,
      blendMode: ['SCREEN'],
    }])).toThrow(PluginApiError)

    expect(() => mapEffects([{
      type: 'NOISE',
      noiseType: ['MONOTONE'],
    }])).toThrow(PluginApiError)

    expect(() => mapEffects([{
      type: 'DROP_SHADOW',
      radius: 4,
      color: false,
    }])).toThrow(PluginApiError)

    expect(() => mapEffects([{
      type: 'DROP_SHADOW',
      radius: 4,
      offset: false,
    }])).toThrow(PluginApiError)
  })

  it('grid-style-host.ts returns null for non-grid style reads, cleans nodeGridStyles on native delete, and enforces ensureRoom', () => {
    const doc = blank('Grid Style Host R82')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.styles['paint-1'] = { name: 'Brand', kind: 'paint', value: [paint('#ff0000')] }
    doc.designSystem.styles['grid-1'] = { name: 'Main Grid', kind: 'grid', value: [] }
    const rect = node('rectangle', 0, 0, 50, 50)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    const store: PluginDataStore = {
      nodeGridStyles: { [rect.id]: 'grid-1' },
      styleDescriptions: { 'grid-1': 'Columns' },
    }
    let ensureRoomCalls = 0
    let dirtyCalls = 0
    const makeHost = (body: Record<string, unknown>): GridStyleHost => ({
      body,
      stagedDocument: () => doc,
      styleRecord: id => {
        const style = doc.designSystem?.styles[id]
        return style ? { id, name: style.name, kind: style.kind, value: style.value, hiddenFromPublishing: style.hiddenFromPublishing } : null
      },
      writeStyle: () => {},
      pushCommand: () => {},
      newId: () => 'grid-new',
      requireDesignWrite: () => {},
      ensureRoom: () => { ensureRoomCalls += 1 },
      markCommandsDirty: () => {},
      loadStore: () => store,
      currentStore: () => store,
      setStoreDirty: () => { dirtyCalls += 1 },
      validateLayoutGrids: value => value as never,
    })

    // Reading a paint style via gridStyleRead returns null instead of throwing.
    expect(handleGridStyleHostOp('gridStyleRead', makeHost({ id: 'paint-1' }))).toEqual({
      handled: true,
      value: null,
    })

    // gridStylePatch calls ensureRoom().
    handleGridStyleHostOp('gridStylePatch', makeHost({ id: 'grid-1', name: 'Updated Grid' }))
    expect(ensureRoomCalls).toBe(1)

    // gridStyleDelete calls ensureRoom() and clears nodeGridStyles referencing 'grid-1'.
    handleGridStyleHostOp('gridStyleDelete', makeHost({ id: 'grid-1' }))
    expect(ensureRoomCalls).toBe(2)
    expect(store.nodeGridStyles).toBeUndefined()
    expect(dirtyCalls).toBeGreaterThanOrEqual(1)
  })
})

describe('Issue #8146 (R82-G5): Render Kernel', () => {
  it('tile-scheduler.ts bounds tileFrameBudgetMs, recovers after transient submit failure, and skips zoom=0 tiles', async () => {
    expect(tileFrameTimeBudgetMs({ tileFrameBudgetMs: 999_999 })).toBe(MAX_TILE_FRAME_BUDGET_MS)
    expect(tileFrameTimeBudgetMs({ tileFrameBudgetMs: Number.NaN })).toBe(16)
    expect(tileFrameTimeBudgetMs({ tileFrameBudgetMs: -10 })).toBe(16)

    const viewport = { x: 0, y: 0, width: 512, height: 512 }
    const badZoomTile: RasterTile = { key: 'bad', x: 0, y: 0, width: 514, height: 514, zoom: 0 }
    const goodTile: RasterTile = { key: 'good', x: 0, y: 0, width: 514, height: 514, zoom: 1 }
    expect(Number.isFinite(tileViewportDistance(badZoomTile, viewport))).toBe(true)
    expect(tileOverlapsViewport(badZoomTile, viewport)).toBe(false)
    const prioritized = prioritizeTileFill([badZoomTile, goodTile], viewport)
    expect(prioritized.onScreen.map(t => t.key)).toEqual(['good'])
    expect(prioritized.offScreen).toEqual([])

    let attempts = 0
    const submitted: string[] = []
    const scheduler = new TileFillScheduler({
      viewport,
      budget: { now: () => 0 },
      submit: batch => {
        attempts += 1
        if (attempts === 1) throw new Error('transient GPU failure')
        submitted.push(...batch.map(t => t.key))
      },
    })
    await expect(scheduler.fill([goodTile])).rejects.toThrow('transient GPU failure')
    await scheduler.fill([goodTile])
    expect(submitted).toEqual(['good'])
  })

  it('source-viewport-plan.ts rejects NaN coordinates, negative dpr, zoom=0 focus overflow, and Infinity density locks', () => {
    const tile: RasterTile & { gpuTile: number; used: number } = {
      key: 't1', x: 0, y: 0, width: 256, height: 256, zoom: 0.25, gutter: 0, gpuTile: 1, used: 1,
    }
    const prev = { view: { x: 0, y: 0, zoom: 1 }, width: 100, height: 100, dpr: 1, ids: [1], preview: false, interaction: false }
    const nextNan = { view: { x: Number.NaN, y: 0, zoom: 2 }, width: 100, height: 100, dpr: 1, ids: [1], preview: false, interaction: false }
    expect(improvesSourceZoom(prev, nextNan, { view: { x: 0, y: 0, zoom: 2 }, width: 100, height: 100 }, [tile])).toBe(false)

    expect(retainedZoomOut([tile], { x: 0, y: 0, zoom: 1 }, { width: 100, height: 100 }, -1)).toBeUndefined()

    const planner = new SourceViewportPlanner('figma', true)
    const focus = planner.focus({ x: 10, y: 20, zoom: 0 }, 800, 600)
    expect(Number.isFinite(focus.x)).toBe(true)
    expect(Number.isFinite(focus.y)).toBe(true)
    expect(planner.presentedDetail(Number.POSITIVE_INFINITY)).toBe(false)
    expect(planner.presentedDetail(100)).toBe(true)
  })

  it('preparation-channel.ts ignores null messages, retries failed capability probes, and requires expectedBaseReceipt for guardedPatch', async () => {
    const pair = new MessageChannel()
    const channel = new PreparationChannel(pair.port1)
    closers.push(() => { channel.close(); pair.port2.close() })

    // Null / non-object replies must not crash the message listener.
    pair.port2.postMessage(null)
    pair.port2.postMessage('not-an-object')
    await new Promise(resolve => setTimeout(resolve, 10))

    // Capabilities probe retries after transient failure.
    let probeCount = 0
    pair.port2.onmessage = event => {
      const { id, method } = event.data
      if (method === 'preparation_capabilities_v1') {
        probeCount += 1
        if (probeCount === 1) pair.port2.postMessage({ id, error: 'transient init jitter' })
        else pair.port2.postMessage({ id, value: { protocol: 1, emptyDeltaDerivation: true, guardedPatchReceiptV1: true } })
        return
      }
      if (method === 'load_document') {
        pair.port2.postMessage({
          id,
          stateReceipt: {
            protocol: 1, sessionGeneration: 's', canvasOwner: 'o', documentIncarnation: 'd',
            lane: 'canvas', synchronizedRevision: '1', resourceEpoch: '1', nonce: '1',
          },
        })
        return
      }
      pair.port2.postMessage({ id, error: 'PATCH_GUARD_SCHEMA' })
    }

    expect(await channel.supportsDerivation()).toBe(false)
    expect(await channel.supportsDerivation()).toBe(true)
    expect(probeCount).toBe(2)

    // Empty options object {} is NOT a guarded patch, so receipt clears on failure.
    await channel.request('canvas', 'load_document', ['doc'])
    expect(channel.currentReceipt('canvas')).toBeDefined()
    await expect(channel.request('canvas', 'apply_document_patch_with_damage', ['patch', {}])).rejects.toThrow('PATCH_GUARD_SCHEMA')
    expect(channel.currentReceipt('canvas')).toBeUndefined()
  })

  it('coverage-stack.ts ignores zoom=0 tiles and bounds-checks coversIndices after reset()', () => {
    const vp = { x: 0, y: 0, width: 100, height: 100 }
    const cov = new PreparedCoverage()
    cov.append({ key: 'zero', x: -10, y: -10, width: 100, height: 100, zoom: 0 })
    expect(cov.size).toBe(0)
    expect(cov.covers(vp)).toBe(false)

    cov.append({ key: 'full', x: -1, y: -1, width: 102, height: 102, zoom: 1, gutter: 1 })
    expect(cov.covers(vp)).toBe(true)
    expect(cov.coversIndices([0], vp)).toBe(true)
    cov.reset()
    expect(cov.size).toBe(0)
    expect(cov.coversIndices([0], vp)).toBe(false)
    expect(cov.coversIndices([-1, 99], vp)).toBe(false)
  })

  it('scene-packet.ts does not pollute transport cache on invalid FGSC packets and validates curve lengths and v3 lane directory bounds', () => {
    // 24-byte truncated FGSC v1 header with non-zero metadataLength.
    const truncated = new Uint8Array(24)
    const view = new DataView(truncated.buffer)
    view.setUint32(0, 0x43534746, true) // FGSC
    view.setUint32(4, 1, true)
    view.setUint32(8, 128, true)
    expect(() => decodeScenePacket(truncated)).toThrow(/length/i)
    expect(scenePacketTransport(truncated)).toBeUndefined()

    // Truncated v3 packet with lane directory cut off.
    const truncatedV3 = new Uint8Array(28)
    const viewV3 = new DataView(truncatedV3.buffer)
    viewV3.setUint32(0, 0x43534746, true)
    viewV3.setUint32(4, 3, true)
    viewV3.setUint32(8, 0, true)
    viewV3.setUint32(12, 0, true)
    viewV3.setUint32(16, 0, true)
    viewV3.setUint32(20, 0, true)
    viewV3.setUint32(24, 10, true) // lane count = 10 requires 84 bytes, only 4 available
    expect(() => decodeScenePacket(truncatedV3)).toThrow(/lane/i)
    expect(scenePacketTransport(truncatedV3)).toBeUndefined()

    // NaN / non-safe-integer word counts must throw.
    const buf = new Uint8Array(16)
    expect(() => expandU16Curves(buf, 0, Number.NaN)).toThrow(/Truncated packed curves/)
    expect(() => expandPackedU16Curves(buf, 0, Number.NaN, [])).toThrow(/Truncated packed curves/)
  })
})

describe('Issue #8148 (R82-G7): Local Design AI & Offline App Export', () => {
  it('selection-ai-actions.ts handles regional locales like en-US and blocks hidden text layers consistently', () => {
    expect(selectionAiLabel('rewrite-text', 'en-US')).toBe('AI rewrite selected text')
    expect(selectionAiLocalBlockedMessage('rewrite-text', 'en-US')).toContain('AI rewrite selected text')
    expect(selectionAiModelSettingsLabel('en-US')).toBe('Configure model connection')

    const doc = blank('Hidden Text AI')
    const txt = node('text', 0, 0, 120, 30)
    txt.text = 'Hidden copy'
    txt.visible = false
    doc.nodes[txt.id] = txt
    doc.pages[0].children.push(txt.id)
    const ed = makeEditor(doc)
    ed.select([txt.id])

    const reason = selectionAiReason(ed, 'rewrite-text', 'en-US')
    expect(reason).toBe('Select at least one text layer with content')
    expect(selectionAiPrompt(ed, 'rewrite-text', undefined, 'en-US')).toContain('Rewrite the text')
  })

  it('design-system-extract.ts supports English output, keeps wide-gamut CSS color lowercase, skips opacity=0 fills and non-finite fontSize', () => {
    const doc = blank('Brand Deck')
    const p3Rect = node('rectangle', 0, 0, 120, 80)
    p3Rect.fills = [
      paint('color(display-p3 1 0 0)'),
      { ...paint('#00ff00'), opacity: 0 },
    ]
    const txt = node('text', 0, 100, 100, 30)
    txt.text = 'Title'
    txt.fills = []
    txt.fontSize = Number.POSITIVE_INFINITY
    doc.nodes[p3Rect.id] = p3Rect
    doc.nodes[txt.id] = txt
    doc.pages[0].children.push(p3Rect.id, txt.id)
    const ed = makeEditor(doc)

    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const extracted = extractDesignSystemFromCanvas(ed)
    expect(extracted.colors).toEqual([{ hex: 'color(display-p3 1 0 0)', count: 1 }])
    expect(extracted.fontSizes).toEqual([])
    expect(extracted.knowledgeDoc.title).toBe('Brand Deck Design System Spec')
    expect(extracted.knowledgeDoc.content).toContain('# Brand Deck Design System Spec (Auto-extracted)')
    expect(/[\u4e00-\u9fff]/.test(extracted.knowledgeDoc.content)).toBe(false)
    expect(extracted.memoryItems.every(item => !/[\u4e00-\u9fff]/.test(item.content))).toBe(true)
  })

  it('import-layers.ts validates PNG IHDR length and max size, anchors negative-X pages, sanitizes names, and localizes English undo/notify', async () => {
    // Malformed IHDR chunk length=999 with huge dimensions 0x7fffffff.
    const forged = new Uint8Array(32)
    forged.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
    const dv = new DataView(forged.buffer)
    dv.setUint32(8, 999, false)
    forged.set([73, 72, 68, 82], 12) // IHDR
    dv.setUint32(16, 0x7fffffff, false)
    dv.setUint32(20, 0x7fffffff, false)
    const forgedUri = `data:image/png;base64,${Buffer.from(forged).toString('base64')}`
    await expect(pngImageDimensions(forgedUri)).rejects.toThrow()

    // Valid IHDR length=13, 1x1 succeeds.
    const validUri = validTinyPngDataUrl()
    expect(await pngImageDimensions(validUri)).toEqual({ width: 1, height: 1 })

    // All-negative-X page anchors relative to actual maxRight (-400 + 48 = -352).
    const doc = blank('Negative Anchor')
    const leftRect = node('rectangle', -500, 10, 100, 80)
    doc.nodes[leftRect.id] = leftRect
    doc.pages[0].children.push(leftRect.id)
    const ed = makeEditor(doc)
    expect(designAiAnchor(ed).x).toBe(-352)

    // Layer name sanitization & English localization.
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const notifySpy = vi.spyOn(ed, 'notify')
    const imported = await importDesignAiVariants(
      ed,
      [{
        width: 100,
        height: 100,
        layers: [{
          name: `Layer\u0000\u202E${'A'.repeat(2000)}`,
          zIndex: 0,
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          imageWidth: 1,
          imageHeight: 1,
          uri: validUri,
        }],
      }],
      { x: 0, y: 0 },
      undefined,
      pngImageDimensions,
    )
    const frame = ed.state.doc.nodes[imported.frameId]
    const child = ed.state.doc.nodes[frame.children[0]]
    expect(child.name.length).toBeLessThanOrEqual(200)
    expect(child.name).not.toContain('\u0000')
    expect(child.name).not.toContain('\u202E')
    expect(frame.name).toBe('AI Design')
    expect(/[\u4e00-\u9fff]/.test(ed.undoLabel ?? '')).toBe(false)
    expect(notifySpy).toHaveBeenCalled()
    expect(/[\u4e00-\u9fff]/.test(String(notifySpy.mock.calls[0]?.[0] ?? ''))).toBe(false)
  })

  it('local-visual-search.ts excludes hidden sublayers, zero-opacity fills, internalOnly pages, normalizes en-US, and honors limit=0', () => {
    const doc = blank('Visual Search R82')
    const comp = node('frame', 0, 0, 120, 60)
    comp.name = 'PrimaryCard'
    comp.component = { variants: {}, properties: {} }
    comp.fills = [{ ...paint('#ff0000'), opacity: 0 }]
    const hiddenText = node('text', 0, 0, 100, 20)
    hiddenText.text = 'HiddenSecretKeyword'
    hiddenText.visible = false
    comp.children = [hiddenText.id]
    doc.nodes[comp.id] = comp
    doc.nodes[hiddenText.id] = hiddenText
    doc.pages[0].children.push(comp.id)

    const internalPageId = uid()
    const secretComp = node('frame', 0, 0, 120, 60)
    secretComp.name = 'InternalOnlySecretComponent'
    secretComp.component = { variants: {}, properties: {} }
    doc.nodes[secretComp.id] = secretComp
    doc.pages.push({
      id: internalPageId,
      name: 'Internal',
      children: [secretComp.id],
      background: '#ffffff',
      internalOnly: true,
    } as typeof doc.pages[number])

    const ed = makeEditor(doc)
    expect(searchLocalComponents(ed, 'HiddenSecretKeyword', 'en-US')).toEqual([])
    expect(searchLocalComponents(ed, 'InternalOnlySecretComponent', 'en-US')).toEqual([])
    const hits = searchLocalComponents(ed, 'PrimaryCard', 'en-US')
    expect(hits).toHaveLength(1)
    expect(hits[0].sourceName).toBe('Current document')
    expect(hits[0].colors).toEqual([])
    expect(searchLocalComponents(ed, 'PrimaryCard', 'en-US', 0)).toEqual([])
  })

  it('app-export.ts strips external textRuns links inside component instance overrides and emits OFFLINE_LINK_OMITTED', () => {
    const fixture = runnableAppFixture()
    const doc = fixture.document
    const pageId = doc.pages[0].id
    const home = doc.nodes[fixture.app.routes[0].nodeId]

    const master = node('frame', 0, 0, 160, 40)
    master.name = 'LinkMaster'
    master.component = { variants: {}, properties: {} }
    const label = node('text', 0, 0, 140, 24)
    label.name = 'Label'
    label.text = 'Read more'
    master.children = [label.id]
    doc.nodes[master.id] = master
    doc.nodes[label.id] = label
    doc.pages[0].children.push(master.id)
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, pageId, { x: 20, y: 20 }, home.id)
    const inst = doc.nodes[instId]
    const labelKey = doc.nodes[label.id].componentKey ?? label.id
    inst.instance = {
      componentId: master.id,
      propertyValues: {},
      overrides: {
        [labelKey]: {
          text: 'Click here',
          textRuns: [{ start: 0, end: 10, link: 'https://evil.example/phish' }],
        },
      },
    }

    const exported = exportRunnableApp(doc, { version: 1, app: fixture.app })
    expect(exported.html).not.toContain('https://evil.example/phish')
    expect(exported.warnings.some(w => w.code === 'OFFLINE_LINK_OMITTED' && w.nodeId === instId)).toBe(true)
  })
})
