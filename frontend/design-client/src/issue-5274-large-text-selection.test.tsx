// Real React DOM + Editor/WASM with the bundled DejaVuSans.ttf; CPU only.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { prepareDocument } from './prepared-document'
import { interfacePreference } from './interface-preference'
import { TextStylePanel } from './TextStylePanel'
import * as fontManagement from './font-management'
import { nodeRelaunchActions, pageRelaunchActions, readPluginData, PLUGIN_DATA_NAMESPACE } from './plugins/rich-host/plugin-data'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  const dom = installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
  return dom
})
bootstrap.window.close()

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
const dejavu = { family: 'DejaVu Sans', data: Buffer.from(fontBytes).toString('base64'), index: 0 }
let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  dom = installDom(
    ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'CompositionEvent', 'localStorage'],
    '<!doctype html><html><body></body></html>',
    'https://issue-5274.invalid/',
  )
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function largeMissingFontDocument() {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 4
  doc.fonts = { dejavu }
  doc.designSystem = emptySystem()
  const page = doc.pages[0]
  page.name = 'Typography'
  const selected = node('text', 0, 0, 420, 48)
  selected.name = '文字'
  selected.text = Array.from({ length: 450 }, (_, i) => `Paragraph ${String(i).padStart(3, '0')}`).join('\n')
  selected.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[selected.id] = selected
  page.children.push(selected.id)
  doc.designSystem.fontSources = { [selected.id]: { style: 'MissingBrand-Regular' } }
  for (let i = 1; i < 40; i++) {
    const text = node('text', i * 3, i * 20, 200, 24)
    text.name = `Text ${i}`
    text.text = `Sample ${i}`
    text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.nodes[text.id] = text
    page.children.push(text.id)
    doc.designSystem.fontSources[text.id] = { style: `Missing Font ${String(i).padStart(3, '0')}` }
  }
  for (let i = 0; i < 1200; i++) {
    const cold = node('rectangle', (i % 40) * 36, Math.floor(i / 40) * 24, 24, 16)
    doc.nodes[cold.id] = cold
    page.children.push(cold.id)
  }
  return { doc, selected, page }
}

function installCatalog(count = 2000) {
  const catalog = Array.from({ length: count }, (_, i) => ({
    id: `local-${i}`,
    family: `Unrelated Family ${i % 200}`,
    style: `Style ${String(i).padStart(4, '0')}`,
    postscript: `Unrelated-${i}`,
    index: 0,
  }))
  const list = vi.fn(async () => ({ status: 'ok' as const, fonts: catalog, truncated: false, skippedCollections: 0 }))
  const read = vi.fn(async () => ({ status: 'error' as const, code: 'NOT_FOUND', message: 'unused' }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, fonts: { list, read } } })
  return { list, read }
}

test('#5274 selecting a huge text layer with many missing fonts keeps font panels, rows, options and paragraphs bounded', async () => {
  const { doc, selected } = largeMissingFontDocument()
  const catalog = installCatalog()
  const audit = vi.spyOn(fontManagement, 'auditDocumentFonts')
  const editor = new Editor(doc)
  editors.push(editor)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor.select([selected.id])

  await act(async () => {
    root.render(<TextStylePanel editor={editor} ids={[selected.id]} node={editor.state.doc.nodes[selected.id]} />)
  })
  expect(audit).not.toHaveBeenCalled()
  expect(mount.querySelectorAll('[data-testid="font-audit-row"]')).toHaveLength(0)
  expect(mount.textContent).toContain('文档与嵌入字体审计（1 已嵌入')

  await vi.waitFor(() => expect(catalog.list).toHaveBeenCalledTimes(1))
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    const first = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="替换 MissingBrand-Regular 的字体"]')
    expect(first).toBeTruthy()
    act(() => first!.click())
    const localOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value^="local:"]')
    act(() => first!.click())
    expect(localOption).toBeTruthy()
  })

  expect(mount.querySelectorAll('select[aria-label^="替换 "]')).toHaveLength(0)
  const missingTriggers = [...mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"]')]
    .filter(trigger => trigger.getAttribute('aria-label')?.startsWith('替换 '))
  expect(missingTriggers.length).toBe(8)
  expect(mount.textContent).toContain('仅显示前 8 项，共 40 项')
  let totalOptions = 0
  for (const trigger of missingTriggers) {
    act(() => trigger.click())
    const menu = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${trigger.getAttribute('aria-label')}"]`)!
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.length).toBeLessThanOrEqual(48)
    expect(options.filter(option => option.dataset.value?.startsWith('local:')).length).toBeLessThanOrEqual(12)
    totalOptions += options.length
    act(() => trigger.click())
  }
  expect(totalOptions).toBeLessThan(400)
  expect(mount.querySelectorAll('*').length).toBeLessThan(2500)

  expect(mount.textContent).toContain('仅显示前 200 段，共 450 段')
  const paragraph = mount.querySelector<HTMLButtonElement>('button[aria-label="选择段落"]')!
  expect(paragraph).toBeTruthy()
  act(() => paragraph.click())
  const options = document.querySelectorAll('[role="listbox"][aria-label="选择段落"] [role="option"]')
  expect(options.length).toBe(200)
  expect(paragraph.textContent).toContain('1 · Paragraph 000')

  const summary = mount.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
  act(() => {
    summary.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(audit).toHaveBeenCalledTimes(1))
  expect(mount.querySelectorAll('[data-testid="font-audit-row"]').length).toBeGreaterThan(0)
})

test('#5274 relaunch reads avoid cloning the whole plugin payload and font usage reuses unrelated transforms', () => {
  const { doc, selected, page } = largeMissingFontDocument()
  const pluginData = {
    relaunch: {
      nodes: { [selected.id]: { demo: { open: 'Open demo' } } },
      pages: { [page.id]: { demo: { inspect: 'Inspect page' } } },
      root: { demo: { run: 'Run plugin' } },
    },
    nodes: { [selected.id]: { demo: { payload: 'A'.repeat(100_000) } } },
  }
  doc.fdCompatibility = { contractVersion: 1, requiredCapabilities: [], extensions: { [PLUGIN_DATA_NAMESPACE]: pluginData } }
  const clone = vi.spyOn(globalThis, 'structuredClone')
  expect(nodeRelaunchActions(doc, selected.id)).toEqual([{ pluginId: 'demo', command: 'open', description: 'Open demo' }])
  expect(pageRelaunchActions(doc, page.id)).toEqual([
    { pluginId: 'demo', command: 'inspect', description: 'Inspect page' },
    { pluginId: 'demo', command: 'run', description: 'Run plugin' },
  ])
  expect(clone).not.toHaveBeenCalled()
  expect(readPluginData(doc)).toEqual(pluginData)
  expect(clone).toHaveBeenCalledTimes(1)
  clone.mockRestore()

  const editor = new Editor(blank('placeholder'))
  editors.push(editor)
  editor.load(prepareDocument(doc))
  const beforeDoc = editor.state.doc
  expect(beforeDoc.designSystem?.fontSources?.[selected.id]?.style).toBe('MissingBrand-Regular')
  const beforeUsage = fontManagement.unmatchedEditableSourceFontUsage(beforeDoc)
  expect(beforeUsage).toHaveLength(40)
  editor.updateProperties([selected.id], target => {
    target.transform = [1, 0, 0, 1, 12, 14]
  }, '移动')
  expect(editor.lastChangeOutcome, editor.state.message).toBe('committed')
  expect(editor.state.doc).not.toBe(beforeDoc)
  expect(fontManagement.unmatchedEditableSourceFontUsage(editor.state.doc)).toBe(beforeUsage)
  editor.undo()
  expect(fontManagement.unmatchedEditableSourceFontUsage(editor.state.doc)).toBe(beforeUsage)
})
