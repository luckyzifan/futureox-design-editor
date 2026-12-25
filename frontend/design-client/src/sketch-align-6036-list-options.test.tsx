// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { kernelTextLayout } from './kernel/picking'
import { blank, node, validateDocument } from './model'
import { interfacePreference } from './interface-preference'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import {
  requestSketchListOptionsDialog,
  sketchListOptionsError,
} from './sketch-list-options'
import { useSketchWorkspaceActions } from './useSketchWorkspaceActions'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
let host: HTMLDivElement | null = null
let editor: Editor | null = null

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  host?.remove()
  host = null
  editor?.dispose()
  editor = null
  interfacePreference.reset()
  document.body.replaceChildren()
})

function setInput(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = element instanceof HTMLSelectElement
    ? HTMLSelectElement.prototype
    : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value)
  element.dispatchEvent(new Event('change', { bubbles: true }))
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function changeSelect(select: HTMLSelectElement, value: string) {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

test('List Options dialog is a real panel that applies start, affixes, styles and custom bullets to WASM markers', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('List options')
  doc.schemaVersion = 38
  const text = node('text', 0, 0, 320, 120)
  text.text = 'First\nSecond'
  text.fontSize = 20
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  const active = editor
  active.select([text.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root?.render(<SketchListOptionsDialog editor={active} />) })
  await act(async () => { expect(requestSketchListOptionsDialog(active)).toBe(true) })
  const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-list-options-dialog"]')
  if (!dialog) throw new Error('missing List Options dialog')

  const chooseAppSelect = async (trigger: HTMLButtonElement, value: string) => {
    await act(async () => { trigger.click() })
    const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
    if (!option) throw new Error(`missing option ${value}`)
    await act(async () => { option.click() })
  }

  expect(dialog.querySelector('select')).toBeNull()
  const kind = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')
  if (!kind) throw new Error('missing list kind')
  await chooseAppSelect(kind, 'ordered')
  const start = dialog.querySelector<HTMLInputElement>('[data-testid="sketch-list-options-start"]')
  const style = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-number-style"]')
  const prefix = dialog.querySelector<HTMLInputElement>('[data-testid="sketch-list-options-prefix"]')
  const suffix = dialog.querySelector<HTMLInputElement>('[data-testid="sketch-list-options-suffix"]')
  if (!start || !style || !prefix || !suffix) throw new Error('missing ordered options')
  await act(async () => {
    setInput(start, '3')
    setInput(prefix, '[')
    setInput(suffix, ']')
  })
  await chooseAppSelect(style, 'alpha-upper')
  const preview = dialog.querySelector('[data-testid="sketch-list-options-preview"]')
  expect(preview?.textContent).toContain('[C.]')
  await act(async () => {
    dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.click()
  })
  expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).toBeNull()
  const styled = active.state.doc.nodes[text.id]
  expect(styled.textStyle).toMatchObject({
    list: 'ordered',
    listStart: 3,
    listNumberStyle: 'alpha-upper',
    listPrefix: '[',
    listSuffix: ']',
  })
  expect(validateDocument(active.authoredDocument)).toBeTruthy()
  expect(kernelTextLayout(styled).listMarkers?.map(marker => marker.text)).toEqual(['[C.]', '[D.]'])

  await act(async () => { expect(requestSketchListOptionsDialog(active)).toBe(true) })
  const again = document.body.querySelector<HTMLElement>('[data-testid="sketch-list-options-dialog"]')
  if (!again) throw new Error('missing reopened List Options dialog')
  const kindAgain = again.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')
  if (!kindAgain) throw new Error('missing list kind')
  await chooseAppSelect(kindAgain, 'bullet')
  const bullet = again.querySelector<HTMLInputElement>('[data-testid="sketch-list-options-bullet"]')
  if (!bullet) throw new Error('missing bullet field')
  await act(async () => { setInput(bullet, '*') })
  await act(async () => {
    again.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.click()
  })
  const bulletNode = active.state.doc.nodes[text.id]
  expect(bulletNode.textStyle).toMatchObject({ list: 'bullet', listBullet: '*', listPrefix: '[', listSuffix: ']' })
  expect(bulletNode.textStyle?.listStart).toBeUndefined()
  expect(bulletNode.textStyle?.listNumberStyle).toBeUndefined()
  expect(kernelTextLayout(bulletNode).listMarkers?.map(marker => marker.text)).toEqual(['[*]', '[*]'])
  expect(validateDocument(active.authoredDocument)).toBeTruthy()
})

test('List Options validates conflicting ranges and rejects empty or malformed values without mutating', () => {
  expect(sketchListOptionsError({
    kind: 'ordered', level: 0, start: 0, prefix: '', suffix: '', bullet: '', numberStyle: '',
  })).toContain('起始编号')
  expect(sketchListOptionsError({
    kind: 'bullet', level: 0, start: 1, prefix: '', suffix: '', bullet: 'line\nbreak', numberStyle: '',
  })).toContain('项目符号')
  expect(sketchListOptionsError({
    kind: 'bullet', level: 0, start: 1, prefix: 'x'.repeat(33), suffix: '', bullet: '', numberStyle: '',
  })).toContain('前缀')
  expect(sketchListOptionsError({
    kind: 'ordered', level: 0, start: 3, prefix: '[', suffix: ']', bullet: '', numberStyle: 'decimal',
  })).toBe('')
})

function MenuHarness({ editor: active }: { editor: Editor }) {
  const [showInspector, setShowInspector] = useState(false)
  const [uiMinimized, setUiMinimized] = useState(false)
  const [selectionReplacement, setSelectionReplacement] = useState<unknown>(undefined)
  const [sketchSymbol, setSketchSymbol] = useState<unknown>(null)
  const [framePresets, setFramePresets] = useState<unknown>(null)
  const [insertion, setInsertion] = useState<unknown>(null)
  const [components, setComponents] = useState(false)
  const [section, setSection] = useState<'layers'>('layers')
  const [layers, setLayers] = useState(true)
  const [category, setCategory] = useState<'symbols'>('symbols')
  useSketchWorkspaceActions({
    editor: active,
    desktop: undefined,
    locale: 'zh-CN',
    uiMode: 'sketch',
    ready: true,
    switching: false,
    showHome: false,
    largeDocument: undefined,
    source: undefined,
    desktopBusy: false,
    desktopTransitioning: false,
    editorBusy: false,
    sketchComponentsVisible: false,
    sketchComponentSearch: { current: null },
    assetCommand: { current: null },
    setShowInspector,
    setUiMinimized,
    setSelectionReplacement: setSelectionReplacement as never,
    setSketchSymbol: setSketchSymbol as never,
    setSketchTemplateTarget: setFramePresets as never,
    setShowNewFromTemplate: setFramePresets as never,
    setSketchInsertion: setInsertion as never,
    setSketchComponents: setComponents,
    setWorkspaceSection: setSection as never,
    setShowLayers: setLayers,
    setSketchCategory: setCategory as never,
  })
  return <>{String(showInspector || uiMinimized || !!selectionReplacement || !!sketchSymbol || !!framePresets || !!insertion || components || !layers || section !== 'layers' || category !== 'symbols')}</>
}

test('Text > List Options menu command opens the real dialog instead of focusing the old dropdown', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('List options menu')
  doc.schemaVersion = 38
  const text = node('text', 0, 0, 200, 80)
  text.text = 'One\nTwo'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  const active = editor
  active.select([text.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <>
        <MenuHarness editor={active} />
        <SketchListOptionsDialog editor={active} />
      </>,
    )
  })
  await act(async () => { await dispatchEditorCommand(active, 'text-list-options') })
  expect(document.body.querySelector('[data-testid="sketch-list-options-dialog"]')).not.toBeNull()
})
