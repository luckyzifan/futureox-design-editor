// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, effect, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { applyScaleNodePatch, prepareSelectionScaleBake, scaleAnchor, scaleSubtreePatches, selectionScaleFrame } from './selection-scale'
import { createEditorDesignAutomation } from './automation/index'
import { openPlugin, parsePluginManifest } from './plugins/rich-host/index'
import { interfacePreference } from './interface-preference'
import { installTestGlobals } from './test-dom'
import { applySketchLayerStyle, captureLayerStyle, keepSketchLayerStyleEdit, resetSketchLayerStyle, updateSketchLayerStyle } from './sketch-layer-style'
import { captureSharedContext, readSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { applySketchTextStyle, captureTextStyle, editSketchSharedStyle, resetSketchTextStyle } from './sketch-text-style'
import { assetLink, unlinkAsset } from './sketch-library-links'
import { styleSpecimen } from './sketch-shared-style'
import { copyAssets, removeAssets } from './sketch-asset-actions'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { canEditSketchPrototype, editSketchPrototype } from './sketch-prototype-menu'
import { setSketchNavigation } from './sketch-prototype-actions'
import { setSketchOverlay } from './sketch-overlay'
import { initialPrototype, prototypeEvent } from './prototype'
import { styleTextRange, wholeTextRunValues } from './text'
import { TextStylePanel } from './TextStylePanel'

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function attach(doc: DesignDocument, nodes: DesignNode[]) {
  for (const n of nodes) {
    doc.nodes[n.id] = n
    doc.pages[0].children.push(n.id)
  }
}

async function mountComponent(element: React.ReactElement) {
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
  }
  if (!root) root = createRoot(host)
  await act(async () => { root!.render(element) })
}

async function selectComboboxOption(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${label}"]`)
  if (!trigger) throw new Error(`Missing combobox: ${label}`)
  await act(async () => { trigger.click() })
  const list = document.getElementById(trigger.getAttribute('aria-controls') ?? '')
  if (!list) throw new Error(`Missing listbox for: ${label}`)
  const option = [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o => o.dataset.value === value)
  if (!option) throw new Error(`Missing option ${value} in ${label}`)
  await act(async () => { option.click() })
}

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  Element.prototype.scrollTo = () => {}
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#7041 Scale tool (K / Cmd+K) with shared styles and component instance bindings', () => {
  test('scales Sketch layer style, Figma effect style, stroke style, and text style without 1x snap-back in Figma and Sketch modes', () => {
    const buildDoc = () => {
      const doc = blank('Scale Shared Styles #7041')
      doc.schemaVersion = 38
      const sys = (doc.designSystem = emptySystem())

      const layerStyled = node('rectangle', 0, 0, 100, 60)
      layerStyled.name = 'LayerStyledRect'
      layerStyled.fills = [paint('#3b82f6')]
      layerStyled.strokes = [stroke('#111827', 4)]
      layerStyled.effects = [{ ...effect('shadow'), radius: 8, x: 2, y: 4, spread: 1, color: '#000000' }]
      layerStyled.radii = [6, 6, 6, 6]
      sys.styles.sketchLayer = captureLayerStyle(layerStyled, 'Card / Bordered', true)
      applySketchLayerStyle(layerStyled, 'sketchLayer', sys.styles.sketchLayer, doc)

      const pureFillStyled = node('rectangle', 140, 0, 100, 60)
      pureFillStyled.name = 'PureFillRect'
      pureFillStyled.fills = [paint('#10b981')]
      sys.styles.pureFill = { kind: 'paint', name: 'Brand / Green', value: [paint('#10b981')] }
      pureFillStyled.styleRefs = { fills: 'pureFill' }

      const effectStyled = node('rectangle', 280, 0, 100, 60)
      effectStyled.name = 'EffectStyledRect'
      effectStyled.fills = [paint('#f59e0b')]
      effectStyled.effects = [{ ...effect('shadow'), radius: 10, x: 0, y: 6, spread: 0, color: '#000000' }]
      sys.styles.cardShadow = { kind: 'effect', name: 'Elevation / M', value: effectStyled.effects }
      effectStyled.styleRefs = { effects: 'cardShadow' }

      const strokeStyled = node('rectangle', 420, 0, 100, 60)
      strokeStyled.name = 'StrokeStyledRect'
      strokeStyled.strokes = [stroke('#dc2626', 3)]
      sys.styles.borderStyle = { kind: 'paint', name: 'Stroke / 3px', value: [], strokes: [stroke('#dc2626', 3)] }
      strokeStyled.styleRefs = { strokes: 'borderStyle' }

      const paintOnlyStrokeStyled = node('rectangle', 560, 0, 100, 60)
      paintOnlyStrokeStyled.name = 'PaintOnlyStrokeRect'
      paintOnlyStrokeStyled.strokes = [stroke('#10b981', 3)]
      paintOnlyStrokeStyled.styleRefs = { strokes: 'pureFill' }

      const textStyled = node('text', 0, 100, 120, 30)
      textStyled.name = 'StyledHeading'
      textStyled.text = 'HELLO'
      textStyled.fontSize = 20
      textStyled.textStyle = { ...defaultTextStyle(), letterSpacing: 2, lineHeight: 1.4, lineHeightPixels: 28, lineHeightAuto: false }
      sys.styles.heading = {
        kind: 'text',
        name: 'Heading / M',
        value: { ...textStyled.textStyle, fontSize: 20, color: '#111827' },
      }
      textStyled.styleRefs = { textStyle: 'heading' }

      attach(doc, [layerStyled, pureFillStyled, effectStyled, strokeStyled, paintOnlyStrokeStyled, textStyled])
      return { doc, layerStyled, pureFillStyled, effectStyled, strokeStyled, paintOnlyStrokeStyled, textStyled }
    }

    // Figma mode: effect, stroke, and text styles detach; Sketch layer style sets override; pure color fill/stroke styles stay linked
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const figmaFixture = buildDoc()
    const figmaEditor = makeEditor(figmaFixture.doc)
    const allIds = [
      figmaFixture.layerStyled.id,
      figmaFixture.pureFillStyled.id,
      figmaFixture.effectStyled.id,
      figmaFixture.strokeStyled.id,
      figmaFixture.paintOnlyStrokeStyled.id,
      figmaFixture.textStyled.id,
    ]
    const beforeFigma = figmaEditor.state.doc
    figmaEditor.select(allIds)
    expect(figmaEditor.scaleSelection(2, 4)).toBe(true)

    const figLayer = figmaEditor.state.doc.nodes[figmaFixture.layerStyled.id]
    expect(figLayer.width).toBe(200)
    expect(figLayer.height).toBe(120)
    expect(figLayer.strokes[0].width).toBe(8)
    expect(figLayer.effects[0].radius).toBe(16)
    expect(figLayer.effects[0].x).toBe(4)
    expect(figLayer.effects[0].y).toBe(8)
    expect(figLayer.effects[0].spread).toBe(2)
    expect(figLayer.radii).toEqual([12, 12, 12, 12])
    expect(figLayer.styleRefs?.fills).toBe('sketchLayer')
    expect(figLayer.sketchLayerStyleOverridden).toBe(true)

    const figPureFill = figmaEditor.state.doc.nodes[figmaFixture.pureFillStyled.id]
    expect(figPureFill.width).toBe(200)
    expect(figPureFill.styleRefs?.fills).toBe('pureFill')
    expect(figPureFill.sketchLayerStyleOverridden).toBeUndefined()

    const figEffect = figmaEditor.state.doc.nodes[figmaFixture.effectStyled.id]
    expect(figEffect.width).toBe(200)
    expect(figEffect.effects[0].radius).toBe(20)
    expect(figEffect.effects[0].y).toBe(12)
    expect(figEffect.styleRefs).toBeUndefined()

    const figStroke = figmaEditor.state.doc.nodes[figmaFixture.strokeStyled.id]
    expect(figStroke.strokes[0].width).toBe(6)
    expect(figStroke.styleRefs).toBeUndefined()

    const figPaintStroke = figmaEditor.state.doc.nodes[figmaFixture.paintOnlyStrokeStyled.id]
    expect(figPaintStroke.strokes[0].width).toBe(6)
    expect(figPaintStroke.styleRefs?.strokes).toBe('pureFill')

    const figText = figmaEditor.state.doc.nodes[figmaFixture.textStyled.id]
    expect(figText.width).toBe(240)
    expect(figText.height).toBe(60)
    expect(figText.fontSize).toBe(40)
    expect(figText.textStyle?.letterSpacing).toBe(4)
    expect(figText.textStyle?.lineHeightPixels).toBe(56)
    expect(figText.styleRefs).toBeUndefined()
    expect(figText.sketchTextStyleOverridden).toBeUndefined()

    expect(validateDocument(figmaEditor.authoredDocument)).toBe(figmaEditor.authoredDocument)
    figmaEditor.undo()
    expect(figmaEditor.state.doc).toEqual(beforeFigma)

    // Sketch mode: preserves Sketch text style link with sketchTextStyleOverridden and allows Reset Overrides
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const sketchFixture = buildDoc()
    const sketchEditor = makeEditor(sketchFixture.doc)
    sketchEditor.select([sketchFixture.layerStyled.id, sketchFixture.textStyled.id])
    expect(sketchEditor.scaleSelection(2, 4)).toBe(true)

    const skLayer = sketchEditor.state.doc.nodes[sketchFixture.layerStyled.id]
    expect(skLayer.strokes[0].width).toBe(8)
    expect(skLayer.effects[0].radius).toBe(16)
    expect(skLayer.styleRefs?.fills).toBe('sketchLayer')
    expect(skLayer.sketchLayerStyleOverridden).toBe(true)

    const skText = sketchEditor.state.doc.nodes[sketchFixture.textStyled.id]
    expect(skText.fontSize).toBe(40)
    expect(skText.textStyle?.letterSpacing).toBe(4)
    expect(skText.textStyle?.lineHeightPixels).toBe(56)
    expect(skText.styleRefs?.textStyle).toBe('heading')
    expect(skText.sketchTextStyleOverridden).toBe(true)

    // Reset restores 1x style cleanly
    sketchEditor.select([sketchFixture.layerStyled.id])
    expect(resetSketchLayerStyle(sketchEditor)).toBe(true)
    expect(sketchEditor.state.doc.nodes[sketchFixture.layerStyled.id].strokes[0].width).toBe(4)
    expect(sketchEditor.state.doc.nodes[sketchFixture.layerStyled.id].sketchLayerStyleOverridden).toBeUndefined()

    sketchEditor.select([sketchFixture.textStyled.id])
    expect(resetSketchTextStyle(sketchEditor)).toBe(true)
    expect(sketchEditor.state.doc.nodes[sketchFixture.textStyled.id].fontSize).toBe(20)
    expect(sketchEditor.state.doc.nodes[sketchFixture.textStyled.id].sketchTextStyleOverridden).toBeUndefined()
  })

  test('component instance scaling clears inherited master variable bindings and scaled styleRefs while keeping non-scaled ones', () => {
    const doc = blank('Scale Instance Bindings & Styles #7041')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.tokens = 'Default'
    sys.variables = {
      vFont: { name: 'Size/Font', collection: 'tokens', kind: 'number', values: { Default: 16 } },
      vStroke: { name: 'Size/Stroke', collection: 'tokens', kind: 'number', values: { Default: 2 } },
      vRadius: { name: 'Size/Radius', collection: 'tokens', kind: 'number', values: { Default: 8 } },
      vWeight: { name: 'Text/Weight', collection: 'tokens', kind: 'number', values: { Default: 600 } },
      vColor: { name: 'Color/Accent', collection: 'tokens', kind: 'color', values: { Default: '#2563eb' } },
    }
    sys.styles.heading = {
      kind: 'text',
      name: 'Heading',
      value: { ...defaultTextStyle(), fontSize: 20, letterSpacing: 1, lineHeightPixels: 24, lineHeightAuto: false, color: '#111111' },
    }
    sys.styles.pureFill = { kind: 'paint', name: 'PureFill', value: [paint('#dbeafe')] }
    sys.styles.dropShadow = { kind: 'effect', name: 'DropShadow', value: [{ ...effect('shadow'), radius: 10, x: 0, y: 4, spread: 0, color: '#000000' }] }

    const master = node('frame', 0, 0, 160, 120)
    master.name = 'MasterCard'
    master.radii = [8, 8, 8, 8]
    master.bindings = { 'radii.0': 'vRadius', 'fills.0.color': 'vColor' }
    master.styleRefs = { effects: 'dropShadow' }

    const boundLabel = node('text', 10, 10, 120, 24)
    boundLabel.name = 'BoundLabel'
    boundLabel.text = 'Title'
    boundLabel.fontSize = 16
    boundLabel.bindings = { fontSize: 'vFont', 'textStyle.weight': 'vWeight' }

    const pureBoundBadge = node('rectangle', 10, 44, 60, 24)
    pureBoundBadge.name = 'PureBoundBadge'
    pureBoundBadge.strokes = [stroke('#111111', 2)]
    pureBoundBadge.radii = [8, 8, 8, 8]
    pureBoundBadge.bindings = { 'strokes.0.width': 'vStroke', 'radii.0': 'vRadius' }

    const styledLabel = node('text', 10, 76, 120, 28)
    styledLabel.name = 'StyledLabel'
    styledLabel.text = 'Styled'
    styledLabel.fontSize = 20
    styledLabel.styleRefs = { textStyle: 'heading' }

    const mixedStyledBox = node('rectangle', 80, 44, 60, 24)
    mixedStyledBox.name = 'MixedStyledBox'
    mixedStyledBox.styleRefs = { fills: 'pureFill', effects: 'dropShadow' }

    master.children = [boundLabel.id, pureBoundBadge.id, styledLabel.id, mixedStyledBox.id]
    for (const child of [boundLabel, pureBoundBadge, styledLabel, mixedStyledBox]) doc.nodes[child.id] = child
    master.component = { variants: {}, properties: {} }
    doc.nodes[master.id] = master
    doc.pages[0].children.push(master.id)
    stampKeys(doc, master.id)

    const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 0 })
    const editor = makeEditor(doc)
    const before = editor.state.doc

    // Scale instance 2x using prepareSelectionScaleBake + applyScaleNodePatch + editor.change
    const plan = prepareSelectionScaleBake(editor.state.doc, editor.state.page, [instanceId], 2, 4)
    editor.change('Scale instance 2x', draft => {
      for (const [id, patch] of Object.entries(plan.patches)) applyScaleNodePatch(draft.nodes[id], patch, draft)
    })

    const derived = (name: string) =>
      Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.name === name)!

    const instRoot = editor.state.doc.nodes[instanceId]
    expect(instRoot.width).toBe(320)
    expect(instRoot.radii).toEqual([16, 16, 16, 16])
    expect(instRoot.effects[0].radius).toBe(20)
    expect(instRoot.bindings).toEqual({ 'fills.0.color': 'vColor' })
    expect(instRoot.styleRefs).toBeUndefined()

    const dLabel = derived('BoundLabel')
    expect(dLabel.fontSize).toBe(32)
    expect(dLabel.bindings).toEqual({ 'textStyle.weight': 'vWeight' })

    const dBadge = derived('PureBoundBadge')
    expect(dBadge.strokes[0].width).toBe(4)
    expect(dBadge.radii).toEqual([16, 16, 16, 16])
    expect(dBadge.bindings).toBeUndefined()

    const dStyled = derived('StyledLabel')
    expect(dStyled.fontSize).toBe(40)
    expect(dStyled.textStyle?.letterSpacing).toBe(2)
    expect(dStyled.textStyle?.lineHeightPixels).toBe(48)
    expect(dStyled.styleRefs).toBeUndefined()

    const dMixed = derived('MixedStyledBox')
    expect(dMixed.effects[0].radius).toBe(20)
    expect(dMixed.effects[0].y).toBe(8)
    expect(dMixed.styleRefs).toEqual({ fills: 'pureFill' })

    // A second 2x scale (4x total) keeps master bindings/styleRefs cleared and accumulates cleanly
    editor.select([instanceId])
    expect(editor.scaleSelection(2, 4)).toBe(true)
    expect(derived('BoundLabel').fontSize).toBe(64)
    expect(derived('BoundLabel').bindings).toEqual({ 'textStyle.weight': 'vWeight' })
    expect(derived('PureBoundBadge').bindings).toBeUndefined()
    expect(derived('StyledLabel').fontSize).toBe(80)
    expect(derived('StyledLabel').styleRefs).toBeUndefined()

    // Undo restores completely
    editor.undo()
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('interactive preview/commit, automation selection.scale, and plugin rescale handle shared styles without snap-back or rejection', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Scale Channels #7041')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.effects = [{ ...effect('shadow'), radius: 10, x: 0, y: 6, spread: 0, color: '#000000' }]
    sys.styles.fx = { kind: 'effect', name: 'Shadow', value: rect.effects }
    rect.styleRefs = { effects: 'fx' }
    attach(doc, [rect])

    // Interactive canvas preview + commit
    const dragEditor = makeEditor(structuredClone(doc))
    const frame = selectionScaleFrame(dragEditor.state.doc, dragEditor.state.page, [rect.id])
    dragEditor.begin('等比缩放图层', [rect.id])
    const baked = scaleSubtreePatches(dragEditor.state.doc, [rect.id], 2, scaleAnchor(frame, 4))
    expect(dragEditor.preview(baked, undefined)).toBe(true)
    expect(dragEditor.state.doc.nodes[rect.id].effects[0].radius).toBe(20)
    expect(dragEditor.state.doc.nodes[rect.id].styleRefs).toBeUndefined()
    dragEditor.commit()
    expect(dragEditor.state.doc.nodes[rect.id].effects[0].radius).toBe(20)
    expect(dragEditor.state.doc.nodes[rect.id].styleRefs).toBeUndefined()

    // Automation selection.scale
    const autoEditor = makeEditor(structuredClone(doc))
    const api = createEditorDesignAutomation(autoEditor)
    try {
      const res = api.execute({
        method: 'selection.scale',
        params: { ids: [rect.id], factor: 2, anchor: 0 },
        expectedRevision: autoEditor.state.version,
        documentId: autoEditor.state.doc.id,
        session: autoEditor.sessionGeneration,
      })
      expect(res.ok, JSON.stringify(res)).toBe(true)
      expect(autoEditor.state.doc.nodes[rect.id].effects[0].radius).toBe(20)
      expect(autoEditor.state.doc.nodes[rect.id].styleRefs).toBeUndefined()
    } finally {
      api.dispose()
    }

    // Plugin API rescale
    const pluginEditor = makeEditor(structuredClone(doc))
    const session = await openPlugin(pluginEditor, {
      manifest: parsePluginManifest({
        id: 'com.test.rescale-styles-7041',
        name: 'Rescale Styles 7041',
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
      }),
      main: `
        const n = figma.getNodeById(${JSON.stringify(rect.id)});
        n.rescale(2);
        figma.closePlugin();
      `,
      ui: null,
    })
    try {
      expect(pluginEditor.state.doc.nodes[rect.id].width).toBe(200)
      expect(pluginEditor.state.doc.nodes[rect.id].effects[0].radius).toBe(20)
      expect(pluginEditor.state.doc.nodes[rect.id].styleRefs?.effects).toBeUndefined()
    } finally {
      session.close()
    }
  })
})

describe('#5839 Sketch shared styles: library text unlink+update, U+S simultaneous decoration, and layer contextSettings', () => {
  test('Arm 1: library text style Unlink and Update Style converts to local style, updates consumers, and works via UI button and menu command', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Library Text Style Unlink #5839')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.libraries.lib1 = { name: 'UI Kit', version: 1, digest: 'd1', componentIds: [], nodeMap: {} }
    const libStyleId = 'lib1/heading'
    sys.styles[libStyleId] = {
      kind: 'text',
      name: 'Heading',
      value: {
        ...defaultTextStyle(),
        fontSize: 20,
        weight: 400,
        letterSpacing: 0,
        color: '#111111',
        includeColor: true,
        includeAlignment: false,
      },
    }

    const source = node('text', 0, 0, 140, 30)
    source.name = 'EditedHeading'
    source.text = 'Updated'
    applySketchTextStyle(doc, source, libStyleId, sys.styles[libStyleId])
    // Apply local overrides (size, weight, color, underline)
    source.fontSize = 28
    source.textStyle = { ...defaultTextStyle(), ...source.textStyle, weight: 700, letterSpacing: 1.5 }
    source.fills = [paint('#e11d48')]
    styleTextRange(source, 0, source.text.length, { underline: true })
    source.sketchTextStyleOverridden = true

    const sibling = node('text', 0, 50, 140, 30)
    sibling.name = 'CleanSibling'
    sibling.text = 'Follow'
    applySketchTextStyle(doc, sibling, libStyleId, sys.styles[libStyleId])

    const overriddenSibling = node('text', 0, 100, 140, 30)
    overriddenSibling.name = 'OverriddenSibling'
    overriddenSibling.text = 'KeepLocal'
    applySketchTextStyle(doc, overriddenSibling, libStyleId, sys.styles[libStyleId])
    overriddenSibling.fontSize = 14
    overriddenSibling.sketchTextStyleOverridden = true

    attach(doc, [source, sibling, overriddenSibling])

    const editor = makeEditor(doc)
    editor.select([source.id])
    const before = editor.authoredDocument

    // Click the actual "Unlink and Update Style" button in SketchLayerStyle
    await mountComponent(<SketchLayerStyle editor={editor} node={editor.state.doc.nodes[source.id]} />)
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Unlink and Update Style'))
    expect(button).toBeDefined()
    expect(button!.disabled).toBe(false)
    await act(async () => { button!.click() })

    const after = editor.state.doc
    const newStyleId = after.nodes[source.id].styleRefs?.textStyle
    expect(newStyleId).toBeTruthy()
    expect(newStyleId).not.toBe(libStyleId)
    expect(assetLink(after, 'text', newStyleId!)).toBeUndefined()
    expect(after.nodes[source.id].sketchTextStyleOverridden).toBeUndefined()

    const createdStyle = after.designSystem?.styles[newStyleId!]
    expect(createdStyle?.kind).toBe('text')
    expect(createdStyle?.name).toBe('Heading')
    expect(createdStyle?.value).toMatchObject({
      fontSize: 28,
      weight: 700,
      letterSpacing: 1.5,
      color: '#e11d48',
      underline: true,
      includeAlignment: false,
    })

    // Non-overridden sibling is relinked AND inherits the updated typography
    const afterSibling = after.nodes[sibling.id]
    expect(afterSibling.styleRefs?.textStyle).toBe(newStyleId)
    expect(afterSibling.fontSize).toBe(28)
    expect(afterSibling.textStyle?.weight).toBe(700)
    expect(afterSibling.fills[0].color).toBe('#e11d48')
    expect(wholeTextRunValues(afterSibling, r => !!r?.underline).every(Boolean)).toBe(true)

    // Overridden sibling is relinked to the new local style while keeping its local override
    const afterOverridden = after.nodes[overriddenSibling.id]
    expect(afterOverridden.styleRefs?.textStyle).toBe(newStyleId)
    expect(afterOverridden.fontSize).toBe(14)
    expect(afterOverridden.sketchTextStyleOverridden).toBe(true)

    // Undo restores the library link; command path also works
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editSketchSharedStyle(editor, 'sketch-style-unlink-update')).toBe(true)
    const cmdStyleId = editor.state.doc.nodes[source.id].styleRefs?.textStyle
    expect(cmdStyleId).toBeTruthy()
    expect(cmdStyleId).not.toBe(libStyleId)
    expect(editor.state.doc.nodes[sibling.id].fontSize).toBe(28)
  })

  test('Arm 2b verification: TextStylePanel toggles Underline and Strikethrough independently without mutual exclusion', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Text Decoration U+S #5839')
    const txt = node('text', 0, 0, 120, 30)
    txt.text = 'Decorated'
    attach(doc, [txt])
    const editor = makeEditor(doc)
    editor.select([txt.id])

    const renderPanel = () => mountComponent(<TextStylePanel editor={editor} node={editor.state.doc.nodes[txt.id]} ids={[txt.id]} />)
    await renderPanel()
    const uBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="text-decoration-controls"] button[aria-label="Underline"]')!
    const sBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="text-decoration-controls"] button[aria-label="Strikethrough"]')!

    await act(async () => { uBtn().click() })
    await renderPanel()
    expect(wholeTextRunValues(editor.state.doc.nodes[txt.id], r => !!r?.underline).every(Boolean)).toBe(true)

    await act(async () => { sBtn().click() })
    await renderPanel()
    const afterBoth = editor.state.doc.nodes[txt.id]
    expect(wholeTextRunValues(afterBoth, r => !!r?.underline).every(Boolean)).toBe(true)
    expect(wholeTextRunValues(afterBoth, r => !!r?.strikethrough).every(Boolean)).toBe(true)
  })

  test('Arm 3: Sketch shared layer style captures, applies, tracks overrides, resets, updates, edits, specimens, duplicates, unlinks, and deletes contextSettings (opacity & blend)', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Layer Style ContextSettings #5839')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    sys.activeModes.c = 'M'
    sys.variables.vOp = { name: 'Opacity', collection: 'c', kind: 'number', values: { M: 0.9 } }

    const source = node('rectangle', 0, 0, 100, 80)
    source.name = 'SourceCard'
    source.fills = [paint('#3b82f6')]
    source.opacity = 0.65
    source.blend = 'multiply'

    const consumer = node('rectangle', 140, 0, 100, 80)
    consumer.name = 'ConsumerCard'
    consumer.fills = [paint('#ef4444')]
    consumer.opacity = 0.9
    consumer.blend = 'screen'
    consumer.bindings = { opacity: 'vOp' }

    const styleId = 'STYLE-CTX-1'
    sys.styles[styleId] = captureLayerStyle(source, 'Glass / Multiply')
    writeSharedStyleContext(doc, styleId, captureSharedContext(source))
    applySketchLayerStyle(source, styleId, sys.styles[styleId], doc)
    applySketchLayerStyle(consumer, styleId, sys.styles[styleId], doc)
    attach(doc, [source, consumer])

    expect(consumer.opacity).toBeCloseTo(0.65)
    expect(consumer.blend).toBe('multiply')
    expect(consumer.bindings?.opacity).toBeUndefined()

    // Specimen reflects opacity & blend
    const specimen = styleSpecimen(doc, styleId)
    expect(specimen.doc.nodes[specimen.id].opacity).toBeCloseTo(0.65)
    expect(specimen.doc.nodes[specimen.id].blend).toBe('multiply')

    const editor = makeEditor(doc)
    // Local opacity/blend edit marks sketchLayerStyleOverridden and Reset restores
    editor.select([source.id])
    editor.updateProperties([source.id], n => { n.opacity = 0.3; n.blend = 'overlay' }, 'Edit opacity/blend')
    expect(editor.state.doc.nodes[source.id].sketchLayerStyleOverridden).toBe(true)
    expect(editor.state.doc.nodes[source.id].opacity).toBeCloseTo(0.3)
    expect(editor.state.doc.nodes[source.id].blend).toBe('overlay')

    expect(resetSketchLayerStyle(editor)).toBe(true)
    expect(editor.state.doc.nodes[source.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(editor.state.doc.nodes[source.id].opacity).toBeCloseTo(0.65)
    expect(editor.state.doc.nodes[source.id].blend).toBe('multiply')

    // Update Style propagates new opacity/blend to non-overridden consumer
    editor.updateProperties([source.id], n => { n.opacity = 0.4; n.blend = 'darken' }, 'Change style opacity/blend')
    expect(updateSketchLayerStyle(editor)).toBe(true)
    expect(readSharedStyleContext(editor.state.doc, styleId)).toEqual({ opacity: 0.4, blend: 'darken' })
    expect(editor.state.doc.nodes[consumer.id].opacity).toBeCloseTo(0.4)
    expect(editor.state.doc.nodes[consumer.id].blend).toBe('darken')

    // SketchSharedStyleEditor exposes Opacity & Blend mode and edits propagate to consumers
    await mountComponent(<SketchSharedStyleEditor doc={editor.state.doc} id={styleId} editor={editor} en disabled={false} />)
    const contextSection = document.querySelector('[data-shared-style-section="context"]')
    expect(contextSection).not.toBeNull()
    await selectComboboxOption('Blend mode', 'screen')
    expect(readSharedStyleContext(editor.state.doc, styleId)?.blend).toBe('screen')
    expect(editor.state.doc.nodes[source.id].blend).toBe('screen')
    expect(editor.state.doc.nodes[consumer.id].blend).toBe('screen')

    // Duplicate & delete asset preserve/clean sharedStyleContext
    const asset = { id: styleId, name: 'Glass / Multiply', kind: 'layer' as const, group: [] }
    expect(copyAssets(editor, editor.authoredDocument, 'layer', [asset])).toBe(true)
    const clonedId = Object.keys(editor.authoredDocument.designSystem!.styles).find(k => k !== styleId)!
    expect(readSharedStyleContext(editor.authoredDocument, clonedId)).toEqual({ opacity: 0.4, blend: 'screen' })

    const clonedAsset = { id: clonedId, name: editor.authoredDocument.designSystem!.styles[clonedId].name, kind: 'layer' as const, group: [] }
    expect(removeAssets(editor, editor.authoredDocument, 'layer', [clonedAsset])).toBe(true)
    expect(readSharedStyleContext(editor.authoredDocument, clonedId)).toBeUndefined()

    // Library layer style unlink + update captures new opacity & blend
    const libDoc = blank('Lib Layer Unlink Context #5839')
    libDoc.schemaVersion = 38
    const lSys = (libDoc.designSystem = emptySystem())
    lSys.libraries.lib1 = { name: 'Lib', version: 1, digest: 'd1', componentIds: [], nodeMap: {} }
    const lStyleId = 'lib1/card'
    lSys.styles[lStyleId] = { kind: 'paint', name: 'Card', value: [paint('#3b82f6')], strokes: [], effects: [] }
    writeSharedStyleContext(libDoc, lStyleId, { opacity: 1, blend: 'normal' })
    const box = node('rectangle', 0, 0, 100, 60)
    applySketchLayerStyle(box, lStyleId, lSys.styles[lStyleId], libDoc)
    const peer = node('rectangle', 120, 0, 100, 60)
    applySketchLayerStyle(peer, lStyleId, lSys.styles[lStyleId], libDoc)
    attach(libDoc, [box, peer])
    const libEditor = makeEditor(libDoc)
    libEditor.updateProperties([box.id], n => { n.opacity = 0.5; n.blend = 'hard-light' }, 'Override opacity')
    const link = assetLink(libEditor.authoredDocument, 'layer', lStyleId)!
    const unlinkedId = unlinkAsset(libEditor, libEditor.authoredDocument, link, box.id)
    expect(unlinkedId).toBeTruthy()
    expect(readSharedStyleContext(libEditor.state.doc, unlinkedId!)).toEqual({ opacity: 0.5, blend: 'hard-light' })
    expect(libEditor.state.doc.nodes[peer.id].opacity).toBeCloseTo(0.5)
    expect(libEditor.state.doc.nodes[peer.id].blend).toBe('hard-light')
  })
})

describe('#5844 Sketch prototype overlay & back animations in Inspector, Menu, and Player', () => {
  test('Arm 1: SketchInteractionPanel reflects Dissolve default on overlay links, lets user edit Instant/Slide/Dissolve/Easing, and matches openSketchOverlay playback', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Overlay Animation #5844')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 640); home.name = 'Home'
    const btn = node('rectangle', 20, 40, 100, 40); btn.name = 'OpenOverlay'
    const overlay = node('frame', 400, 0, 200, 140); overlay.name = 'Sheet'
    home.children = [btn.id]
    doc.nodes = { [home.id]: home, [btn.id]: btn, [overlay.id]: overlay }
    doc.pages[0].children = [home.id, overlay.id]
    setSketchOverlay(doc, overlay.id, 0)
    setSketchNavigation(doc, [btn.id], overlay.id)

    const editor = makeEditor(doc)
    editor.select([btn.id])

    const renderPanel = () => mountComponent(
      <SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />,
    )
    await renderPanel()

    const animSelect = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Animation Type"]')!
    const durationInput = () => document.querySelector<HTMLInputElement>('[aria-label="Duration (ms)"]')!
    const easingSelect = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Easing"]')!

    // Default overlay action displays Dissolve (matching openSketchOverlay's 300ms dissolve), NOT Instant, and is editable
    expect(animSelect().disabled).toBe(false)
    expect(animSelect().dataset.value).toBe('dissolve')
    expect(durationInput().disabled).toBe(false)
    expect(easingSelect().disabled).toBe(false)

    // Default runtime playback matches Inspector: 300ms dissolve
    const defaultPlay = prototypeEvent(editor.state.doc, initialPrototype(editor.state.doc, home.id, undefined, true), btn.id, 'click')
    expect(defaultPlay.overlayPositions?.[0]?.motion).toMatchObject({ style: 'dissolve', duration: 300, easing: 'ease-out' })

    // Overlay animation dropdown excludes Smart Animate
    await act(async () => { animSelect().click() })
    const list = document.getElementById(animSelect().getAttribute('aria-controls') ?? '')!
    const optionValues = [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(o => o.dataset.value)
    expect(optionValues).not.toContain('smart')
    expect(optionValues).toEqual(expect.arrayContaining(['none', 'dissolve', 'slide-right', 'slide-left', 'slide-bottom', 'slide-top']))
    await act(async () => { animSelect().click() })

    // Change overlay animation to Slide from bottom + Ease In Out
    await selectComboboxOption('Animation Type', 'slide-bottom')
    await renderPanel()
    await selectComboboxOption('Easing', 'ease-in-out')
    await renderPanel()
    expect(editor.state.doc.prototype?.interactions[btn.id][0].actions[0]).toMatchObject({
      kind: 'overlay',
      target: overlay.id,
      transitionStyle: 'slide-bottom',
      easingCurve: 'ease-in-out',
    })
    const slidePlay = prototypeEvent(editor.state.doc, initialPrototype(editor.state.doc, home.id, undefined, true), btn.id, 'click')
    expect(slidePlay.overlayPositions?.[0]?.motion).toMatchObject({ style: 'slide-bottom', duration: 300, easing: 'ease-in-out' })

    // Change overlay animation to Instant: disables duration/easing and plays duration 0 none
    await selectComboboxOption('Animation Type', 'none')
    await renderPanel()
    expect(animSelect().dataset.value).toBe('none')
    expect(durationInput().disabled).toBe(true)
    expect(easingSelect().disabled).toBe(true)
    const instantPlay = prototypeEvent(editor.state.doc, initialPrototype(editor.state.doc, home.id, undefined, true), btn.id, 'click')
    expect(instantPlay.overlayPositions?.[0]?.motion).toMatchObject({ style: 'none', duration: 0 })
  })

  test('Arm 2: native Sketch Prototype > Interaction > Animation / Slide / Easing menus enable and edit overlay and back links', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Prototype Menu Overlay & Back #5844')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 640); home.name = 'Home'
    const openBtn = node('rectangle', 20, 40, 100, 40); openBtn.name = 'Open'
    const backBtn = node('rectangle', 20, 100, 100, 40); backBtn.name = 'Back'
    const overlay = node('frame', 400, 0, 200, 140); overlay.name = 'Sheet'
    home.children = [openBtn.id, backBtn.id]
    doc.nodes = { [home.id]: home, [openBtn.id]: openBtn, [backBtn.id]: backBtn, [overlay.id]: overlay }
    doc.pages[0].children = [home.id, overlay.id]
    setSketchOverlay(doc, overlay.id, 0)
    setSketchNavigation(doc, [openBtn.id], overlay.id)
    setSketchNavigation(doc, [backBtn.id], null)

    const editor = makeEditor(doc)

    // Overlay link menu admission & execution
    editor.select([openBtn.id])
    expect(canEditSketchPrototype(editor, 'sketch-animation-instant')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-animation-dissolve')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-slide-bottom')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-easing-in-out')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-animation-smart')).toBe(false)
    expect(canEditSketchPrototype(editor, 'sketch-preserve-scroll')).toBe(false)

    editSketchPrototype(editor, 'sketch-slide-bottom')
    editSketchPrototype(editor, 'sketch-easing-in-out')
    expect(editor.state.doc.prototype?.interactions[openBtn.id][0].actions[0]).toMatchObject({
      kind: 'overlay',
      target: overlay.id,
      transitionStyle: 'slide-bottom',
      durationMs: 300,
      easingCurve: 'ease-in-out',
    })
    editSketchPrototype(editor, 'sketch-animation-instant')
    expect(canEditSketchPrototype(editor, 'sketch-easing-in-out')).toBe(false)

    // Back link menu admission & execution
    editor.select([backBtn.id])
    expect(canEditSketchPrototype(editor, 'sketch-animation-instant')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-animation-dissolve')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-animation-smart')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-slide-left')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-easing-linear')).toBe(true)
    expect(canEditSketchPrototype(editor, 'sketch-preserve-scroll')).toBe(false)

    editSketchPrototype(editor, 'sketch-slide-left')
    editSketchPrototype(editor, 'sketch-easing-linear')
    expect(editor.state.doc.prototype?.interactions[backBtn.id][0].actions[0]).toMatchObject({
      kind: 'back',
      transitionStyle: 'slide-left',
      durationMs: 300,
      easingCurve: 'linear',
    })
    editSketchPrototype(editor, 'sketch-animation-smart')
    expect(editor.state.doc.prototype?.interactions[backBtn.id][0].actions[0]).toMatchObject({
      kind: 'back',
      transitionShouldSmartAnimate: true,
      durationMs: 300,
    })
  })
})
