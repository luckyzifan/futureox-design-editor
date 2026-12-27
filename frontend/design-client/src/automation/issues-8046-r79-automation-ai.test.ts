import { afterEach, describe, expect, it } from 'vitest'
import {
  getAgentDock,
  openAgentDock,
  requestAgentSettings,
  requestAgentTemplate,
  resetAgentDockForTests,
  subscribeAgentDock,
  subscribeAgentSettings,
} from '../design-ai/design-agent-dock'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import { cssLinearGradient, cssRadialGradient } from './css-gradient'
import { createEditorDesignAutomation } from './index'
import { nodePatchSchema } from './node-input-descriptors'
import { decodeSketchImportCopy, exportSketchDocument, importSketchDocument, sourceFontWarnings } from './sketch'
import { AutomationError } from './types'

const editors: Editor[] = []
afterEach(() => {
  resetAgentDockForTests()
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeRealSketchBase64() {
  const source = blank('Exported Sketch Fixture')
  const rect = node('rectangle', 10, 20, 80, 40)
  source.nodes = { [rect.id]: rect }
  source.pages[0].children = [rect.id]
  return exportSketchDocument(source).base64
}

describe('Issue #8046: CSS gradients, Sketch import, ImageAdjust schema, and AI agent dock', () => {
  it('cssLinearGradient and cssRadialGradient reject single-stop gradients (< 2 stops)', () => {
    const singleStop = [{ offset: 0, color: '#ff0000' }]
    expect(cssLinearGradient(100, 100, 180, undefined, singleStop)).toBeUndefined()
    expect(cssRadialGradient(singleStop)).toBeUndefined()
    expect(cssLinearGradient(100, 100, 180, undefined, [])).toBeUndefined()
    expect(cssRadialGradient([])).toBeUndefined()

    const twoStops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    expect(cssLinearGradient(100, 100, 180, undefined, twoStops)).toBe('linear-gradient(-90deg,#ff0000 0%,#0000ff 100%)')
    expect(cssRadialGradient(twoStops)).toBe('radial-gradient(ellipse closest-side at center,#ff0000 0%,#0000ff 100%)')
  })

  it('importSketchDocument defaults to the first editable user page when pages[0] is protected and rejects lone UTF-16 surrogates upfront', () => {
    const base64 = makeRealSketchBase64()

    // 1. pages[0] is protected internal page, pages[1] is editable user page.
    const doc = blank('Protected First Page')
    const protectedPageId = doc.pages[0].id
    const editablePageId = '33333333-3333-4333-8333-333333333333'
    doc.pages.push({ id: editablePageId, name: 'Editable Page', background: '#ffffff', children: [] })
    const system = emptySystem()
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [protectedPageId] },
    }
    doc.designSystem = system

    const ctx = { pageId: undefined as unknown as string, selection: [], createdIds: [] as string[] }
    const imported = importSketchDocument(doc, { base64 }, ctx)
    expect(imported.rootIds.length).toBeGreaterThan(0)
    expect(doc.pages[0].children).toEqual([])
    expect(doc.pages[1].children).toEqual(imported.rootIds)

    // 2. When ALL pages are protected, omitted pageId still fails closed with protected_page.
    const allProtected = blank('All Protected')
    const onlyPageId = allProtected.pages[0].id
    const allProtectedSys = emptySystem()
    allProtectedSys.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [onlyPageId] },
    }
    allProtected.designSystem = allProtectedSys
    try {
      importSketchDocument(allProtected, { base64 }, { pageId: undefined as unknown as string, selection: [], createdIds: [] })
      expect.unreachable('import must fail closed when all pages are protected')
    } catch (error) {
      expect(error).toBeInstanceOf(AutomationError)
      expect((error as AutomationError).code).toBe('protected_page')
    }

    // 3. Lone UTF-16 surrogate in params.name must fail upfront with structured AutomationError('invalid_params')
    //    even before base64 decoding.
    const before = structuredClone(doc)
    try {
      importSketchDocument(doc, { base64: 'not-even-decoded', name: 'Bad\uD800Name' }, { pageId: editablePageId, selection: [], createdIds: [] })
      expect.unreachable('lone surrogate name must throw AutomationError(invalid_params)')
    } catch (error) {
      expect(error).toBeInstanceOf(AutomationError)
      expect((error as AutomationError).code).toBe('invalid_params')
    }
    expect(doc).toEqual(before)

    // 4. Malformed sketchSourceFonts JSON in metadata must degrade safely without throwing SyntaxError,
    //    while still reporting valid font names from sibling metadata entries.
    const badMetaDoc = blank('Malformed Source Font Meta')
    const badMetaSys = emptySystem()
    badMetaSys.sketchContainers = {
      nodeMetadata: {
        badJson: { bindings: { sketchSourceFonts: '{not valid json' }, styleRefs: {} },
        nullJson: { bindings: { sketchSourceFonts: 'null' }, styleRefs: {} },
        badShapes: { bindings: { sketchSourceFonts: JSON.stringify({ style: 123, fallbacks: 'not-array', runs: 'not-obj' }) }, styleRefs: {} },
        validEntry: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'SFPro-Bold', fallbacks: ['Helvetica'] }) }, styleRefs: {} },
      },
    }
    badMetaDoc.designSystem = badMetaSys
    const fontNotices = sourceFontWarnings(badMetaDoc)
    expect(fontNotices).toHaveLength(1)
    expect(fontNotices[0].code).toBe('SKETCH_SOURCE_FONTS')
    expect(fontNotices[0].message).toContain('"Helvetica"')
    expect(fontNotices[0].message).toContain('"SFPro-Bold"')

    const textDoc = blank('Exported Text Archive')
    const txt = node('text', 0, 0, 120, 30)
    txt.text = 'Hello'
    textDoc.nodes = { [txt.id]: txt }
    textDoc.pages[0].children = [txt.id]
    const decoded = decodeSketchImportCopy(exportSketchDocument(textDoc).base64)
    expect(decoded.sourceFormat).toBe('sketch')
  })

  it('nodePatchSchema paint.adjust includes detail, vignette, and brightness and admits valid updates via automation', () => {
    const props = (nodePatchSchema as { properties: Record<string, any> }).properties
    const fillsSchema = props.fills
    const adjustProps = fillsSchema.items.properties.adjust.properties as Record<string, unknown>
    expect(adjustProps).toHaveProperty('detail')
    expect(adjustProps).toHaveProperty('vignette')
    expect(adjustProps).toHaveProperty('brightness')

    const doc = blank('ImageAdjust Automation')
    doc.schemaVersion = 13
    const rect = node('rectangle', 0, 0, 100, 100)
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    rect.fills = [{ ...paint('#000000', 'image'), image: png, fit: 'cover' }]
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]

    const editor = new Editor(doc)
    editors.push(editor)
    const api = createEditorDesignAutomation(editor)
    try {
      const response = api.execute({
        method: 'node.update',
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: editor.state.version,
        params: {
          ids: [rect.id],
          patch: {
            fills: [{
              ...paint('#000000', 'image'),
              image: png,
              fit: 'cover',
              adjust: {
                exposure: 0.1,
                contrast: 0.2,
                temperature: 0,
                tint: 0,
                highlights: 0,
                shadows: 0,
                color: 0,
                highlightShadowThreshold: 0.5,
                detail: 0.35,
                vignette: -0.25,
                brightness: 0.15,
              },
            }],
          },
        },
      })
      expect(response.ok, JSON.stringify(response)).toBe(true)
      const updated = editor.state.doc.nodes[rect.id].fills[0].adjust
      expect(updated?.detail).toBe(0.35)
      expect(updated?.vignette).toBe(-0.25)
      expect(updated?.brightness).toBe(0.15)
    } finally {
      api.dispose()
    }
  })

  it('openAgentDock increments focusSerial when already open and isolates listener exceptions across dock/settings/template subscriptions', () => {
    const seenDock: number[] = []
    const unsubBadDock = subscribeAgentDock(() => { throw new Error('bad dock listener') })
    const unsubGoodDock = subscribeAgentDock(() => { seenDock.push(getAgentDock().focusSerial) })

    const seenSettings: number[] = []
    const unsubBadSettings = subscribeAgentSettings(() => { throw new Error('bad settings listener') })
    const unsubGoodSettings = subscribeAgentSettings(() => { seenSettings.push(seenSettings.length + 1) })

    try {
      openAgentDock()
      const serial1 = getAgentDock().focusSerial
      expect(getAgentDock().open).toBe(true)
      expect(serial1).toBe(1)

      // Calling openAgentDock() again while already open must still increment focusSerial to re-focus the composer.
      openAgentDock()
      const serial2 = getAgentDock().focusSerial
      expect(serial2).toBe(2)
      expect(seenDock).toEqual([1, 2])

      // Throwing settings listener must not block subsequent settings listeners for either settings or templates.
      requestAgentSettings('models')
      requestAgentTemplate('Summarize this page')
      expect(seenSettings).toEqual([1, 2])
    } finally {
      unsubBadDock()
      unsubGoodDock()
      unsubBadSettings()
      unsubGoodSettings()
    }
  })
})
