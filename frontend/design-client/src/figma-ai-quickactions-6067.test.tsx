// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { CanvasContextMenu } from './CanvasContextMenu'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { resetCommandSearchRecent } from './command-recent'
import { Editor } from './engine'
import { blank, defaultLayout, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { AGENT_TARGET_EVENT } from './design-ai/target-event'
import { requestSelectionAi, selectionAiPrompt, selectionAiReason } from './design-ai/selection-ai-actions'
import { resetSelectionAiOptionsForTests } from './design-ai/selection-ai-options-session'
import { resetLocalComponentSearchForTests } from './design-ai/local-component-search'
import { resetFirstDraftForTests } from './design-ai/first-draft-session'
import { DesignImageAssistant } from './design-ai/DesignImageAssistant'
import DesignAgentPanel from './design-ai/DesignAgentPanel'
import { AgentSettings } from './design-ai/AgentSettings'
import { imageAiMenuReason, runDesignImageAiMenu } from './design-ai/image-ai-actions'
import { searchLocalComponents } from './design-ai/local-visual-search'
import { emptySystem } from './design-system'
import type { DesignAiBridge, DesignAiRequest } from './design-ai/types'
import type { DesktopBridge } from './desktop'

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makePngDataUrl(width = 96, height = 96): string {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  bytes[11] = 13
  bytes.set([73, 72, 68, 82], 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  bytes[24] = 8
  bytes[25] = 6
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return `data:image/png;base64,${btoa(binary)}`
}

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function mount(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element) })
  await flush()
}

async function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function chooseSelect(testId: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
  expect(trigger, testId).not.toBeNull()
  await act(async () => { trigger!.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option, `${testId}:${value}`).not.toBeNull()
  await act(async () => { option!.click() })
}

async function chooseAriaSelect(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  expect(trigger, label).not.toBeNull()
  await act(async () => { trigger!.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option, `${label}:${value}`).not.toBeNull()
  await act(async () => { option!.click() })
}

function setupEditor(doc = blank('Quick Actions 6067')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function createStyledComponent(editor: Editor, name: string, color = '#2563eb') {
  if (!editor.state.selection.length) {
    const shape = node('rectangle', 0, 0, 160, 48)
    editor.change('seed shape', draft => {
      draft.nodes[shape.id] = shape
      draft.pages[0].children.push(shape.id)
    })
    editor.select([shape.id])
  }
  const componentId = editor.createComponent()
  const result = editor.change('style component', draft => {
    const component = draft.nodes[componentId]
    if (!component) throw new Error('component missing')
    component.name = name
    component.fills = [paint(color)]
    component.radii = [24, 24, 24, 24]
    component.width = 160
    component.height = 48
  })
  expect(result.status).toBe('committed')
  return componentId
}

async function openCommandSearch(editor: Editor) {
  const canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  await act(async () => {
    await mount(<div><CommandSearch editor={editor} /></div>)
  })
  await act(async () => { requestCommandSearch(canvas) })
  return document.querySelector<HTMLInputElement>('.command-search-dialog input[role="combobox"]')!
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  }
  window.localStorage?.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
  closeCommandSearch()
  resetCommandSearchRecent()
  resetSelectionAiOptionsForTests()
  resetLocalComponentSearchForTests()
  resetFirstDraftForTests()
})

afterEach(async () => {
  closeCommandSearch()
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  editors.splice(0).forEach(editor => editor.dispose())
  resetSelectionAiOptionsForTests()
  resetLocalComponentSearchForTests()
  resetFirstDraftForTests()
  resetCommandSearchRecent()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  vi.restoreAllMocks()
})

test('⌘K Figma UI3 tabs expose All / Assets / Plugins & Widgets / Actions and a dedicated AI section', async () => {
  const editor = setupEditor()
  const componentId = createStyledComponent(editor, 'Blue rounded button')
  const plain = node('rectangle', 320, 0, 40, 40)
  editor.change('add plain', draft => {
    draft.nodes[plain.id] = plain
    draft.pages[0].children.push(plain.id)
  })
  editor.select([plain.id])
  const input = await openCommandSearch(editor)
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('.command-search-tabs [data-command-tab]')]
  expect(tabs.map(tab => tab.dataset.commandTab)).toEqual(['all', 'assets', 'plugins', 'actions'])
  expect(tabs.map(tab => tab.textContent)).toEqual(['All', 'Assets', 'Plugins & Widgets', 'Actions'])
  expect(tabs[0].getAttribute('aria-selected')).toBe('true')

  await setInputValue(input, 'AI')
  const options = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
  const ids = options.map(option => option.dataset.command)
  expect(ids.length).toBeGreaterThan(8)
  expect(ids.filter(id => !id?.startsWith('ai-'))).toEqual([])
  for (const id of ['ai-translate-text', 'ai-rewrite-text', 'ai-replace-content', 'ai-first-draft', 'ai-local-visual-search', 'ai-image-isolate-object', 'ai-image-erase-object']) {
    expect(ids, id).toContain(id)
  }
  expect(document.querySelector('[data-command-section="ai"]')?.textContent).toBe('AI actions')
  expect(ids).not.toContain('copy-as-tailwind')
  expect(ids).not.toContain('style-add-fill')
  expect(ids.some(id => id === 'set-tool-line' || id === 'set-tool-straight-line')).toBe(false)

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-command-tab="assets"]')!.click() })
  expect(document.querySelector('[data-command-tab="assets"]')?.getAttribute('aria-selected')).toBe('true')
  await setInputValue(input, 'blue rounded')
  expect(document.querySelector(`[data-command="insert-${componentId}"]`)).not.toBeNull()
  expect(document.querySelector('[data-command="delete"]')).toBeNull()

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-command-tab="plugins"]')!.click() })
  await setInputValue(input, '')
  expect(document.querySelector('[data-command="open-plugins"]')).not.toBeNull()
  await setInputValue(input, 'delete')
  expect(document.querySelector('[data-command="delete"]')).toBeNull()
  expect(document.querySelector(`[data-command="insert-${componentId}"]`)).toBeNull()

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-command-tab="actions"]')!.click() })
  await setInputValue(input, 'delete')
  expect(document.querySelector('[data-command="delete"]')).not.toBeNull()
  expect(document.querySelector(`[data-command="insert-${componentId}"]`)).toBeNull()
  expect(document.querySelector('[data-command="open-plugins"]')).toBeNull()
})

test('searching "AI" is word-boundary/prefix ranked and never drowned by tailwind/paint/straight aliases', () => {
  const editor = setupEditor()
  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'en')
  const hits = filterCommandSearch(entries, 'AI')
  expect(hits.length).toBeGreaterThan(8)
  expect(hits.slice(0, 10).every(entry => entry.group === 'ai')).toBe(true)
  expect(hits.some(entry => entry.id === 'copy-as-tailwind')).toBe(false)
  expect(hits.some(entry => entry.label.toLowerCase().includes('paint'))).toBe(false)
  expect(hits.some(entry => entry.label.toLowerCase().includes('straight'))).toBe(false)
  expect(hits.some(entry => entry.id === 'ai-rename-layers')).toBe(true)
  expect(hits.some(entry => entry.id === 'ai-first-draft')).toBe(true)
})

test('local visual component search matches visual tags and inserts only local components without network', async () => {
  const editor = setupEditor()
  const componentId = createStyledComponent(editor, 'Blue rounded button')
  const matches = searchLocalComponents(editor, 'blue rounded', 'en')
  expect(matches[0]?.id).toBe(componentId)
  expect(matches[0]?.tagsEn).toEqual(expect.arrayContaining(['blue', 'rounded']))
  expect(searchLocalComponents(editor, '蓝色圆角', 'zh-CN').some(match => match.id === componentId)).toBe(true)

  const fetchSpy = vi.fn()
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchSpy as unknown as typeof fetch
  try {
    const input = await openCommandSearch(editor)
    await setInputValue(input, 'visual search')
    const row = document.querySelector<HTMLButtonElement>('[data-command="ai-local-visual-search"]')
    expect(row).not.toBeNull()
    await act(async () => { row!.click() })
    await flush()
    expect(document.querySelector('.local-component-search-dialog')).not.toBeNull()
    const search = document.querySelector<HTMLInputElement>('.local-component-search-dialog input[role="searchbox"]')!
    await setInputValue(search, 'blue rounded')
    const result = document.querySelector<HTMLButtonElement>(`[data-local-component="${componentId}"]`)
    expect(result).not.toBeNull()
    await act(async () => { result!.click() })
    await flush()
    expect(document.querySelector('.local-component-search-dialog')).toBeNull()
    expect(editor.state.selection).toHaveLength(1)
    expect(editor.state.doc.nodes[editor.state.selection[0]]?.instance?.componentId).toBe(componentId)
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('First Draft ⌘K form builds an editable themed frame locally and honors a local library palette', async () => {
  const editor = setupEditor()
  const componentId = createStyledComponent(editor, 'Brand button', '#ff5500')
  const systemResult = editor.change('register local library', draft => {
    draft.designSystem = {
      ...emptySystem(),
      libraries: {
        brand: { name: 'Brand Local Kit', version: 1, digest: 'digest', componentIds: [componentId], nodeMap: { button: componentId } },
      },
    }
  })
  expect(systemResult.status).toBe('committed')
  const fetchSpy = vi.fn()
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchSpy as unknown as typeof fetch
  try {
    const input = await openCommandSearch(editor)
    await setInputValue(input, 'first draft')
    const row = document.querySelector<HTMLButtonElement>('[data-command="ai-first-draft"]')
    expect(row).not.toBeNull()
    await act(async () => { row!.click() })
    await flush()
    expect(document.querySelector('[data-testid="first-draft-dialog"]')).not.toBeNull()
    const subject = document.querySelector<HTMLInputElement>('[data-testid="first-draft-dialog"] input[type="text"]')!
    await setInputValue(subject, 'Autumn Coffee')
    await chooseAriaSelect('Screen', 'mobile')
    await chooseAriaSelect('Theme', 'dark')
    await chooseSelect('first-draft-library', 'library:brand')
    const before = editor.state.doc
    const create = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="first-draft-dialog"] button')].find(button => button.textContent === 'Create draft')!
    await act(async () => { create.click() })
    await flush()
    expect(document.querySelector('[data-testid="first-draft-dialog"]')).toBeNull()
    const page = editor.state.doc.pages[0]
    expect(page.children).toHaveLength(before.pages[0].children.length + 1)
    const frame = editor.state.doc.nodes[page.children.at(-1)!]
    expect(frame?.name).toContain('Autumn Coffee')
    expect(frame?.width).toBe(390)
    expect(frame?.height).toBe(844)
    const descendantTexts = [frame?.id ?? '', ...(frame?.children ?? [])].flatMap(id => {
      const match = editor.state.doc.nodes[id]
      return match ? [match] : []
    }).map(item => item.text).filter((value): value is string => typeof value === 'string')
    expect(descendantTexts).toContain('Autumn Coffee')
    const colors = Object.values(editor.state.doc.nodes).flatMap(item => item.fills.map(fill => fill.color))
    expect(colors).toContain('#ff5500')
    expect(JSON.stringify(editor.state.doc)).toContain('Brand button')
    expect(fetchSpy).not.toHaveBeenCalled()
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Translate and Rewrite open option dialogs and dispatch language/tone/length prompts without network', async () => {
  const doc = blank('Selection options')
  const text = node('text', 10, 10, 200, 40)
  text.name = 'Headline'
  text.text = 'Hello world'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = setupEditor(doc)
  editor.select([text.id])
  const fetchSpy = vi.fn()
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchSpy as unknown as typeof fetch
  const received: Array<Record<string, unknown>> = []
  const listener = (event: Event) => received.push((event as CustomEvent).detail as Record<string, unknown>)
  window.addEventListener(AGENT_TARGET_EVENT, listener)
  try {
    const input = await openCommandSearch(editor)
    await setInputValue(input, 'translate')
    const translate = document.querySelector<HTMLButtonElement>('[data-command="ai-translate-text"]')
    expect(translate).not.toBeNull()
    await act(async () => { translate!.click() })
    await flush()
    const dialog = document.querySelector<HTMLElement>('[data-selection-ai-options="translate-text"]')
    expect(dialog).not.toBeNull()
    if (!dialog) throw new Error('missing translate options dialog')
    await chooseSelect('selection-ai-language', 'ja')
    const apply = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply')!
    await act(async () => { apply.click() })
    await flush()
    expect(dialog.isConnected).toBe(false)
    expect(received).toHaveLength(1)
    expect(received[0].selectionAction).toBe('translate-text')
    expect(String(received[0].prompt)).toContain('Japanese')
    expect(String(received[0].prompt)).toContain('ja')

    const reopenedInput = await openCommandSearch(editor)
    await setInputValue(reopenedInput, 'rewrite')
    const rewrite = document.querySelector<HTMLButtonElement>('[data-command="ai-rewrite-text"]')
    expect(rewrite).not.toBeNull()
    await act(async () => { rewrite!.click() })
    await flush()
    const rewriteDialog = document.querySelector<HTMLElement>('[data-selection-ai-options="rewrite-text"]')
    expect(rewriteDialog).not.toBeNull()
    await chooseSelect('selection-ai-tone', 'friendly')
    await chooseSelect('selection-ai-length', 'shorter')
    const applyRewrite = [...rewriteDialog!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply')!
    await act(async () => { applyRewrite.click() })
    await flush()
    expect(received).toHaveLength(2)
    expect(received[1].selectionAction).toBe('rewrite-text')
    expect(String(received[1].prompt)).toContain('friendly')
    expect(String(received[1].prompt)).toContain('shorten by about 30%')
    expect(selectionAiPrompt(editor, 'rewrite-text', { rewriteTone: 'friendly', rewriteLength: 'shorter' }, 'zh-CN')).toContain('友好')
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener(AGENT_TARGET_EVENT, listener)
    globalThis.fetch = originalFetch
  }
})

test('Canvas context menu routes Translate through the shared options dialog and lets users pick the target language', async () => {
  const doc = blank('Context translate')
  const text = node('text', 10, 10, 200, 40)
  text.name = 'Caption'
  text.text = 'Spring sale'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = setupEditor(doc)
  editor.select([text.id])
  const close = vi.fn()
  await mount(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 20, y: 20 }} onClose={close} />)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click() })
  const row = document.querySelector<HTMLButtonElement>('.canvas-context-submenu [data-menu-command="ai-translate-text"]')
  expect(row).not.toBeNull()
  expect(row?.disabled).toBe(false)
  await act(async () => { row!.click() })
  await flush()
  expect(document.querySelector('[data-selection-ai-options="translate-text"]')).not.toBeNull()
  const received: Array<Record<string, unknown>> = []
  const listener = (event: Event) => received.push((event as CustomEvent).detail as Record<string, unknown>)
  window.addEventListener(AGENT_TARGET_EVENT, listener)
  try {
    await chooseSelect('selection-ai-language', 'ko')
    const apply = [...document.querySelectorAll<HTMLButtonElement>('[data-selection-ai-options="translate-text"] button')]
      .find(button => button.textContent === 'Apply')!
    await act(async () => { apply.click() })
    await flush()
    expect(received).toHaveLength(1)
    expect(received[0].selectionAction).toBe('translate-text')
    expect(String(received[0].prompt)).toContain('Korean')
    expect(close).toHaveBeenCalled()
  } finally {
    window.removeEventListener(AGENT_TARGET_EVENT, listener)
  }
})

test('Auto Layout Replace content and Duplicate with new content are admitted, prompted and exposed in context menu', async () => {
  const doc = blank('Auto layout content')
  const list = node('frame', 0, 0, 360, 420)
  list.name = 'Cards list'
  list.layout = { ...defaultLayout(), mode: 'vertical', gap: 16 }
  const card = node('frame', 0, 0, 360, 120)
  card.name = 'Invoice card'
  card.layout = { ...defaultLayout(), mode: 'vertical' }
  const title = node('text', 16, 12, 280, 26)
  title.name = 'Invoice title'
  title.text = 'Invoice #1001'
  const body = node('text', 16, 52, 280, 52)
  body.name = 'Invoice body'
  body.text = 'Due on Friday · $42.00'
  card.children = [title.id, body.id]
  list.children = [card.id]
  doc.nodes[list.id] = list
  doc.nodes[card.id] = card
  doc.nodes[title.id] = title
  doc.nodes[body.id] = body
  doc.pages[0].children = [list.id]
  const editor = setupEditor(doc)
  editor.select([card.id])
  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'en')
  for (const id of ['ai-replace-content', 'ai-duplicate-with-new-content']) {
    const entry = entries.find(item => item.id === id)
    expect(entry, id).toBeTruthy()
    expect(entry?.disabled).toBe(false)
  }
  const replacePrompt = selectionAiPrompt(editor, 'replace-content')
  expect(replacePrompt).toContain('auto layout')
  expect(replacePrompt).toContain('Invoice #1001')
  const duplicatePrompt = selectionAiPrompt(editor, 'duplicate-with-new-content')
  expect(duplicatePrompt).toContain('Duplicate')
  expect(duplicatePrompt).toContain('Invoice card')
  expect(selectionAiPrompt(editor, 'replace-content', undefined, 'zh-CN')).toContain('自动布局')
  expect(selectionAiPrompt(editor, 'duplicate-with-new-content', undefined, 'zh-CN')).toContain('复制')
  expect(selectionAiReason(editor, 'replace-content', 'en')).toBeUndefined()

  const received: Array<Record<string, unknown>> = []
  const listener = (event: Event) => received.push((event as CustomEvent).detail as Record<string, unknown>)
  window.addEventListener(AGENT_TARGET_EVENT, listener)
  try {
    const entry = entries.find(item => item.id === 'ai-replace-content')!
    await runCommandSearch(editor, entry, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' })
    expect(received).toHaveLength(1)
    expect(received[0].selectionAction).toBe('replace-content')
    expect(String(received[0].prompt)).toContain('Invoice card')
    expect(requestSelectionAi(editor, 'duplicate-with-new-content')).toBe(true)
    expect(received).toHaveLength(2)
    expect(received[1].selectionAction).toBe('duplicate-with-new-content')
  } finally {
    window.removeEventListener(AGENT_TARGET_EVENT, listener)
  }

  editor.select([title.id])
  expect(selectionAiReason(editor, 'replace-content', 'en')).toBeUndefined()
  editor.select([])
  expect(selectionAiReason(editor, 'replace-content', 'en')).toBeTruthy()
})

test('AI assistant toolbar Image AI opens a lightweight dialog and desktop copy never mentions Web preview/design-agent', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = setupEditor()
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'local' as const,
          label: '本机模式',
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
    designAi: {
      async status() { return { status: 'ok' as const, configured: false, busy: false, maxVariants: 4 } },
      async configure() { return { status: 'ok' as const, configured: true, busy: false, maxVariants: 4 } },
      async run() { return { status: 'cancelled' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
  await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  const openImage = document.querySelector<HTMLButtonElement>('button[aria-label="打开图像生成助手"]')
  expect(openImage).not.toBeNull()
  await act(async () => { openImage!.click() })
  await flush()
  const dialog = document.querySelector<HTMLElement>('[data-testid="image-assistant-dialog"]')
  expect(dialog).not.toBeNull()
  expect(dialog?.dataset.imageAssistant).toBe('lightweight')
  expect(document.querySelector('.nomi-settings-modal')).toBeNull()
  expect(dialog?.querySelector('.design-ai-image-panel')).not.toBeNull()
  expect(dialog?.querySelector('details')?.hasAttribute('open')).toBe(true)
  const close = dialog?.querySelector<HTMLButtonElement>('button[aria-label="关闭图像生成"]')
  expect(close).not.toBeNull()
  await act(async () => { close!.click() })
  expect(document.querySelector('[data-testid="image-assistant-dialog"]')).toBeNull()

  // Settings copy on a missing desktop bridge is truthful and no longer mentions web preview/design-agent.
  await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  document.body.innerHTML = ''
  await mount(<AgentSettings />)
  await flush()
  expect(document.body.textContent).not.toContain('网页预览')
  expect(document.body.textContent).not.toContain('design-agent')
  expect(document.body.textContent).toContain('桌面版会连接本机设计助手')
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
  await flush()
  expect(document.body.textContent).not.toContain('Web preview')
  expect(document.body.textContent).not.toContain('design-agent')
  expect(document.body.textContent).toContain('The desktop app connects to the local design assistant')
})

test('Image Assistant exposes isolate-object and fail-closed erase-object modes; isolate runs decompose only when configured', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Image object modes')
  const image = node('rectangle', 20, 20, 96, 96)
  image.name = 'Photo'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: makePngDataUrl(96, 96) }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = setupEditor(doc)
  editor.select([image.id])
  const calls: DesignAiRequest[] = []
  const bridge: DesignAiBridge = {
    async status() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
    async configure() { return { status: 'ok', configured: true, busy: false, maxVariants: 4 } },
    async run(req) {
      calls.push(req)
      return {
        status: 'ok',
        result: {
          width: 96,
          height: 96,
          layers: [{ name: 'Subject', zIndex: 0, x: 0, y: 0, width: 96, height: 96, imageWidth: 96, imageHeight: 96, uri: makePngDataUrl() }],
        },
      }
    },
    async cancel() { return { status: 'ok' } },
  }
  await mount(<DesignImageAssistant editor={editor} bridge={bridge} />)
  await chooseAriaSelect('操作', 'isolate-object')
  const start = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '开始分离' || button.textContent === 'Start isolate')!
  expect(start).toBeTruthy()
  await act(async () => { start.click() })
  await flush()
  expect(calls).toHaveLength(1)
  expect(calls[0].mode).toBe('decompose')
  expect(calls[0].prompt).toContain('分离主体')
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  editor.undo()
  expect(editor.state.doc.pages[0].children).toHaveLength(1)

  await chooseAriaSelect('操作', 'erase-object')
  const alert = document.querySelector<HTMLElement>('[data-unsupported-feature="ai_object_select_inpaint"]')
  expect(alert).not.toBeNull()
  expect(alert?.getAttribute('role')).toBe('alert')
  const eraseStart = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '开始生成' || button.textContent === 'Start generation')!
  expect(eraseStart.disabled).toBe(true)
  expect(calls).toHaveLength(1)

  // Menu router: isolate runs the host decompose job, erase fails closed without touching the bridge.
  const menuBridge: DesignAiBridge = { ...bridge, run: async req => { calls.push(req); return bridge.run(req) } }
  editor.select([image.id])
  const isolated = await runDesignImageAiMenu(editor, 'isolate-object', menuBridge)
  expect(isolated.count).toBe(1)
  const beforeErase = calls.length
  await expect(runDesignImageAiMenu(editor, 'erase-object', menuBridge)).rejects.toThrow(/不支持|not supported/)
  expect(calls.length).toBe(beforeErase)
  editor.select([image.id])
  const reason = imageAiMenuReason(editor, 'erase-object', 'en', { designAi: menuBridge } as unknown as DesktopBridge)
  expect(reason).toContain('not supported')
  expect(reason).not.toContain('Select one layer')
})
