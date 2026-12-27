// @vitest-environment jsdom
// Focused regressions for #5880: Display P3 switches set compositingSpace,
// max radius copy CSS/Tailwind stay clamped, mixed smooth/cut corners can tune
// smoothing, and shared-style border edits preserve independent side weights.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { ColorPanel } from './ColorPanel'
import { ExportOwner } from './export-ownership'
import { SketchCornerControls } from './SketchCornerControls'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { emptySystem } from './design-system'
import { blank, node, paint, stroke } from './model'
import { sketchCssAttributes } from './automation/export'
import { generateDevCode } from './dev-codegen'
import * as exportMod from './export'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
let owner: ExportOwner | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  owner?.dispose()
  owner = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(element: React.ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(element))
}

async function commitInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function pickOption(trigger: HTMLButtonElement, listboxLabel: string, value: string) {
  expect(trigger.getAttribute('role')).toBe('combobox')
  await act(async () => trigger.click())
  const option = document.querySelector<HTMLButtonElement>(
    `[role="listbox"][aria-label="${listboxLabel}"] [role="option"][data-value="${value}"]`)
  expect(option, `${listboxLabel}:${value}`).not.toBeNull()
  await act(async () => option!.click())
}

test('Sketch page color-profile switch sets Display P3 compositingSpace and clears it back to sRGB', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('P3 switch')
  doc.schemaVersion = 3
  const rect = node('rectangle', 20, 20, 80, 60)
  rect.fills = [paint('#3366ff')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  await mount(<PendingEditContext.Provider value={editor}>
    <Inspector editor={editor} onOpenDocumentColors={() => {}} />
  </PendingEditContext.Provider>)
  const toggle = host!.querySelector<HTMLButtonElement>('[data-testid="sketch-document-color-profile-switch"]')!
  await act(async () => toggle.click())
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-assign"]')!.click()
  })
  expect(editor.state.doc.colorManagement).toMatchObject({
    documentSpace: 'display-p3', compositingSpace: 'display-p3',
  })
  await act(async () => toggle.click())
  const back = host!.querySelector<HTMLElement>('[data-testid="sketch-color-profile-switch-dialog"]')!
  await act(async () => {
    back.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-convert"]')!.click()
  })
  expect(editor.state.doc.colorManagement?.documentSpace).toBe('srgb')
  expect(editor.state.doc.colorManagement?.compositingSpace).toBeUndefined()
})

test('ColorPanel Assign/Convert sets Display P3 compositingSpace and 8-bit PNG follows P3 compositing', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('ColorPanel P3')
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  doc.colorManagement = { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
  editor = new Editor(doc)
  owner = new ExportOwner({ createObjectURL: () => 'blob:test', revokeObjectURL: () => {} })
  owner.activate(editor)
  await mount(<ColorPanel editor={editor} onClose={() => {}} exports={owner} />)
  const spaceSelect = document.body.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="默认颜色空间"]')!
  await pickOption(spaceSelect, '默认颜色空间', 'display-p3')
  // Sketch #8138 uses Assign/Convert radio sheet + Apply Color Mode button (Assign selected by default).
  await act(async () => {
    document.body.querySelector<HTMLButtonElement>('[data-testid="sketch-apply-color-mode"]')!.click()
  })
  expect(editor.state.doc.colorManagement).toMatchObject({
    documentSpace: 'display-p3', compositingSpace: 'display-p3',
  })
  await pickOption(spaceSelect, '默认颜色空间', 'srgb')
  await act(async () => {
    document.body.querySelector<HTMLInputElement>('.color-space-radio input[value="convert"]')!.click()
  })
  await act(async () => {
    document.body.querySelector<HTMLButtonElement>('[data-testid="sketch-apply-color-mode"]')!.click()
  })
  expect(editor.state.doc.colorManagement?.documentSpace).toBe('srgb')
  expect(editor.state.doc.colorManagement?.compositingSpace).toBeUndefined()

  await act(async () => {
    editor!.change('P3 for 8-bit export', draft => {
      draft.colorManagement = { ...draft.colorManagement!, documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    })
  })
  const spy = vi.spyOn(exportMod, 'exportImage').mockResolvedValue({
    name: 'out-p3@1x.png', blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]),
    backend: 'cpu', width: 10, height: 10, scale: 1,
  })
  const depth = document.body.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="导出色深"]')!
  await pickOption(depth, '导出色深', '8')
  await act(async () => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(item => item.textContent === '导出 8 位 PNG')!
    button.click()
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(spy).toHaveBeenCalledTimes(1)
  expect(spy.mock.calls[0][4]).toEqual({ space: 'display-p3', toneMap: 'clip', bitDepth: 8 })
})

test('mixed smooth and cut corners keep smoothing settings available while pure cut styles stay disabled', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Mixed smooth corners')
  const rect = node('rectangle', 8, 8, 48, 48)
  rect.radii = [16, 16, 16, 16]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.updateProperties([rect.id], target => {
    target.cornerStyles = ['angled', null, null, null]
    target.smoothing = 0.6
  }, 'Mixed smooth corners')
  function Harness() {
    const snap = useSyncExternalStore(editor!.subscribe, editor!.snapshot)
    return <SketchCornerControls node={snap.doc.nodes[rect.id]} unitScale={1}
      update={(fn, label) => { editor!.updateProperties([rect.id], fn, label) }} />
  }
  await mount(<PendingEditContext.Provider value={editor}><Harness /></PendingEditContext.Provider>)
  const button = host!.querySelector<HTMLButtonElement>('button[aria-label="Corner settings"]')!
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  const smoothing = host!.querySelector<HTMLInputElement>('input[aria-label="Corner smoothing %"]')!
  expect(smoothing).not.toBeNull()
  await commitInput(smoothing, '25')
  expect(editor.authoredDocument.nodes[rect.id].smoothing).toBeCloseTo(0.25, 5)
  expect(editor.authoredDocument.nodes[rect.id].cornerStyles).toEqual(['angled', null, null, null])

  await act(async () => {
    editor!.updateProperties([rect.id], target => {
      target.cornerStyles = ['angled', 'rounded', 'inside-square', 'inside-arc']
      target.smoothing = 0
    }, 'Pure cut corners')
  })
  expect(host!.querySelector<HTMLButtonElement>('button[aria-label="Corner settings"]')!.disabled).toBe(true)
})

test('max corner radius Copy CSS and Dev Mode Tailwind stay clamped and emit corner-shape', () => {
  const doc = blank('Radius clamp and corner-shape')
  doc.schemaVersion = 38
  const capsule = node('rectangle', 0, 0, 120, 40)
  capsule.radii = [1e7, 1e7, 1e7, 1e7]
  capsule.fills = [paint('#3366ff')]
  const cut = node('rectangle', 0, 60, 120, 40)
  cut.radii = [12, 12, 12, 12]
  cut.cornerStyles = ['angled', null, null, 'inside-square']
  cut.fills = [paint('#3366ff')]
  doc.nodes = { [capsule.id]: capsule, [cut.id]: cut }
  doc.pages[0].children = [capsule.id, cut.id]
  const copied = sketchCssAttributes(doc, doc.pages[0].id, [capsule.id]).text
  expect(copied).toContain('border-radius: 20px;')
  expect(copied).not.toContain('10000000')
  const tailwind = generateDevCode(doc, {
    pageId: doc.pages[0].id, nodeIds: [capsule.id, cut.id], platform: 'tailwind', unit: 'px',
  })
  expect(tailwind).toContain('rounded-full')
  expect(tailwind).toContain('[corner-shape:bevel_round_round_notch]')
  expect(tailwind).not.toContain('10000000')
  const css = generateDevCode(doc, {
    pageId: doc.pages[0].id, nodeIds: [cut.id], platform: 'css', unit: 'px',
  })
  expect(css).toContain('corner-shape:bevel round round notch')
})

test('shared-style border width edit preserves single-side weights and exposes independent side controls', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Shared border')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  const shape = node('rectangle', 0, 0, 100, 80)
  shape.fills = []
  shape.strokes = [{ ...stroke('#112233', 2), align: 'inside' }]
  const styleId = crypto.randomUUID()
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  doc.designSystem.styles[styleId] = {
    name: 'Card', kind: 'paint', value: [],
    strokes: structuredClone(shape.strokes),
  }
  shape.styleRefs = { fills: styleId }
  editor = new Editor(doc)
  function Harness() {
    useSyncExternalStore(fn => editor!.subscribe(fn), () => editor!.state)
    return <PendingEditContext.Provider value={editor!}>
      <SketchSharedStyleEditor doc={editor!.authoredDocument} id={styleId} editor={editor!} en disabled={false} />
    </PendingEditContext.Provider>
  }
  await mount(<Harness />)
  const sidePicker = () => host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Border 1 sides"]')!
  await pickOption(sidePicker(), 'Border 1 sides', 'top')
  expect(editor.authoredDocument.designSystem!.styles[styleId].strokes![0].sideWeights).toEqual([2, 0, 0, 0])
  expect(editor.authoredDocument.nodes[shape.id].strokes[0].sideWeights).toEqual([2, 0, 0, 0])
  expect(editor.authoredDocument.schemaVersion).toBe(38)

  const width = host!.querySelector<HTMLInputElement>('input[aria-label="Width"]')!
  expect(width).not.toBeNull()
  await commitInput(width, '7')
  expect(editor.authoredDocument.designSystem!.styles[styleId].strokes![0]).toMatchObject({
    width: 7, sideWeights: [7, 0, 0, 0],
  })
  expect(editor.authoredDocument.nodes[shape.id].strokes[0]).toMatchObject({
    width: 7, sideWeights: [7, 0, 0, 0],
  })

  await pickOption(sidePicker(), 'Border 1 sides', 'custom')
  const left = host!.querySelector<HTMLInputElement>('input[aria-label="Left stroke weight"]')!
  expect(left).not.toBeNull()
  await commitInput(left, '9')
  expect(editor.authoredDocument.designSystem!.styles[styleId].strokes![0]).toMatchObject({
    width: 9, sideWeights: [7, 0, 0, 9],
  })
  expect(editor.authoredDocument.nodes[shape.id].strokes[0].sideWeights).toEqual([7, 0, 0, 9])
})
