// @vitest-environment jsdom
// Round-25b regressions for #7579 (SketchSharedStyleEditor, SketchLibrariesManager)
// and #7580 (ComponentPanel, AssetsPanel) against real Rust WASM Editor + mounted React.
// Real Editor/WASM/DOM contracts only; no real-GPU Electron acceptance is claimed.
import React, { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AssetsPanel } from './AssetsPanel'
import { ComponentPanel } from './ComponentPanel'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { componentDragSnapshot, endComponentDrag } from './component-drag'
import { originNode } from './component-fixtures'
import { cancelComponentPlacement, takeComponentPlacement } from './component-placement'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import { createGlassEffect } from './glass-effect-helpers'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, stroke, uid, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { registerSketchLibrary, resetSketchLibraryRegistry } from './sketch-library-registry'
import { captureLayerStyle } from './sketch-layer-style'
import { type Typography } from './sketch-shared-style'
import { installTestGlobals } from './test-dom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) {
    cancelComponentPlacement(editor)
    editor.dispose()
  }
  endComponentDrag()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactElement) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

async function commitInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function chooseSelect(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  await act(async () => { option!.click() })
}

function makeLibraryDoc(name: string, compName: string) {
  const doc = blank(name)
  doc.schemaVersion = 38
  const comp = node('frame', 0, 0, 120, 48)
  comp.name = compName
  comp.component = { variants: {}, properties: {} }
  comp.fills = [paint('#3b82f6')]
  const label = node('text', 8, 8, 100, 24)
  label.name = 'Label'
  label.text = compName
  label.fontSize = 14
  comp.children = [label.id]
  doc.nodes = { [comp.id]: comp, [label.id]: label }
  doc.pages[0].children = [comp.id]
  return { doc, comp }
}

function LiveSharedStyleEditor({ editor, styleId }: { editor: Editor; styleId: string }) {
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument, () => editor.authoredDocument)
  return (
    <PendingEditContext.Provider value={editor}>
      <SketchSharedStyleEditor doc={doc} id={styleId} editor={editor} en disabled={false} />
    </PendingEditContext.Provider>
  )
}

function LiveComponentPanel({ editor, nodeId }: { editor: Editor; nodeId: string }) {
  const state = useSyncExternalStore(editor.subscribe, () => editor.state, () => editor.state)
  const target = state.doc.nodes[nodeId]
  if (!target) return null
  return (
    <PendingEditContext.Provider value={editor}>
      <ComponentPanel editor={editor} node={target} ids={[nodeId]} />
    </PendingEditContext.Provider>
  )
}

describe('#7579 SketchSharedStyleEditor & SketchLibrariesManager', () => {
  test('glass effect Depth uses Sketch optical scale 0..100 <-> model 0..16 without 6.25x distortion', async () => {
    const doc = blank('Glass Depth Scale')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.name = 'Card'
    const glassFx = createGlassEffect('sketch')
    expect(glassFx.glass?.depth).toBe(8)
    rect.effects = [glassFx]
    const styleId = uid()
    doc.designSystem.styles[styleId] = captureLayerStyle(rect, 'Glass Card')
    rect.styleRefs = { fills: styleId }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)

    await render(<LiveSharedStyleEditor editor={editor} styleId={styleId} />)
    const depthInput = () => host.querySelector<HTMLInputElement>('input[aria-label="Depth"]')!
    expect(depthInput()).not.toBeNull()
    expect(depthInput().value).toBe('50')

    await commitInput(depthInput(), '100')
    expect(editor.authoredDocument.designSystem!.styles[styleId].effects?.[0]?.glass?.depth).toBe(16)
    expect(editor.authoredDocument.nodes[rect.id].effects[0]?.glass?.depth).toBe(16)
    expect(depthInput().value).toBe('100')

    await commitInput(depthInput(), '25')
    expect(editor.authoredDocument.designSystem!.styles[styleId].effects?.[0]?.glass?.depth).toBe(4)
    expect(editor.authoredDocument.nodes[rect.id].effects[0]?.glass?.depth).toBe(4)

    // Values above Sketch max 100 must be rejected instead of writing overflowing depth.
    await commitInput(depthInput(), '101')
    expect(editor.authoredDocument.designSystem!.styles[styleId].effects?.[0]?.glass?.depth).toBe(4)
  })

  test('changing text shared style fontSize recomputes fixed lineHeight ratio and preserves auto mode', async () => {
    const doc = blank('Text Style Ratio')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const fixedId = uid()
    doc.designSystem.styles[fixedId] = {
      name: 'Body Fixed',
      kind: 'text',
      value: {
        fontId: 'default',
        fontSize: 16,
        weight: 400,
        lineHeight: 1.5,
        lineHeightPixels: 24,
        lineHeightAuto: false,
        letterSpacing: 0,
        align: 'start',
        color: '#111111',
      },
    }
    const autoId = uid()
    doc.designSystem.styles[autoId] = {
      name: 'Body Auto',
      kind: 'text',
      value: {
        fontId: 'default',
        fontSize: 16,
        weight: 400,
        lineHeight: 1.35,
        lineHeightAuto: true,
        letterSpacing: 0,
        align: 'start',
        color: '#111111',
      },
    }
    const editor = makeEditor(doc)

    await render(<LiveSharedStyleEditor editor={editor} styleId={fixedId} />)
    const sizeInput = () => host.querySelector<HTMLInputElement>('input[aria-label="Font size"]')!
    await commitInput(sizeInput(), '32')
    const afterFixed = editor.authoredDocument.designSystem!.styles[fixedId].value as Typography
    expect(afterFixed.fontSize).toBe(32)
    expect(afterFixed.lineHeightPixels).toBe(24)
    expect(afterFixed.lineHeightAuto).toBe(false)
    expect(afterFixed.lineHeight).toBeCloseTo(0.75, 5)

    // Clamp upper bound (24 / 1 -> 10)
    await commitInput(sizeInput(), '1')
    expect((editor.authoredDocument.designSystem!.styles[fixedId].value as Typography).lineHeight).toBe(10)

    // Auto line height stays automatic without introducing a pixel ratio.
    await render(<LiveSharedStyleEditor editor={editor} styleId={autoId} />)
    await commitInput(sizeInput(), '32')
    const afterAuto = editor.authoredDocument.designSystem!.styles[autoId].value as Typography
    expect(afterAuto.fontSize).toBe(32)
    expect(afterAuto.lineHeightAuto).toBe(true)
    expect(afterAuto.lineHeight).toBe(1.35)
    expect(afterAuto.lineHeightPixels).toBeUndefined()
  })

  test('SketchLibrariesManager disables all document-mutating controls and blocks drop in readOnly mode', async () => {
    const libV1 = makeLibraryDoc('UI Kit', 'Primary Button')
    const pkgV1 = await publishLibrary(libV1.doc, 1, false)
    const libV2 = makeLibraryDoc('UI Kit', 'Primary Button v2')
    libV2.doc.id = libV1.doc.id
    const pkgV2 = await publishLibrary(libV2.doc, 2, false)
    registerSketchLibrary({
      id: pkgV2.id,
      name: pkgV2.name,
      version: pkgV2.version,
      digest: pkgV2.digest,
      package: pkgV2,
      enabled: true,
    })

    const consumer = blank('ReadOnly Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, pkgV1, false)
    const editor = makeEditor(consumer)
    editor.setMutationRestriction('Document is read-only', 'file-readonly')

    await render(<SketchLibrariesManager editor={editor} />)
    const addBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Add Library'))
    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="sketch-library-file-input"]')
    const enableCheckbox = host.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label*="UI Kit"]`)
    const updateBtn = host.querySelector<HTMLButtonElement>(`[data-testid="sketch-library-update-${pkgV1.id}"]`)
    const relocateBtn = host.querySelector<HTMLButtonElement>(`[data-testid="sketch-library-relocate-${pkgV1.id}"]`)
    const uninstallBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Uninstall Library'))

    expect(addBtn?.disabled).toBe(true)
    expect(fileInput?.disabled).toBe(true)
    expect(enableCheckbox?.disabled).toBe(true)
    expect(updateBtn?.disabled).toBe(true)
    expect(relocateBtn?.disabled).toBe(true)
    expect(uninstallBtn?.disabled).toBe(true)

    const manager = host.querySelector<HTMLElement>('[data-testid="sketch-libraries-manager"]')!
    const dragOver = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(dragOver, 'dataTransfer', { value: { types: ['Files'] } })
    await act(async () => { manager.dispatchEvent(dragOver) })
    expect(manager.dataset.dragActive).toBeUndefined()

    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: { files: [new File([JSON.stringify(pkgV2)], 'kit.fdlib', { type: 'application/json' })] },
    })
    await act(async () => { manager.dispatchEvent(drop) })
    expect(editor.authoredDocument.designSystem?.libraries[pkgV1.id]?.digest).toBe(pkgV1.digest)
  })

  test('uninstalling active library page skips page dividers (---) and other protected library pages', async () => {
    const libA = makeLibraryDoc('Alpha Kit', 'Alpha Button')
    const pkgA = await publishLibrary(libA.doc, 1, false)
    const libB = makeLibraryDoc('Beta Kit', 'Beta Button')
    const pkgB = await publishLibrary(libB.doc, 1, false)

    const consumer = blank('Divider Page Test')
    consumer.schemaVersion = 38
    const canvasPage = consumer.pages[0]
    canvasPage.name = 'Canvas 1'
    installLibrary(consumer, pkgB, false)
    installLibrary(consumer, pkgA, false)
    const libBPageId = consumer.designSystem!.libraries[pkgB.id].pageId!
    const libAPageId = consumer.designSystem!.libraries[pkgA.id].pageId!
    const dividerPage = { ...canvasPage, id: uid(), name: '---', children: [] as string[] }
    const libBPage = consumer.pages.find(p => p.id === libBPageId)!
    const libAPage = consumer.pages.find(p => p.id === libAPageId)!
    // Place divider first and second protected library page ahead of normal Canvas 1.
    consumer.pages = [dividerPage, libBPage, canvasPage, libAPage]

    const editor = makeEditor(consumer)
    expect(editor.switchPage(libAPageId)).toBe(true)
    expect(editor.state.page).toBe(libAPageId)

    await render(<SketchLibrariesManager editor={editor} />)
    const rowA = host.querySelector<HTMLElement>(`.sketch-library-row[data-library-id="${pkgA.id}"]`)!
    const uninstallBtn = [...rowA.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Uninstall Library'))!
    expect(uninstallBtn).toBeTruthy()
    await act(async () => { uninstallBtn.click() })

    expect(editor.authoredDocument.designSystem?.libraries[pkgA.id]).toBeUndefined()
    expect(editor.state.page).toBe(canvasPage.id)
    expect(editor.state.doc.pages.find(p => p.id === editor.state.page)?.name).toBe('Canvas 1')
  })
})

describe('#7580 ComponentPanel & AssetsPanel', () => {
  test('Sketch fontSize & tint overrides clear source variable bindings so detach keeps overridden values', async () => {
    const doc = blank('Detach Bindings')
    doc.schemaVersion = 43
    const system = doc.designSystem = emptySystem()
    const colId = 'col-tokens'
    system.collections[colId] = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes[colId] = 'Default'
    system.variables['var-font-size'] = {
      name: 'BodySize',
      kind: 'number',
      collection: colId,
      values: { Default: 15 },
    }
    system.variables['var-bg-color'] = {
      name: 'PrimaryBg',
      kind: 'color',
      collection: colId,
      values: { Default: '#1d4ed8' },
    }

    const master = node('frame', 0, 0, 200, 100)
    master.name = 'Card'
    master.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 200, 100)
    bg.name = 'Bg'
    bg.fills = [paint('#1d4ed8')]
    bg.bindings = { 'fills.0.color': 'var-bg-color' }
    const label = node('text', 12, 12, 160, 28)
    label.name = 'Label'
    label.text = 'Hello'
    label.fontSize = 15
    label.fills = [paint('#ffffff')]
    label.bindings = { fontSize: 'var-font-size' }
    master.children = [bg.id, label.id]
    doc.nodes = { [master.id]: master, [bg.id]: bg, [label.id]: label }
    doc.pages[0].children = [master.id]

    const editor = makeEditor(doc)
    const instId = editor.insertComponent(master.id)
    const labelClone = originNode(editor.state.doc, instId, label.id)
    const bgClone = originNode(editor.state.doc, instId, bg.id)

    await render(<LiveComponentPanel editor={editor} nodeId={instId} />)
    const fontSizeInput = host.querySelector<HTMLInputElement>(`[data-testid="sketch-override-font-size-${labelClone.id}"]`)!
    const tintInput = host.querySelector<HTMLInputElement>(`[data-testid="sketch-override-tint-${bgClone.id}"]`)!
    await commitInput(fontSizeInput, '28')
    await commitInput(tintInput, '#ef4444')

    const liveLabel = originNode(editor.state.doc, instId, label.id)
    const liveBg = originNode(editor.state.doc, instId, bg.id)
    expect(liveLabel.fontSize).toBe(28)
    expect(liveLabel.bindings?.fontSize).toBeUndefined()
    expect(liveBg.fills[0].color).toBe('#ef4444')
    expect(liveBg.bindings?.['fills.0.color']).toBeUndefined()

    // Detach via real Rust WASM — overridden fontSize & fill color must NOT snap back to variables.
    await act(async () => { editor.detachInstance(instId) })
    const detachedRoot = editor.state.doc.nodes[instId]
    expect(detachedRoot.instance).toBeUndefined()
    const detachedChildren = detachedRoot.children.map(id => editor.state.doc.nodes[id])
    const detachedLabel = detachedChildren.find(child => child.kind === 'text')!
    const detachedBg = detachedChildren.find(child => child.kind === 'rectangle')!
    expect(detachedLabel.fontSize).toBe(28)
    expect(detachedLabel.bindings?.fontSize).toBeUndefined()
    expect(detachedBg.fills[0].color).toBe('#ef4444')
    expect(detachedBg.bindings?.['fills.0.color']).toBeUndefined()
  })

  test('resetting Sketch instance layer style override back to Default clears strokes and effects', async () => {
    const doc = blank('Layer Style Reset')
    doc.schemaVersion = 43
    const system = doc.designSystem = emptySystem()
    const accentId = uid()
    const shadowFx = effect('shadow')
    shadowFx.radius = 12
    const redBorder = stroke('#ef4444', 3)
    const sample = node('rectangle', 0, 0, 80, 40)
    sample.fills = [paint('#fef2f2')]
    sample.strokes = [redBorder]
    sample.effects = [shadowFx]
    system.styles[accentId] = captureLayerStyle(sample, 'Accent Card')

    const master = node('frame', 0, 0, 160, 80)
    master.name = 'Tile'
    master.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 160, 80)
    bg.name = 'Bg'
    bg.fills = [paint('#ffffff')]
    bg.strokes = []
    bg.effects = []
    master.children = [bg.id]
    doc.nodes = { [master.id]: master, [bg.id]: bg }
    doc.pages[0].children = [master.id]

    const editor = makeEditor(doc)
    const instId = editor.insertComponent(master.id)
    await render(<LiveComponentPanel editor={editor} nodeId={instId} />)

    const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="Layer style override Bg"]')!
    await chooseSelect(trigger(), accentId)
    let bgClone = originNode(editor.state.doc, instId, bg.id)
    expect(bgClone.styleRefs?.fills).toBe(accentId)
    expect(bgClone.strokes).toHaveLength(1)
    expect(bgClone.effects).toHaveLength(1)

    await chooseSelect(trigger(), '')
    bgClone = originNode(editor.state.doc, instId, bg.id)
    expect(bgClone.styleRefs?.fills).toBeUndefined()
    expect(bgClone.strokes).toHaveLength(0)
    expect(bgClone.effects).toHaveLength(0)
  })

  test('SketchOverridesList renders only one Data button per data-eligible child without duplicates', async () => {
    const doc = blank('Single Data Button')
    doc.schemaVersion = 43
    const system = doc.designSystem = emptySystem()
    const colId = 'col-c'
    system.collections[colId] = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes[colId] = 'Default'
    system.variables['var-ink'] = { name: 'Ink', kind: 'color', collection: colId, values: { Default: '#111827' } }

    const master = node('frame', 0, 0, 180, 90)
    master.name = 'Badge'
    master.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 180, 90)
    bg.name = 'Bg'
    bg.fills = [paint('#f3f4f6')]
    const label = node('text', 12, 12, 120, 24)
    label.name = 'Label'
    label.text = 'Status'
    label.fontSize = 14
    label.fills = [paint('#111827')]
    master.children = [bg.id, label.id]
    doc.nodes = { [master.id]: master, [bg.id]: bg, [label.id]: label }
    doc.pages[0].children = [master.id]

    const editor = makeEditor(doc)
    const instId = editor.insertComponent(master.id)
    const labelClone = originNode(editor.state.doc, instId, label.id)
    const bgClone = originNode(editor.state.doc, instId, bg.id)

    await render(<LiveComponentPanel editor={editor} nodeId={instId} />)
    const labelDataBtns = host.querySelectorAll(`[data-testid="sketch-override-data-${labelClone.id}"]`)
    const bgDataBtns = host.querySelectorAll(`[data-testid="sketch-override-data-${bgClone.id}"]`)
    expect(labelDataBtns).toHaveLength(1)
    expect(bgDataBtns).toHaveLength(1)

    // Clicking the single Data button opens the targeted SketchDataDialog.
    await act(async () => { (labelDataBtns[0] as HTMLButtonElement).click() })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  test('ComponentPanel disables Create Instance and override/variant controls in readOnly and on protected library pages', async () => {
    const lib = makeLibraryDoc('External Kit', 'Ext Button')
    const pkg = await publishLibrary(lib.doc, 1, false)

    const doc = blank('ReadOnly ComponentPanel')
    doc.schemaVersion = 43
    installLibrary(doc, pkg, false)
    const libEntry = doc.designSystem!.libraries[pkg.id]
    const libPageId = libEntry.pageId!
    const libMasterId = Object.values(libEntry.nodeMap).find(id => doc.nodes[id]?.component)!

    const localMaster = node('frame', 0, 0, 140, 60)
    localMaster.name = 'Local Button'
    localMaster.component = { variants: {}, properties: {} }
    const localLabel = node('text', 8, 8, 100, 24)
    localLabel.name = 'Label'
    localLabel.text = 'Go'
    localLabel.fontSize = 16
    localMaster.children = [localLabel.id]
    doc.nodes[localMaster.id] = localMaster
    doc.nodes[localLabel.id] = localLabel
    doc.pages[0].children.push(localMaster.id)

    const editor = makeEditor(doc)
    const localInstId = editor.insertComponent(localMaster.id)
    const libInstId = editor.insertComponent(libMasterId)
    const localLabelClone = originNode(editor.state.doc, localInstId, localLabel.id)

    // Negative control: instance of an external library component on a normal editable page stays editable.
    await render(<LiveComponentPanel editor={editor} nodeId={libInstId} />)
    const libInstText = host.querySelector<HTMLInputElement>('input[aria-label^="Text override"]')!
    expect(libInstText.disabled).toBe(false)

    // Read-only mode disables Create Instance & Add Variant on master and all override controls on instance.
    editor.setMutationRestriction('Read-only document', 'file-readonly')
    await render(<LiveComponentPanel editor={editor} nodeId={localMaster.id} />)
    const createInstBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Create instance'))!
    const addVariantBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Add variant'))!
    expect(createInstBtn.disabled).toBe(true)
    expect(addVariantBtn.disabled).toBe(true)
    const nodeCountBefore = Object.keys(editor.state.doc.nodes).length
    await act(async () => { createInstBtn.click() })
    expect(Object.keys(editor.state.doc.nodes).length).toBe(nodeCountBefore)

    await render(<LiveComponentPanel editor={editor} nodeId={localInstId} />)
    expect(host.querySelector<HTMLInputElement>(`[data-testid="sketch-override-font-size-${localLabelClone.id}"]`)!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>(`[data-testid="sketch-override-data-${localLabelClone.id}"]`)!.disabled).toBe(true)

    // Protected library page (even when editor.readOnly is false) disables Create Instance & edits.
    editor.setMutationRestriction(undefined, 'file-readonly')
    await act(async () => { expect(editor.switchPage(libPageId)).toBe(true) })
    await render(<LiveComponentPanel editor={editor} nodeId={libMasterId} />)
    const libCreateInstBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Create instance'))!
    expect(libCreateInstBtn.disabled).toBe(true)
  })

  test('AssetsPanel blocks create, context mutations, placement arming, forced page switch, and library sync in readOnly & protected pages', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const ext = makeLibraryDoc('Shared Kit', 'Kit Card')
    const extPkg = await publishLibrary(ext.doc, 1, false)
    registerSketchLibrary({
      id: extPkg.id,
      name: extPkg.name,
      version: extPkg.version,
      digest: extPkg.digest,
      package: extPkg,
      enabled: true,
    })

    const doc = blank('Assets ReadOnly')
    doc.schemaVersion = 38
    const page1 = doc.pages[0]
    page1.name = 'Page 1'
    const page2 = { ...page1, id: uid(), name: 'Page 2', children: [] as string[] }
    doc.pages.push(page2)

    const comp = node('frame', 0, 0, 120, 48)
    comp.name = 'Hero Card'
    comp.component = { variants: {}, properties: {} }
    comp.fills = [paint('#ffffff')]
    const rect = node('rectangle', 20, 20, 80, 40)
    rect.name = 'SelectionBox'
    doc.nodes = { [comp.id]: comp, [rect.id]: rect }
    page1.children = [comp.id]
    page2.children = [rect.id]

    // Also install a separate library so we have a real protected page to test.
    const installedLib = makeLibraryDoc('Installed Kit', 'Installed Comp')
    const installedPkg = await publishLibrary(installedLib.doc, 1, false)
    installLibrary(doc, installedPkg, false)
    const protectedPageId = doc.designSystem!.libraries[installedPkg.id].pageId!

    const editor = makeEditor(doc)
    expect(editor.switchPage(page2.id)).toBe(true)
    editor.select([rect.id])
    editor.setMutationRestriction('Read-only document', 'file-readonly')

    await render(<PendingEditContext.Provider value={editor}><AssetsPanel editor={editor} /></PendingEditContext.Provider>)

    // 1. Create Component from Selection button is disabled in readOnly.
    const createBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Create component from selection'))!
    expect(createBtn.disabled).toBe(true)

    // 2. Context menu disables Insert Instance, Rename, Duplicate, Delete while keeping Go to Main Component enabled.
    const card = host.querySelector<HTMLButtonElement>('button.component-asset[aria-label="Hero Card"]')!
    expect(card.draggable).toBe(false)
    await act(async () => {
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
    })
    const insertItem = document.querySelector<HTMLButtonElement>('[data-menu-command="insert-instance"]')!
    const gotoItem = document.querySelector<HTMLButtonElement>('[data-menu-command="go-to-main-component"]')!
    const renameItem = document.querySelector<HTMLButtonElement>('[data-menu-command="rename-component"]')!
    const dupItem = document.querySelector<HTMLButtonElement>('[data-menu-command="duplicate-component"]')!
    const delItem = document.querySelector<HTMLButtonElement>('[data-menu-command="delete-component"]')!
    expect(insertItem.disabled).toBe(true)
    expect(gotoItem.disabled).toBe(false)
    expect(renameItem.disabled).toBe(true)
    expect(dupItem.disabled).toBe(true)
    expect(delItem.disabled).toBe(true)

    // 3. Even if handlers are invoked, place() never arms placement and duplicateAsset never switches off Page 2.
    await act(async () => { insertItem.click() })
    expect(takeComponentPlacement(editor)).toBeUndefined()
    await act(async () => { dupItem.click() })
    expect(editor.state.page).toBe(page2.id)

    // 4. Click & drag on local card and external library card do not insert, drag, or sync external library.
    const nodesBefore = Object.keys(editor.state.doc.nodes).length
    await act(async () => { card.click() })
    expect(Object.keys(editor.state.doc.nodes).length).toBe(nodesBefore)

    const libCard = host.querySelector<HTMLButtonElement>(`[data-library-id="${extPkg.id}"].component-asset`)!
    expect(libCard.draggable).toBe(false)
    const dragEvent = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(dragEvent, 'dataTransfer', { value: { setData: vi.fn(), effectAllowed: '' } })
    await act(async () => { libCard.dispatchEvent(dragEvent) })
    expect(componentDragSnapshot()).toBeNull()
    await act(async () => { libCard.click() })
    expect(editor.state.doc.designSystem?.libraries[extPkg.id]).toBeUndefined()

    // 5. Protected page (with readOnly cleared) also disables Create Component, context actions, and card drag/click.
    editor.setMutationRestriction(undefined, 'file-readonly')
    await act(async () => { expect(editor.switchPage(protectedPageId)).toBe(true) })
    await render(<PendingEditContext.Provider value={editor}><AssetsPanel editor={editor} /></PendingEditContext.Provider>)
    const protectedCreateBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Create component from selection'))!
    expect(protectedCreateBtn.disabled).toBe(true)
    const protectedCard = host.querySelector<HTMLButtonElement>('button.component-asset[aria-label="Hero Card"]')!
    expect(protectedCard.draggable).toBe(false)
    await act(async () => {
      protectedCard.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
    })
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="insert-instance"]')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="rename-component"]')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="duplicate-component"]')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="delete-component"]')!.disabled).toBe(true)
  })
})
