// @vitest-environment jsdom
// Mounted React / Editor / Canvas regression coverage for #6090.
// jsdom geometry and DOM assertions only; no real Electron or GPU GUI acceptance.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BatchRenameDialog } from './BatchRenameDialog'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { exportPdfQualityScale, readLayerExportOptions } from './export-metadata'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { LayerFindPanel } from './LayerFindPanel'
import { Layers } from './Layers'
import { layerFindRegexStatus, layerFindResults, layerFindTextSpans, replaceLayerFindTextDetailed } from './layer-find'
import { closeLayerFind } from './layer-find-session'
import { NodeExportPanel } from './NodeExportPanel'
import { batchRenameStatus } from './professional-dialog-messages'
import { blank, node, uid } from './model'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let root: Root, host: HTMLDivElement, editor: Editor

beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  Object.assign(globalThis, { CSS: { escape: (value: string) => value } })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} } })
  Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  for (const name of ['attachEvent', 'detachEvent'] as const)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: () => {} })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  closeLayerFind()
  host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = 'figma'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { closeLayerFind(); root.unmount() })
  editor?.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function setValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  input.dispatchEvent(new KeyboardEvent('keyup', { key: 'p', bubbles: true }))
}

function findDocument() {
  const doc = blank('Find highlights')
  const first = node('text', 20, 20, 220, 36)
  first.name = 'Hello Button Hello'
  first.text = 'Hello Button Hello'
  const second = node('text', 20, 80, 180, 36)
  second.name = 'Greeting'
  second.text = 'Say hello there'
  const shape = node('rectangle', 20, 140, 100, 60)
  shape.name = 'Hello Box'
  doc.nodes = { [first.id]: first, [second.id]: second, [shape.id]: shape }
  doc.pages[0].children = [first.id, second.id, shape.id]
  return { doc, first, second, shape }
}

test('find supports regex, keeps type filters in replace mode, reports occurrences, selects all hits and highlights the canvas', async () => {
  const { doc, first, second, shape } = findDocument()
  editor = new Editor(doc)
  await act(async () => { root.render(<><Canvas editor={editor} /><Layers editor={editor} showPages={false} /></>); for (let i = 0; i < 8; i++) await Promise.resolve() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click() })
  const input = host.querySelector<HTMLInputElement>('.layer-find .layer-search input')!
  await act(async () => setValue(input, 'Hel+o'))
  // literal query matches nothing; regex finds text and shape-name hits
  expect(host.querySelectorAll('[data-find-type]')).toHaveLength(0)
  await act(async () => host.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  const settings = [...host.querySelectorAll<HTMLButtonElement>('.layer-find-toolbar button')].find(button => button.textContent === '设置')!
  await act(async () => settings.click())
  const regex = [...host.querySelectorAll<HTMLLabelElement>('.layer-find-options label')].find(label => label.textContent === '正则表达式')!.querySelector<HTMLInputElement>('input')!
  await act(async () => regex.click())
  expect(input.value).toBe('Hel+o')
  expect(regex.checked).toBe(true)
  expect(host.querySelectorAll('[data-find-type]').length).toBe(3)
  // Select the text result so the current text fragment is the orange overlay.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-find-type="text"]')!.click())
  // Canvas highlights every match and the current text layer's fragment.
  expect(host.querySelectorAll('[data-testid="layer-find-highlight"]').length).toBe(3)
  expect(host.querySelector('[data-testid="layer-find-highlight"][data-find-highlight="current"]')).not.toBeNull()
  expect(host.querySelector('[data-testid="layer-find-current-text"]')).not.toBeNull()
  // Replace mode keeps the type filter usable instead of disabling it.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  const typeButton = [...host.querySelectorAll<HTMLButtonElement>('.layer-find-toolbar button')].find(button => button.textContent === '类型')!
  expect(typeButton.disabled).toBe(false)
  await act(async () => typeButton.click())
  expect(host.querySelector('#layer-find-types')).not.toBeNull()
  // Selected text layer with two internal hits reports both layer and occurrence progress.
  await act(async () => host.querySelector<HTMLButtonElement>(`.layer-row[data-find-id="${first.id}"]`)!.click())
  expect(host.querySelector('[data-find-occurrence]')?.textContent).toContain('第 1 / 2 处')
  // Select all matching layers in one action without editing the document.
  const before = editor.state.doc
  await act(async () => host.querySelector<HTMLButtonElement>('[data-find-action="select-all"]')!.click())
  expect(new Set(editor.state.selection)).toEqual(new Set([first.id, second.id]))
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  // Selecting only shapes in replace mode shows no text results; clearing restores text hits.
  const shapeFilter = [...host.querySelectorAll<HTMLLabelElement>('.layer-find-options label')].find(label => label.textContent === '形状')!.querySelector<HTMLInputElement>('input')!
  await act(async () => shapeFilter.click())
  expect(host.querySelectorAll('[data-find-type]')).toHaveLength(0)
  await act(async () => { closeLayerFind() })
  expect(host.querySelector('[data-testid="layer-find-highlights"]')).toBeNull()
  expect(shape.id).toBeTruthy()
})

test('find regex helper supports captures, fails closed on invalid and unsafe patterns, and replacement channels', () => {
  const doc = blank('Regex replace')
  const text = node('text')
  text.name = 'Label'
  text.text = 'Hello 12 Hello 34'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const options = { query: 'Hello\\s+(\\d+)', scope: 'page' as const, pageId: doc.pages[0].id, matchCase: false, wholeWords: false, types: new Set<never>(), useRegex: true }
  expect(layerFindResults(doc, options).map(result => result.id)).toEqual([text.id])
  expect(layerFindTextSpans(text.text, 'Hel+o', false, false, true)).toHaveLength(2)
  expect(layerFindRegexStatus('(', false, false, true)).toBe('invalid')
  expect(layerFindRegexStatus('(a+)+', false, false, true)).toBe('unsafe')
  const editor = new Editor(doc)
  try {
    const outcome = replaceLayerFindTextDetailed(editor, [{ id: text.id }], 'Hello\\s+(\\d+)', 'Bye $1', false, false, 'all', 0, true)
    expect(outcome.changed).toBe(1)
    expect(editor.state.doc.nodes[text.id].text).toBe('Bye 12 Bye 34')
  } finally { editor.dispose() }
})

test('batch rename isolates Figma tokens, fixes locked-layer wording and shows inline start alongside $n/$N', async () => {
  const doc = blank('Batch rename')
  const a = node('rectangle'); a.name = 'Item A'
  const b = node('rectangle'); b.name = 'Item B'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  await act(async () => root.render(<BatchRenameDialog editor={editor} />))
  await act(async () => { await dispatchEditorCommand(editor, 'rename') })
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  const rename = dialog.querySelector<HTMLInputElement>('.batch-rename-field-wide input')!
  expect(rename.placeholder).toContain('$&')
  expect(rename.placeholder).not.toContain('%')
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="batch-rename-more-toggle"]')!.click())
  const help = dialog.querySelector('[data-batch-rename-syntax-help]')!.textContent || ''
  expect(help).toContain('$&')
  expect(help).not.toMatch(/Sketch|%[nN*wph]/)
  const status = batchRenameStatus(2, 'zh-CN')
  expect(status).toContain('锁定图层可以重命名')
  expect(status).not.toContain('实例内部继承图层不可批量重命名')
  const numberButton = [...dialog.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')].find(button => button.textContent === '升序编号 ↑')!
  await act(async () => numberButton.click())
  expect(rename.value).toBe('$nn')
  const inline = dialog.querySelector<HTMLInputElement>('[data-testid="batch-rename-inline-start"] input')!
  expect(inline).not.toBeNull()
  await act(async () => setValue(inline, '5'))
  expect(inline.value).toBe('5')
  expect([...dialog.querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['05', '06'])
  // Manual single-digit $n continues to produce unpadded numbers.
  await act(async () => setValue(rename, '$n'))
  expect([...dialog.querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['5', '6'])
  expect(editor.canUndo).toBe(false)
  // The default Sketch negative control retains its own token wording only.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(dialog.querySelector<HTMLInputElement>('.batch-rename-field-wide input')!.placeholder).toContain('%*')
  const sketchHelp = dialog.querySelector('[data-batch-rename-syntax-help]')!.textContent || ''
  expect(sketchHelp).toContain('%*')
  expect(sketchHelp).not.toContain('$&')
})

test('K scale tool embeds at the top of the Figma inspector with a joined factor combo and vector anchors', async () => {
  const doc = blank('Scale inspector')
  const frame = node('frame', 0, 0, 200, 120)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  editor.set({ tool: 'scale' })
  await act(async () => root.render(<Inspector editor={editor} />))
  const inspector = host.querySelector<HTMLElement>('.inspector')!
  expect(inspector.querySelector('.scale-inspector-embedded')?.getAttribute('data-property-section')).toBe('scale')
  // The regular property sections remain mounted below the scale block.
  expect(inspector.querySelector('[data-property-section="position"]')).not.toBeNull()
  expect(inspector.querySelector('.node-export-panel')).not.toBeNull()
  expect(inspector.querySelector('[data-testid="scale-factor-combo"]')).not.toBeNull()
  const anchors = inspector.querySelector('.scale-anchor')!
  expect(anchors.querySelectorAll('button svg.scale-anchor-icon')).toHaveLength(9)
  expect(anchors.textContent).not.toMatch(/[·■]/)
  expect(editor.state.tool).toBe('scale')
})

test('Figma export popover uses AppSelect for PNG sampling, adds PDF quality, and reserves suffix width', async () => {
  const doc = blank('Export row')
  const card = node('rectangle', 10, 10, 120, 80)
  card.radii = [8, 8, 8, 8]
  card.exportSettings = [
    { id: uid(), format: 'png', scale: 1, suffix: '' },
    { id: uid(), format: 'pdf', scale: 1, suffix: '' },
  ]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  editor = new Editor(doc)
  await act(async () => root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[card.id]} figmaMode />))
  const optionsButtons = host.querySelectorAll<HTMLButtonElement>('button[aria-label^="导出选项"]')
  expect(optionsButtons).toHaveLength(2)

  await act(async () => optionsButtons[0].click())
  const pngPopover = host.querySelector<HTMLElement>('[aria-label="导出选项面板 1"]')!
  const pngSampling = pngPopover.querySelector<HTMLButtonElement>('button[aria-label="PNG 采样"]')!
  expect(pngSampling).not.toBeNull()
  expect(pngSampling.getAttribute('role')).toBe('combobox')
  expect(pngPopover.querySelector('select[aria-label="PNG 采样"]')).toBeNull()

  await act(async () => optionsButtons[1].click())
  const pdfPopover = host.querySelector<HTMLElement>('[aria-label="导出选项面板 2"]')!
  const pdfQuality = pdfPopover.querySelector<HTMLButtonElement>('button[aria-label="PDF 质量 2"]')!
  expect(pdfQuality).not.toBeNull()
  expect(pdfQuality.getAttribute('role')).toBe('combobox')
  await act(async () => pdfQuality.click())
  const high = document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="PDF 质量 2"] [role="option"][data-value="high"]')!
  expect(high).not.toBeNull()
  await act(async () => high.click())
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[card.id], 1).pdfQuality).toBe('high')
  expect(exportPdfQualityScale('low')).toBe(1)
  expect(exportPdfQualityScale('medium')).toBe(1.5)
  expect(exportPdfQualityScale('high')).toBe(2)

  const css = readFileSync(new FileURL('./figma-editor-workspace.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.node-export-panel\[data-ui-mode="figma"\] \.node-export-setting \{[^}]*gap: 2px/s)
  expect(css).toMatch(/\.node-export-affix-input \{[^}]*min-width: 44px/s)
})
