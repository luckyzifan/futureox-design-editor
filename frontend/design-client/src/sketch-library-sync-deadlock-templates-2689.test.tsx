// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { initializePicking } from './kernel/picking'
import { emptySystem, installLibrary, uninstallLibrary, type LibraryPackage } from './design-system'
import { createMain, insertInstance } from './components'
import { blank, defaultTextStyle, node, paint, uid, validateDocument } from './model'
import { interfacePreference } from './interface-preference'
import { previewLibraryResources, replaceLibraryInstances } from './sketch-library-replacement'
import { assetLink, unlinkAsset } from './sketch-library-links'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import { SketchTemplateBrowser } from './SketchTemplateBrowser'
import { GraphicTemplatePanel } from './GraphicTemplatePanel'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

let dom: JSDOM | undefined
let root: Root | undefined
let editor: Editor | undefined

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
  })
})

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  dom?.window.close()
  dom = undefined
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

function buildLibraryDoc(opts: {
  id: string
  name: string
  textColor: string
  fontSize: number
  cornerRadius: number
  swatchColor: string
  includeIcon?: boolean
  iconId?: string
  cardId?: string
  cardTextKey?: string
  cardBgKey?: string
  styleTextId?: string
  styleLayerId?: string
  swatchVarId?: string
  collectionId?: string
}) {
  const doc = blank(opts.name)
  doc.id = opts.id
  doc.schemaVersion = 38
  const sys = emptySystem()
  const colId = opts.collectionId ?? 'SketchColors'
  sys.collections[colId] = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
  sys.activeModes[colId] = 'Light'
  const swatchId = opts.swatchVarId ?? 'swatch-primary'
  sys.variables[swatchId] = { name: 'Brand/Primary', collection: colId, kind: 'color', values: { Light: opts.swatchColor } }
  const textStyleId = opts.styleTextId ?? 'heading-style'
  sys.styles[textStyleId] = {
    kind: 'text',
    name: 'Heading',
    value: { ...defaultTextStyle(), fontSize: opts.fontSize, color: opts.textColor },
  }
  const layerStyleId = opts.styleLayerId ?? 'card-style'
  sys.styles[layerStyleId] = {
    kind: 'paint',
    name: 'CardSurface',
    value: [paint('#eeeeee')],
    sketchCorners: {
      enabled: true,
      radii: [opts.cornerRadius, opts.cornerRadius, opts.cornerRadius, opts.cornerRadius],
      style: 0,
      smoothing: 0,
      prefersConcentric: false,
    },
  }
  // Intentionally leave sketchContainers empty (no sharedStyleFidelity) to match #2689-1.
  sys.sketchContainers = {}
  doc.designSystem = sys

  const card = node('frame', 0, 0, 160, 80)
  if (opts.cardId) card.id = opts.cardId
  card.name = 'Card'
  card.component = { variants: {}, properties: {} }
  const cardBg = node('rectangle', 0, 0, 160, 80); cardBg.name = 'Bg'; cardBg.componentKey = opts.cardBgKey ?? 'bg-key'
  const cardText = node('text', 8, 8, 120, 24); cardText.name = 'Title'; cardText.text = 'Hello'; cardText.componentKey = opts.cardTextKey ?? 'title-key'
  card.children = [cardBg.id, cardText.id]
  doc.nodes[card.id] = card
  doc.nodes[cardBg.id] = cardBg
  doc.nodes[cardText.id] = cardText
  doc.pages[0].children = [card.id]

  if (opts.includeIcon !== false) {
    const icon = node('frame', 200, 0, 24, 24)
    if (opts.iconId) icon.id = opts.iconId
    icon.name = 'Icon'
    icon.component = { variants: {}, properties: {} }
    const glyph = node('ellipse', 2, 2, 20, 20); glyph.name = 'Glyph'; glyph.componentKey = 'glyph-key'
    icon.children = [glyph.id]
    doc.nodes[icon.id] = icon
    doc.nodes[glyph.id] = glyph
    doc.pages[0].children.push(icon.id)
  }

  return { doc, textStyleId, layerStyleId, swatchId, cardId: card.id, iconId: opts.iconId }
}

test('#2689-1: library update syncs text color, shared corners, and instance overrides even without sharedStyleFidelity', () => {
  const libId = uid()
  const cardId = uid()
  const v1 = buildLibraryDoc({
    id: libId, name: 'DesignLib', textColor: '#111111', fontSize: 16, cornerRadius: 4, swatchColor: '#112233', cardId,
  })
  const pkgV1: LibraryPackage = { format: 'forma-library', id: libId, name: 'DesignLib', version: 1, digest: 'v1', document: v1.doc }

  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkgV1)
  expect(consumer.designSystem?.sketchContainers?.sketchInstalledStyles).toBeDefined()

  const textStyleRef = `${libId}/${v1.textStyleId}`
  const layerStyleRef = `${libId}/${v1.layerStyleId}`

  // Direct consumer text & rect layers linked to library styles.
  const txt = node('text', 0, 0, 120, 24); txt.text = 'Heading'; txt.fontSize = 16; txt.fills = [paint('#111111')]
  txt.styleRefs = { textStyle: textStyleRef }
  const rect = node('rectangle', 0, 40, 100, 60); rect.radii = [4, 4, 4, 4]
  rect.styleRefs = { fills: layerStyleRef }
  consumer.nodes[txt.id] = txt
  consumer.nodes[rect.id] = rect
  consumer.pages[0].children.push(txt.id, rect.id)

  // Consumer instance with textStyle and layerStyle overrides.
  const localCardMaster = consumer.designSystem!.libraries[libId].nodeMap[cardId]
  const instId = insertInstance(consumer, localCardMaster, consumer.pages[0].id, { x: 200, y: 0 })
  consumer.nodes[instId].instance!.overrides = {
    'title-key': { styleRefs: { textStyle: textStyleRef }, fills: [paint('#111111')], fontSize: 16 },
    'bg-key': { styleRefs: { fills: layerStyleRef }, radii: [4, 4, 4, 4] },
  }

  editor = new Editor(consumer)

  // Upgrade library to v2 (32px, #ff0000, cornerRadius 18).
  const v2 = buildLibraryDoc({
    id: libId, name: 'DesignLib', textColor: '#ff0000', fontSize: 32, cornerRadius: 18, swatchColor: '#112233', cardId,
  })
  const pkgV2: LibraryPackage = { format: 'forma-library', id: libId, name: 'DesignLib', version: 2, digest: 'v2', document: v2.doc }
  expect(editor.change('Upgrade library', d => installLibrary(d, pkgV2)).status).toBe('committed')

  const updated = editor.authoredDocument
  expect(updated.nodes[txt.id].fills[0].color).toBe('#ff0000')
  expect(updated.nodes[txt.id].fontSize).toBe(32)
  expect(updated.nodes[rect.id].radii).toEqual([18, 18, 18, 18])

  // Instance overrides synced too!
  const titleOverride = updated.nodes[instId].instance!.overrides['title-key']
  expect((titleOverride.fills as { color: string }[])[0].color).toBe('#ff0000')
  expect(titleOverride.fontSize).toBe(32)
  const bgOverride = updated.nodes[instId].instance!.overrides['bg-key']
  expect(bgOverride.radii).toEqual([18, 18, 18, 18])
})

test('#2689-2: Replace Library includes instance overrides and breaks the uninstallLibrary deadlock', () => {
  const libAId = uid(), libBId = uid()
  const cardAId = uid(), cardBId = uid(), iconAId = uid(), iconBId = uid()
  const libA = buildLibraryDoc({
    id: libAId, name: 'LibA', textColor: '#111111', fontSize: 16, cornerRadius: 4, swatchColor: '#ff0000',
    cardId: cardAId, iconId: iconAId,
  })
  const libB = buildLibraryDoc({
    id: libBId, name: 'LibB', textColor: '#222222', fontSize: 18, cornerRadius: 8, swatchColor: '#00ff00',
    cardId: cardBId, iconId: iconBId,
  })

  const consumer = blank('DeadlockRepro')
  consumer.schemaVersion = 38
  installLibrary(consumer, { format: 'forma-library', id: libAId, name: 'LibA', version: 1, digest: 'a1', document: libA.doc })
  installLibrary(consumer, { format: 'forma-library', id: libBId, name: 'LibB', version: 1, digest: 'b1', document: libB.doc })

  const localCardB = consumer.designSystem!.libraries[libBId].nodeMap[cardBId]
  const localIconA = consumer.designSystem!.libraries[libAId].nodeMap[iconAId]
  const instBId = insertInstance(consumer, localCardB, consumer.pages[0].id, { x: 0, y: 0 })
  consumer.nodes[instBId].instance!.overrides = {
    'title-key': {
      styleRefs: { textStyle: `${libAId}/${libA.textStyleId}` },
      bindings: { 'fills.0.color': `${libAId}/${libA.swatchId}` },
      fills: [paint('#ff0000')],
      fontSize: 16,
    },
    'bg-key': {
      styleRefs: { fills: `${libAId}/${libA.layerStyleId}` },
      swapComponent: localIconA,
    },
  }

  editor = new Editor(consumer)
  // Before replacement, uninstallLibrary refuses because LibB's instance overrides reference LibA.
  expect(() => uninstallLibrary(structuredClone(editor!.authoredDocument), libAId)).toThrow('组件库仍被')

  const base = editor.authoredDocument
  const rows = previewLibraryResources(base, libAId, libBId, 'all')
  expect(rows.length).toBe(4)
  expect(rows.every(row => !!row.to && !row.problem)).toBe(true)

  expect(replaceLibraryInstances(editor, base, libAId, libBId, rows)).toBe(true)
  const after = editor.authoredDocument
  const titleOv = after.nodes[instBId].instance!.overrides['title-key']
  expect((titleOv.styleRefs as Record<string, string>).textStyle).toBe(`${libBId}/${libB.textStyleId}`)
  expect((titleOv.bindings as Record<string, string>)['fills.0.color']).toBe(`${libBId}/${libB.swatchId}`)
  const bgOv = after.nodes[instBId].instance!.overrides['bg-key']
  expect((bgOv.styleRefs as Record<string, string>).fills).toBe(`${libBId}/${libB.layerStyleId}`)
  expect(bgOv.swapComponent).toBe(after.designSystem!.libraries[libBId].nodeMap[iconBId])

  // Deadlock is broken: LibA now uninstalls cleanly!
  expect(editor.change('Uninstall LibA', d => { uninstallLibrary(d, libAId) }).status).toBe('committed')
  expect(editor.authoredDocument.designSystem?.libraries[libAId]).toBeUndefined()
})

test('#2689-3: master deletion retains referenced local component without corrupting validation or detaching instances; assetLink foreignSwatches & unlinkAsset defaultMode', () => {
  const libId = uid(), cardId = uid(), iconId = uid()
  const v1 = buildLibraryDoc({
    id: libId, name: 'IconLib', textColor: '#111111', fontSize: 16, cornerRadius: 4, swatchColor: '#334455',
    cardId, iconId, includeIcon: true,
  })
  const v2 = buildLibraryDoc({
    id: libId, name: 'IconLib', textColor: '#111111', fontSize: 16, cornerRadius: 4, swatchColor: '#334455',
    cardId, includeIcon: false,
  })

  const consumer = blank('MasterDeleteConsumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, { format: 'forma-library', id: libId, name: 'IconLib', version: 1, digest: 'v1', document: v1.doc })
  const localIconId = consumer.designSystem!.libraries[libId].nodeMap[iconId]

  // Consumer places an instance of Icon AND a local component whose instance-swap defaultValue is Icon.
  const iconInstId = insertInstance(consumer, localIconId, consumer.pages[0].id, { x: 0, y: 0 })
  const localRect = node('rectangle', 0, 0, 40, 40)
  consumer.nodes[localRect.id] = localRect
  consumer.pages[0].children.push(localRect.id)
  const localCompId = createMain(consumer, [localRect.id], consumer.pages[0].id, false)
  const nestedIconInst = insertInstance(consumer, localIconId, consumer.pages[0].id, { x: 4, y: 4 }, localCompId)
  consumer.nodes[nestedIconInst].componentKey = 'slot-icon'
  consumer.nodes[localCompId].component!.properties.iconProp = {
    kind: 'instance-swap',
    name: 'Icon',
    targetKey: 'slot-icon',
    defaultValue: localIconId,
  }

  // 1. Direct installLibrary + validateDocument passes without throwing invalid instance ref!
  const directClone = structuredClone(consumer)
  installLibrary(directClone, { format: 'forma-library', id: libId, name: 'IconLib', version: 2, digest: 'v2', document: v2.doc })
  expect(() => validateDocument(directClone)).not.toThrow()
  expect(directClone.nodes[localIconId]?.component).toBeDefined()
  expect(directClone.nodes[iconInstId]?.instance?.componentId).toBe(localIconId)

  // 2. Through Editor.change: instances stay linked (NOT silently detached) and instance-swap defaultValue stays intact!
  editor = new Editor(consumer)
  expect(editor.change('Upgrade v2', d => installLibrary(d, { format: 'forma-library', id: libId, name: 'IconLib', version: 2, digest: 'v2', document: v2.doc })).status).toBe('committed')
  expect(editor.authoredDocument.nodes[iconInstId].instance?.componentId).toBe(localIconId)
  expect(editor.authoredDocument.nodes[localCompId].component?.properties.iconProp?.defaultValue).toBe(localIconId)
  expect(editor.authoredDocument.nodes[localIconId]?.component).toBeDefined()

  // 3. assetLink finds embedded foreignSwatches AND unlinkAsset respects collection.defaultMode ('Light', not hardcoded 'Default').
  const foreignLibId = uid()
  const embeddedSwatchId = uid().toUpperCase()
  const swatchDoc = blank('Swatches')
  swatchDoc.schemaVersion = 38
  const sys = emptySystem()
  sys.collections.custom = { name: 'External', modes: ['Light'], defaultMode: 'Light' }
  sys.activeModes.custom = 'Light'
  sys.variables[embeddedSwatchId] = { name: 'Accent', collection: 'custom', kind: 'color', values: { Light: '#ee4488' } }
  sys.sketchContainers = {
    foreignSwatches: [{
      libraryID: foreignLibId.toUpperCase(),
      remoteSwatchID: uid().toUpperCase(),
      localSwatch: { do_objectID: embeddedSwatchId, name: 'Accent', value: {} },
    }],
  }
  swatchDoc.designSystem = sys
  const box = node('rectangle', 0, 0, 50, 50); box.fills = [paint('#ee4488')]; box.bindings = { 'fills.0.color': embeddedSwatchId }
  swatchDoc.nodes[box.id] = box
  swatchDoc.pages[0].children = [box.id]

  const link = assetLink(swatchDoc, 'color', embeddedSwatchId)
  expect(link).toBeDefined()
  expect(link!.library).toBe(foreignLibId.toLowerCase())

  editor.load(swatchDoc)
  const unlinkedId = unlinkAsset(editor, editor.authoredDocument, link!)
  expect(unlinkedId).toBeTruthy()
  expect(unlinkedId).not.toBe(embeddedSwatchId)
  expect(editor.authoredDocument.nodes[box.id].bindings?.['fills.0.color']).toBe(unlinkedId)
  expect(editor.authoredDocument.designSystem?.variables[unlinkedId!]?.values.Default).toBe('#ee4488')
})

test('#2689-4: placeSketchTemplate preserves rotation, avoids off-screen y=9999, clears child sketchTemplate, and browsers react live', async () => {
  const doc = blank('Templates')
  doc.schemaVersion = 38
  const existing = node('frame', 0, 0, 400, 300); existing.name = 'Existing'
  doc.nodes[existing.id] = existing
  doc.pages[0].children = [existing.id]

  // Hidden library page holding a 90-degree rotated template at y=9999 with a nested frame child that also has sketchTemplate:true.
  const libDoc = blank('TemplateLib')
  libDoc.schemaVersion = 38
  const tpl = node('frame', 0, 0, 100, 50); tpl.name = 'RotatedCard'; tpl.sketchTemplate = true
  tpl.transform = [0, 1, -1, 0, 500, 9999]
  const tplChild = node('frame', 4, 4, 20, 20); tplChild.name = 'Inner'; tplChild.sketchTemplate = true
  tpl.children = [tplChild.id]
  libDoc.nodes = { [tpl.id]: tpl, [tplChild.id]: tplChild }
  libDoc.pages[0].children = [tpl.id]

  editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(
    <>
      <SketchTemplateBrowser editor={editor!} graphic={false}><div>Default</div></SketchTemplateBrowser>
      <GraphicTemplatePanel editor={editor!} />
    </>,
  ))
  expect(document.querySelector('.sketch-template-library button[role="combobox"]')).toBeNull()

  // Install library while panels are open: useSyncExternalStore updates the open panel live!
  await act(async () => {
    const res = editor!.change('Install TemplateLib', d => {
      installLibrary(d, { format: 'forma-library', id: libDoc.id, name: 'TemplateLib', version: 1, digest: 't1', document: libDoc })
    })
    expect(res.status).toBe('committed')
  })
  const selects = [...document.querySelectorAll<HTMLButtonElement>('.sketch-template-library button[role="combobox"]')]
  expect(selects.length).toBeGreaterThanOrEqual(1)
  await act(async () => selects[0].click())
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(item => item.textContent?.includes('TemplateLib'))
  expect(option).toBeTruthy()
  await act(async () => option!.click())
  expect(selects[0].textContent).toContain('TemplateLib')

  const beforeTemplates = sketchTemplates(editor.authoredDocument, false)
  const installedTpl = beforeTemplates.find(t => t.node.name === 'RotatedCard')!.node
  let placedId = ''
  await act(async () => { placedId = placeSketchTemplate(editor!, installedTpl.id)! })
  expect(placedId).toBeTruthy()
  const placed = editor.authoredDocument.nodes[placedId]
  // 90-degree rotation preserved!
  expect(placed.transform.slice(0, 4)).toEqual([0, 1, -1, 0])
  // On-screen aligned with existing frame at y=0 (NOT y=9999!), placed right of x=400 (+64 gap).
  expect(placed.transform[5]).toBe(0)
  // Visual left edge = tx - height = 514 - 50 = 464 (400 + 64).
  expect(placed.transform[4]).toBe(514)
  // Child sketchTemplate flag cleared so it does not pollute template browser with local templates!
  expect(placed.sketchTemplate).toBeUndefined()
  expect(editor.authoredDocument.nodes[placed.children[0]].sketchTemplate).toBeUndefined()
  const afterTemplates = sketchTemplates(editor.authoredDocument, false)
  expect(afterTemplates).toHaveLength(beforeTemplates.length)
  expect(afterTemplates.some(t => t.library === undefined)).toBe(false)
})
