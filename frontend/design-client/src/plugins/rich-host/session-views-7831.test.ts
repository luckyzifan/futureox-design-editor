import { describe, expect, test } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node, paint, stroke, type DesignDocument } from '../../model'
import { createSnapshotParentFinder } from './document-tree'
import { PluginApiError } from './errors'
import { createPluginLayoutTracker } from './plugin-draft-layout'
import { readPluginData } from './plugin-data'
import { createSessionViews } from './session-views'
import type { Command } from './session-compiler'

function makeViews(doc: DesignDocument, draftDoc?: DesignDocument) {
  const editor = new Editor(doc)
  const commands: Command[] = []
  const committedStrokePrefs = new Map()
  const activeDoc = () => draftDoc ?? editor.authoredDocument
  const context = {
    editor,
    options: { name: 'test-plugin', pluginId: 'test-plugin', uiHtml: null },
    commands,
    images: new Map(),
    imageUrls: new Map(),
    workingPreview: new Map(),
    committedStrokePrefs,
    committedHandleMirroring: new Map(),
    pendingExpanded: new Map(),
    draft: draftDoc ? { document: draftDoc } : null,
    laidOutDraft: draftDoc ?? null,
    pluginStore: readPluginData(activeDoc()),
    pluginStoreDirty: false,
    draftLayout: createPluginLayoutTracker(),
    findParentInDoc: createSnapshotParentFinder(),
    currentDoc: activeDoc,
    stagedView: () => ({
      document: activeDoc(),
      pageId: activeDoc().pages[0].id,
      selection: [],
    }),
    markCommandsDirty: () => {},
    ensureRoom: () => {},
    failIfReplaced: () => {},
    syncQueued: () => {},
    resolveDraftLayout: () => {},
    familyOf: () => 'Inter',
    textSegmentHelpers: () => ({} as any),
    loadPluginStore: () => {},
    requireFont: () => ({ fontId: 'inter', weight: 400, italic: false }),
  }
  const views = createSessionViews(context)
  return { views, commands, committedStrokePrefs, editor }
}

describe('#7831 plugins/rich-host/session-views.ts', () => {
  test('variableValue rejects invalid color strings and accepts valid colors', () => {
    const doc = blank('Variable color validation')
    const { views } = makeViews(doc)

    expect(() => views.variableValue('not-a-color', 'color')).toThrow(PluginApiError)
    expect(() => views.variableValue('#123', 'color')).toThrow(PluginApiError)
    expect(() => views.variableValue('rgb(1, 2, 3)', 'color')).toThrow(PluginApiError)
    expect(() => views.variableValue('', 'color')).toThrow(PluginApiError)

    expect(views.variableValue('#112233', 'color')).toBe('#112233')
    expect(views.variableValue('color(srgb 0.1 0.2 0.3 / 0.5)', 'color')).toBe('color(srgb 0.1 0.2 0.3 / 0.5)')
  })

  test('patchStyle rejects non-string name and handles textAlignVertical & textAutoResize', () => {
    const doc = blank('Patch style validation')
    doc.schemaVersion = 4
    const system = (doc.designSystem = emptySystem())
    system.styles.t1 = {
      name: 'Body',
      kind: 'text',
      value: defaultTextStyle(),
    }
    const { views, commands } = makeViews(doc)

    // Non-string body.name throws instead of being silently swallowed
    expect(() => views.patchStyle('t1', { name: 123 })).toThrow(PluginApiError)
    expect(() => views.patchStyle('t1', { name: null })).toThrow(PluginApiError)
    expect(commands).toHaveLength(0)

    // textAlignVertical and textAutoResize mutate the style value and emit styleUpdate
    views.patchStyle('t1', { textAlignVertical: 'CENTER', textAutoResize: 'WIDTH_AND_HEIGHT' })
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({
      type: 'styleUpdate',
      id: 't1',
      value: expect.objectContaining({ verticalAlign: 'center', wrap: false }),
    })

    // Invalid enum values throw explicitly
    expect(() => views.patchStyle('t1', { textAlignVertical: 'MIDDLE' })).toThrow(PluginApiError)
    expect(() => views.patchStyle('t1', { textAutoResize: 'STRETCH' })).toThrow(PluginApiError)
  })

  test('nodeView and styleView degrade gracefully on cyclic/dangling variable aliases and variableForConsumer wraps errors in PluginApiError', () => {
    const base = blank('Cyclic alias')
    const cyclicDoc = blank('Cyclic alias')
    cyclicDoc.schemaVersion = 4
    const system = (cyclicDoc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.v1 = { name: 'V1', collection: 'c1', kind: 'color', values: { Light: { alias: 'vCycle' } } }
    system.variables.vCycle = { name: 'VCycle', collection: 'c1', kind: 'color', values: { Light: { alias: 'v1' } } }
    system.variables.vDangling = { name: 'VDangling', collection: 'c1', kind: 'color', values: { Light: { alias: 'missing-var' } } }
    system.styles.s1 = {
      name: 'CyclicPaint',
      kind: 'paint',
      value: [paint('#224466')],
      bindings: { 'fills.0.color': 'v1' },
    }
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#112233')]
    rect.bindings = { 'fills.0.color': 'v1' }
    rect.styleRefs = { strokes: 's1' }
    cyclicDoc.nodes[rect.id] = rect
    cyclicDoc.pages[0].children = [rect.id]

    const { views } = makeViews(base, cyclicDoc)

    // Must not throw on cyclic alias
    const nv = views.nodeView(rect.id)
    expect(nv).not.toBeNull()
    expect(nv?.fills).toHaveLength(1)
    const sv = views.styleView('s1')
    expect(sv).not.toBeNull()
    expect(sv && 'paints' in sv ? sv.paints : []).toHaveLength(1)

    // Dangling alias also does not crash nodeView
    rect.bindings = { 'fills.0.color': 'vDangling' }
    expect(views.nodeView(rect.id)).not.toBeNull()

    // variableForConsumer throws structured PluginApiError instead of raw internal Error
    expect(() => views.variableForConsumer('v1', rect.id)).toThrow(PluginApiError)
    expect(() => views.variableForConsumer('vDangling', rect.id)).toThrow(PluginApiError)
  })

  test('nodeView filters non-finite dashPattern tokens and deduplicates boundVariables.fills/strokes per slot', () => {
    const doc = blank('Dash and bindings')
    doc.schemaVersion = 4
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.vColor = { name: 'Color', collection: 'c1', kind: 'color', values: { Light: '#ff0000' } }
    system.variables.vOpacity = { name: 'Opacity', collection: 'c1', kind: 'number', values: { Light: 0.5 } }
    system.variables.vStrokeColor = { name: 'StrokeColor', collection: 'c1', kind: 'color', values: { Light: '#0000ff' } }
    system.variables.vWidth = { name: 'Width', collection: 'c1', kind: 'number', values: { Light: 2 } }
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.strokes = []
    rect.fills = [paint('#ff0000')]
    rect.bindings = {
      'fills.0.opacity': 'vOpacity',
      'fills.0.color': 'vColor',
    }
    const stroked = node('rectangle', 120, 0, 100, 100)
    stroked.strokes = [stroke('#0000ff', 2)]
    stroked.bindings = {
      'strokes.0.width': 'vWidth',
      'strokes.0.paint.color': 'vStrokeColor',
    }
    doc.nodes[rect.id] = rect
    doc.nodes[stroked.id] = stroked
    doc.pages[0].children = [rect.id, stroked.id]

    const { views, committedStrokePrefs } = makeViews(doc)
    committedStrokePrefs.set(rect.id, { dash: '4px 4px', weight: 1, align: 'center', cap: 'butt', join: 'miter' })

    const nv = views.nodeView(rect.id)
    expect(nv).not.toBeNull()
    expect(nv?.dashPattern.some(Number.isNaN)).toBe(false)
    expect(nv?.dashPattern).toEqual([])
    expect(nv?.boundVariables.fills).toEqual([{ type: 'VARIABLE_ALIAS', id: 'vColor' }])

    const strokedView = views.nodeView(stroked.id)
    expect(strokedView).not.toBeNull()
    expect(strokedView?.boundVariables.strokes).toEqual([{ type: 'VARIABLE_ALIAS', id: 'vStrokeColor' }])

    // Mixed valid and unit tokens retain only finite non-negative numbers
    committedStrokePrefs.set(rect.id, { dash: '6 4px 2 -1 Infinity', weight: 1, align: 'center', cap: 'butt', join: 'miter' })
    expect(views.nodeView(rect.id)?.dashPattern).toEqual([6, 2])
  })
})
