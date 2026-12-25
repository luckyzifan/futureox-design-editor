// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, effect, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { scaleAnchor, scaleSubtreePatches, selectionScaleFrame } from './selection-scale'
import { createEditorDesignAutomation } from './automation/index'
import { openPlugin, parsePluginManifest } from './plugins/rich-host/index'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { installTestGlobals } from './test-dom'

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function tokenCardDoc() {
  const doc = blank('TokenCard #6648')
  doc.schemaVersion = 42
  const sys = (doc.designSystem = emptySystem())
  sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.tokens = 'Default'
  const numVar = (name: string, value: number) => ({ name, collection: 'tokens', kind: 'number' as const, values: { Default: value } })
  const colorVar = (name: string, value: string) => ({ name, collection: 'tokens', kind: 'color' as const, values: { Default: value } })
  sys.variables = {
    vWidth: numVar('Card/Width', 200),
    vHeight: numVar('Card/Height', 100),
    vRadius: numVar('Card/Radius', 12),
    vGap: numVar('Card/Gap', 16),
    vPad: numVar('Card/Padding', 20),
    vStrokeW: numVar('Card/StrokeWidth', 2),
    vShadowR: numVar('Card/ShadowRadius', 8),
    vMinW: numVar('Card/MinWidth', 100),
    vFontSize: numVar('Text/Size', 16),
    vLetterSpacing: numVar('Text/Tracking', 1),
    vLineHeightPx: numVar('Text/LineHeightPx', 24),
    vWeight: numVar('Text/Weight', 600),
    vOpacity: numVar('Card/Opacity', 0.9),
    vBg: colorVar('Card/Bg', '#ffffff'),
    vStrokeColor: colorVar('Card/Border', '#334455'),
    vShadowColor: colorVar('Card/Shadow', '#000000'),
    vVisible: { name: 'Card/Visible', collection: 'tokens', kind: 'boolean', values: { Default: true } },
    vLabelText: { name: 'Text/Label', collection: 'tokens', kind: 'string', values: { Default: 'Token Label' } },
  }

  const card = node('frame', 40, 270, 200, 100)
  card.name = 'TokenCard'
  card.radii = [12, 12, 12, 12]
  card.fills = [paint('#ffffff')]
  card.strokes = [{ ...stroke('#334455', 2) }]
  card.effects = [{ ...effect('shadow'), radius: 8, x: 0, y: 4, spread: 0, color: '#000000' }]
  card.layout = { ...defaultLayout(), mode: 'vertical', gap: 16, padding: [20, 20, 20, 20] }
  card.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', minWidth: 100 }
  card.bindings = {
    width: 'vWidth',
    height: 'vHeight',
    'radii.0': 'vRadius',
    'layout.gap': 'vGap',
    'layout.padding.0': 'vPad',
    'strokes.0.width': 'vStrokeW',
    'effects.0.radius': 'vShadowR',
    'sizing.minWidth': 'vMinW',
    'fills.0.color': 'vBg',
    'strokes.0.paint.color': 'vStrokeColor',
    'effects.0.color': 'vShadowColor',
    opacity: 'vOpacity',
    visible: 'vVisible',
  }

  const label = node('text', 20, 20, 160, 24)
  label.name = 'CardLabel'
  label.text = 'Token Label'
  label.fontSize = 16
  label.textStyle = {
    ...defaultTextStyle(),
    weight: 600,
    letterSpacing: 1,
    lineHeight: 1.5,
    lineHeightPixels: 24,
    lineHeightAuto: false,
  }
  label.bindings = {
    fontSize: 'vFontSize',
    'textStyle.letterSpacing': 'vLetterSpacing',
    'textStyle.lineHeight': 'vLineHeightPx',
    'textStyle.weight': 'vWeight',
    text: 'vLabelText',
  }

  card.children = [label.id]
  doc.nodes = { [card.id]: card, [label.id]: label }
  doc.pages[0].children = [card.id]
  return { doc, card, label }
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

test('#6648 defect 1: K scaleSelection unbinds scaled numeric variables, scales uniformly without snap-back, preserves non-scaled bindings, and restores on undo', () => {
  const { doc, card, label } = tokenCardDoc()
  const editor = makeEditor(doc)
  editor.select([card.id])
  const before = editor.state.doc

  expect(editor.scaleSelection(2, 4)).toBe(true)

  const scaledCard = editor.state.doc.nodes[card.id]
  const scaledLabel = editor.state.doc.nodes[label.id]

  // Geometry, radii, layout spacing/padding, strokes, effects, sizing, and text metrics all scale cleanly to 2x
  expect(scaledCard.width).toBe(400)
  expect(scaledCard.height).toBe(200)
  expect(scaledCard.transform[4]).toBe(-60)
  expect(scaledCard.transform[5]).toBe(220)
  expect(scaledCard.radii).toEqual([24, 24, 24, 24])
  expect(scaledCard.layout?.gap).toBe(32)
  expect(scaledCard.layout?.padding).toEqual([40, 40, 40, 40])
  expect(scaledCard.strokes[0].width).toBe(4)
  expect(scaledCard.effects[0].radius).toBe(16)
  expect(scaledCard.effects[0].y).toBe(8)
  expect(scaledCard.sizing?.minWidth).toBe(200)
  expect(scaledLabel.fontSize).toBe(32)
  expect(scaledLabel.textStyle?.letterSpacing).toBe(2)
  expect(scaledLabel.textStyle?.lineHeightPixels).toBe(48)

  // Scaled numeric paths are detached; non-scaled bindings stay intact
  expect(scaledCard.bindings).toEqual({
    'fills.0.color': 'vBg',
    'strokes.0.paint.color': 'vStrokeColor',
    'effects.0.color': 'vShadowColor',
    opacity: 'vOpacity',
    visible: 'vVisible',
  })
  expect(scaledLabel.bindings).toEqual({
    'textStyle.weight': 'vWeight',
    text: 'vLabelText',
  })

  // Undo restores 1x geometry and all numeric variable bindings atomically
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  editor.redo()
  expect(editor.state.doc.nodes[card.id].width).toBe(400)
  expect(editor.state.doc.nodes[card.id].bindings?.width).toBeUndefined()
  expect(editor.state.doc.nodes[card.id].bindings?.['fills.0.color']).toBe('vBg')
})

test('#6648 defect 1: cornerRadius, strokeWeights, effects glass/noise, layoutGrids, factor=1, automation, and plugin rescale', async () => {
  const doc = blank('Extra Bindings #6648')
  doc.schemaVersion = 42
  const sys = (doc.designSystem = emptySystem())
  sys.collections.t = { name: 'T', modes: ['M'], defaultMode: 'M' }
  sys.activeModes.t = 'M'
  const numVar = (name: string, value: number) => ({ name, collection: 't', kind: 'number' as const, values: { M: value } })
  sys.variables = {
    vCr: numVar('CR', 10),
    vSw: numVar('SW', 3),
    vNoiseSz: numVar('NoiseSize', 4),
    vNoiseDen: numVar('NoiseDensity', 0.5),
    vGridGutter: numVar('GridGutter', 12),
    vGridCount: numVar('GridCount', 6),
    vRatioLh: numVar('RatioLH', 1.4),
  }
  const box = node('frame', 0, 0, 100, 80)
  box.radii = [10, 10, 10, 10]
  box.strokes = [stroke('#000000', 2)]
  box.strokeWeights = [3, 2, 2, 2]
  box.effects = [{
    ...effect('noise'),
    radius: 0, x: 0, y: 0, spread: 0, amount: 0.5,
    noise: { mode: 'monotone', density: 0.5, noiseSize: [4, 4] },
  }]
  box.layoutGrids = [{ axis: 'column', count: 6, gutter: 12, margin: 16, color: '#ff0000', visible: true, opacity: 0.2 }]
  box.bindings = {
    cornerRadius: 'vCr',
    'strokeWeights.0': 'vSw',
    'effects.0.noise.noiseSize': 'vNoiseSz',
    'effects.0.noise.density': 'vNoiseDen',
    'layoutGrids.0.gutterSize': 'vGridGutter',
    'layoutGrids.0.count': 'vGridCount',
  }
  const text = node('text', 0, 0, 80, 20)
  text.text = 'Ratio'
  text.fontSize = 14
  text.textStyle = { ...defaultTextStyle(), lineHeight: 1.4 }
  text.bindings = { 'textStyle.lineHeight': 'vRatioLh' }
  box.children = [text.id]
  doc.nodes = { [box.id]: box, [text.id]: text }
  doc.pages[0].children = [box.id]

  // Factor 1 is a no-op and preserves all bindings
  const editor = makeEditor(doc)
  editor.select([box.id])
  expect(editor.scaleSelection(1, 4)).toBe(true)
  expect(editor.state.doc.nodes[box.id].bindings).toEqual(box.bindings)

  // Automation selection.scale unbinds scaled numeric paths and preserves dimensionless ones
  const api = createEditorDesignAutomation(editor)
  try {
    const res = api.execute({
      method: 'selection.scale',
      params: { ids: [box.id], factor: 2, anchor: 0 },
      expectedRevision: editor.state.version,
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
    })
    expect(res.ok, JSON.stringify(res)).toBe(true)
    const afterBox = editor.state.doc.nodes[box.id]
    const afterText = editor.state.doc.nodes[text.id]
    expect(afterBox.radii).toEqual([20, 20, 20, 20])
    expect(afterBox.strokeWeights).toEqual([6, 4, 4, 4])
    expect(afterBox.effects[0].noise?.noiseSize).toEqual([8, 8])
    expect(afterBox.layoutGrids?.[0].gutter).toBe(24)
    expect(afterBox.layoutGrids?.[0].count).toBe(6)
    expect(afterBox.bindings).toEqual({
      'effects.0.noise.density': 'vNoiseDen',
      'layoutGrids.0.count': 'vGridCount',
    })
    // Dimensionless ratio lineHeight stays bound
    expect(afterText.bindings).toEqual({ 'textStyle.lineHeight': 'vRatioLh' })
  } finally {
    api.dispose()
  }

  // Interactive canvas scaleSubtreePatches + editor.preview + commit path
  const dragEditor = makeEditor(tokenCardDoc().doc)
  const dragCardId = dragEditor.state.doc.pages[0].children[0]
  const frame = selectionScaleFrame(dragEditor.state.doc, dragEditor.state.page, [dragCardId])
  dragEditor.begin('等比缩放图层')
  const baked = scaleSubtreePatches(dragEditor.state.doc, [dragCardId], 2, scaleAnchor(frame, 4))
  dragEditor.preview(baked, undefined)
  dragEditor.commit()
  expect(dragEditor.state.doc.nodes[dragCardId].width).toBe(400)
  expect(dragEditor.state.doc.nodes[dragCardId].radii).toEqual([24, 24, 24, 24])
  expect(dragEditor.state.doc.nodes[dragCardId].bindings?.width).toBeUndefined()
  expect(dragEditor.state.doc.nodes[dragCardId].bindings?.['fills.0.color']).toBe('vBg')

  // Plugin rescale(2) on bound numeric node emits variable.unbind + node.update cleanly
  const pluginDoc = tokenCardDoc().doc
  const pluginCardId = pluginDoc.pages[0].children[0]
  const pluginEditor = makeEditor(pluginDoc)
  const messages: unknown[] = []
  const session = await openPlugin(pluginEditor, {
    manifest: parsePluginManifest({ name: 'Scale Bound', id: 'qa.scale.bound', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
    main: `
      const card = figma.getNodeById('${pluginCardId}')
      card.rescale(2)
      figma.ui.postMessage([card.width, card.height])
      figma.closePlugin()
    `,
    ui: null,
  }, { onPostMessage: value => messages.push(value) })
  session.close()
  expect(messages).toEqual([[400, 200]])
  expect(pluginEditor.state.doc.nodes[pluginCardId].width).toBe(400)
  expect(pluginEditor.state.doc.nodes[pluginCardId].height).toBe(200)
  expect(pluginEditor.state.doc.nodes[pluginCardId].bindings?.width).toBeUndefined()
  expect(pluginEditor.state.doc.nodes[pluginCardId].bindings?.['fills.0.color']).toBe('vBg')
})

test('#6648 defect 2: bound W/H auto-layout composite marks data-bound and stacks pill above sizing mode selector without overlap', async () => {
  const { doc, card } = tokenCardDoc()
  const editor = makeEditor(doc)
  editor.select([card.id])

  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })

  const widthComposite = host.querySelector<HTMLElement>('.figma-size-composite[data-size-axis="width"]')!
  const heightComposite = host.querySelector<HTMLElement>('.figma-size-composite[data-size-axis="height"]')!
  expect(widthComposite).not.toBeNull()
  expect(heightComposite).not.toBeNull()
  expect(widthComposite.getAttribute('data-bound')).toBe('true')
  expect(heightComposite.getAttribute('data-bound')).toBe('true')
  expect(widthComposite.querySelector('.property-variable-slot[data-bound="true"] .variable-capsule')).not.toBeNull()
  expect(widthComposite.querySelector('.figma-sizing-mode-field')).not.toBeNull()
  expect(heightComposite.querySelector('.property-variable-slot[data-bound="true"] .variable-capsule')).not.toBeNull()
  expect(heightComposite.querySelector('.figma-sizing-mode-field')).not.toBeNull()

  const css = readFileSync('src/styles.css', 'utf8')
  expect(css).toMatch(/\.figma-size-composite\[data-bound="true"\][\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/)
  expect(css).toMatch(/\.figma-size-composite\[data-bound="true"\]\s+\.menu-select-trigger[\s\S]*?width:\s*100%;\s*max-width:\s*none;/)
  expect(css).toMatch(/\.property-variable-bound\s*\{[^}]*overflow:\s*hidden;/)
})
