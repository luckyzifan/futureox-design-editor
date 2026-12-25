// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { DevInspector, formatDevTokenPath } from './DevInspector'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, effect, node } from './model'
import { emptySystem } from './design-system'
import { applyFigDocumentSemantics, figBindingAccepts, importFigVariableNodes } from './import-fig-document'
import { bindingKindsForProperty, bindingScopeNames, variableVisibleForBinding } from './variable-editing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const PATHS = [
  'effects.0.glass.depth',
  'effects.0.glass.splay',
  'effects.0.glass.refraction',
  'effects.0.glass.dispersion',
  'effects.0.glass.lightAngle',
  'effects.0.glass.lightIntensity',
  'effects.0.amount',
  'effects.0.opacity',
  'effects.0.noise.density',
  'effects.0.noise.noiseSize',
  'effects.0.texture.noiseSize',
] as const

function materialDoc() {
  const doc = blank('Material variables #5859')
  doc.schemaVersion = 39
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.variables.tint = { name: 'Tint', collection: 'theme', kind: 'color', scopes: ['EFFECT_COLOR'], values: { Light: '#ff0000' } }
  doc.designSystem.variables.depth = { name: 'Depth', collection: 'theme', kind: 'number', scopes: ['EFFECT_FLOAT'], values: { Light: 24 } }
  const glass = effect('glass')
  glass.glass = { depth: 20, refraction: 0.8, dispersion: 0.5, lightAngle: -45, lightIntensity: 0.8, splay: 0.25, tintColor: '#ff0000' }
  const noise = effect('noise')
  const texture = effect('texture')
  const shape = node('rectangle', 0, 0, 160, 120)
  shape.effects = [glass, noise, texture]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

test('#5859 Glass/Noise/Texture binding paths validate kinds and scopes', () => {
  expect(bindingKindsForProperty('effects.0.glass.tintColor')).toEqual(['color'])
  for (const path of PATHS) expect(bindingKindsForProperty(path)).toEqual(['number'])
  expect(bindingScopeNames('effects.0.glass.tintColor')).toEqual(['EFFECT_COLOR'])
  expect(bindingScopeNames('effects.0.glass.depth')).toEqual(['EFFECT_FLOAT'])
  expect(bindingScopeNames('effects.0.noise.density')).toEqual(['EFFECT_FLOAT'])
  expect(bindingScopeNames('effects.0.texture.noiseSize')).toEqual(['EFFECT_FLOAT'])
  expect(variableVisibleForBinding({ kind: 'color', scopes: ['EFFECT_COLOR'] }, 'effects.0.glass.tintColor')).toBe(true)
  expect(variableVisibleForBinding({ kind: 'number', scopes: ['EFFECT_FLOAT'] }, 'effects.0.noise.noiseSize')).toBe(true)
  expect(variableVisibleForBinding({ kind: 'number', scopes: ['OPACITY'] }, 'effects.0.glass.depth')).toBe(false)
  expect(formatDevTokenPath('effects.0.glass.depth', true)).toContain('depth')
  expect(formatDevTokenPath('effects.0.glass.depth', false)).toContain('深度')
  expect(formatDevTokenPath('effects.0.noise.noiseSize', true)).toContain('noise size')
  expect(formatDevTokenPath('effects.0.texture.noiseSize', false)).toContain('纹理尺寸')
  expect(() => bindingKindsForProperty('effects.0.glass.bevelSize')).toThrow(/Unsupported variable binding path/)
  expect(figBindingAccepts('effects.0.glass.tintColor', 'color')).toBe(true)
  expect(figBindingAccepts('effects.0.glass.depth', 'number')).toBe(true)
  expect(figBindingAccepts('effects.0.noise.noiseSize', 'number')).toBe(true)
  expect(figBindingAccepts('effects.0.texture.noiseSize', 'number')).toBe(true)
})

test('#5859 Inspector exposes binding slots for Glass, Noise and Texture parameters', async () => {
  const { doc, shape } = materialDoc()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  const trigger = host.querySelector<HTMLButtonElement>('.glass-settings-trigger')
  expect(trigger).not.toBeNull()
  vi.spyOn(trigger!, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 28, 28))
  await act(async () => { trigger!.click() })
  for (const path of [
    'effects.0.glass.depth',
    'effects.0.glass.splay',
    'effects.0.glass.refraction',
    'effects.0.glass.dispersion',
    'effects.0.glass.lightAngle',
    'effects.0.glass.lightIntensity',
    'effects.1.noise.density',
    'effects.1.noise.noiseSize',
    'effects.1.opacity',
    'effects.2.texture.noiseSize',
    'effects.2.radius',
    'effects.2.opacity',
  ]) {
    expect(host.querySelector(`[data-variable-path="${path}"]`), path).not.toBeNull()
  }
  const depthSlot = host.querySelector<HTMLElement>('[data-variable-path="effects.0.glass.depth"]')
  expect(depthSlot?.querySelector('button[aria-label="应用玻璃深度变量"]')).not.toBeNull()
})

test('#5859 TypeScript FIG semantics restores Glass/Noise/Texture effect bindings', () => {
  const { doc, shape } = materialDoc()
  doc.designSystem = emptySystem()
  const alias = (key: string) => ({ dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { assetRef: { key } } } })
  const records = new Map<string, Record<string, unknown>>([
    ['set', { type: 'VARIABLE_SET', name: 'Theme', key: 'theme', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
    ] }],
    ['vTint', { type: 'VARIABLE', name: 'Tint', key: 'tint', variableResolvedType: 'COLOR',
      variableSetID: { assetRef: { key: 'theme' } }, variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 1 } } } },
      ] } }],
    ['vDepth', { type: 'VARIABLE', name: 'Depth', key: 'depth', variableResolvedType: 'FLOAT',
      variableSetID: { assetRef: { key: 'theme' } }, variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 24 } } },
      ] } }],
    ['vOpacity', { type: 'VARIABLE', name: 'Opacity', key: 'opacity', variableResolvedType: 'FLOAT',
      variableSetID: { assetRef: { key: 'theme' } }, variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 50 } } },
      ] } }],
    [shape.id, { type: 'RECTANGLE', effects: [
      { type: 'GLASS', refractionRadiusVar: alias('depth'), tintColorVar: alias('tint') },
      { type: 'NOISE', densityVar: alias('depth'), noiseSizeVar: alias('depth'), opacityVar: alias('opacity') },
      { type: 'GRAIN', noiseSizeVar: alias('depth') },
    ] }],
  ])
  const ids = new Map([[shape.id, shape.id]])
  importFigVariableNodes(doc, records, ids)
  applyFigDocumentSemantics(doc, records, ids, () => '', {
    toPaint: () => undefined,
    effectsOf: () => [effect('glass'), effect('noise'), effect('texture')],
    strokesOf: () => [],
    fallbackName: 'Material FIG',
  }, { add() { return undefined } })
  expect(doc.nodes[shape.id].bindings).toMatchObject({
    'effects.0.glass.depth': 'vDepth',
    'effects.0.glass.tintColor': 'vTint',
    'effects.1.noise.density': 'vDepth',
    'effects.1.noise.noiseSize': 'vDepth',
    'effects.1.opacity': 'vOpacity',
    'effects.2.texture.noiseSize': 'vDepth',
  })
})

test('#5859 Sketch Inspector exposes Noise and Texture binding slots', async () => {
  const { doc, shape } = materialDoc()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  for (const path of [
    'effects.1.noise.density',
    'effects.1.noise.noiseSize',
    'effects.1.opacity',
    'effects.2.texture.noiseSize',
    'effects.2.radius',
    'effects.2.opacity',
  ]) {
    expect(host.querySelector(`[data-variable-path="${path}"]`), path).not.toBeNull()
  }
})

test('#5859 DevInspector shows Glass optical parameters and Noise/Texture parameters', async () => {
  const { doc, shape } = materialDoc()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<DevInspector editor={editor!} document={editor!.state.doc} page={editor!.state.page}
      selection={[shape.id]} locale="en" syntax="css" onSyntaxChange={() => {}} />)
  })
  const text = host.querySelector('dl')?.textContent ?? ''
  for (const expected of [
    'Glass', 'Frost', 'Depth', 'Refraction', 'Dispersion', 'Splay', 'Light angle', 'Light intensity', 'Tint',
    'Noise', 'Mode', 'Density', 'Noise size', 'Seed', 'Opacity', 'Noise color',
    'Texture', 'Radius', 'Texture size', 'Clip to shape', 'Style',
  ]) expect(text, expected).toContain(expected)
})
