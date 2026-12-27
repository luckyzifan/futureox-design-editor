import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CodeConnectHost, DevCodeConnectEntry } from './CodeConnectPanel'
import { DevInspector } from './DevInspector'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { clearCodeConnectStore, listCodeConnectMappings, loadCodeConnectMappings, requestOpenCodeConnect } from './code-connect'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { handleSketchPluginCommand } from './sketch-plugin-command-router'
import { shortcutPreference } from './shortcut-preference'
import { installDom } from './test-dom'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
let editor: Editor | undefined
const editors: Editor[] = []

function componentNode(name: string): ReturnType<typeof node> {
  const item = node('frame')
  item.name = name
  item.component = { variants: {}, properties: {} }
  return item
}

function instanceNode(name: string, componentId: string): ReturnType<typeof node> {
  const item = node('frame')
  item.name = name
  item.instance = { componentId, overrides: {}, propertyValues: {} }
  return item
}

function setupDocument(): { doc: DesignDocument; button: ReturnType<typeof node>; card: ReturnType<typeof node>; instance: ReturnType<typeof node>; plain: ReturnType<typeof node> } {
  const doc = blank('Code Connect UI')
  const button = componentNode('Button')
  const card = componentNode('Card')
  const instance = instanceNode('Button instance', button.id)
  const plain = node('rectangle')
  plain.name = 'Plain layer'
  doc.nodes = {
    [button.id]: button,
    [card.id]: card,
    [instance.id]: instance,
    [plain.id]: plain,
  }
  doc.pages[0].children = [button.id, card.id, instance.id, plain.id]
  return { doc, button, card, instance, plain }
}

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'localStorage',
  ])
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  clearCodeConnectStore()
  host = document.createElement('div')
  document.body.append(host)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(current => current.dispose())
  editor?.dispose()
  editor = undefined
  clearCodeConnectStore()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function render(element: ReactNode) {
  await act(async () => { root.render(element) })
}

function makeEditor(doc: DesignDocument): Editor {
  const created = new Editor(doc)
  editor = created
  editors.push(created)
  return created
}

function field<T extends HTMLElement = HTMLElement>(testId: string): T {
  const element = document.querySelector<T>(`[data-testid="${testId}"]`)
  expect(element, testId).not.toBeNull()
  return element as T
}

async function setFieldValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const view = element.ownerDocument.defaultView
    if (!view) throw new Error('Missing window')
    const proto = element.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype
      : view.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new view.Event('input', { bubbles: true }))
    element.dispatchEvent(new view.Event('change', { bubbles: true }))
  })
}

function selectedTarget(): HTMLButtonElement {
  return field<HTMLButtonElement>('code-connect-target-select')
}

async function chooseTarget(value: string) {
  await act(async () => selectedTarget().click())
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  await act(async () => option!.click())
}

function clickButton(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === text)
  expect(button, text).toBeTruthy()
  return button as HTMLButtonElement
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="code-connect-dialog"]')
}

async function openFromDevEntry(props: { includeSelection?: string[] } = {}) {
  const { doc, button, instance } = setupDocument()
  const current = makeEditor(doc)
  await render(<DevCodeConnectEntry editor={current} document={current.state.doc} selection={props.includeSelection ?? [instance.id]} locale="en" />)
  await act(async () => clickButton('Open Code Connect').click())
  expect(dialog()).not.toBeNull()
  return { doc, button, instance, editor: current }
}

describe('Code Connect dialog', () => {
  test('opens from the Dev Mode entry with selected context, lists components/instances, and labels session-local behavior', async () => {
    const { doc, button, instance } = await openFromDevEntry()
    const panel = dialog()
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-modal')).toBe('true')
    expect(panel?.getAttribute('aria-label')).toBe('Code Connect')
    expect(document.querySelector('[data-testid="code-connect-session-note"]')?.textContent).toContain('not kept across app restarts')
    expect(document.querySelector('[data-testid="code-connect-session-note"]')?.textContent).toContain('design document is not modified')
    expect(document.activeElement?.getAttribute('data-testid')).toBe('code-connect-close')

    const targets = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="code-connect-target"]')]
      .map(item => item.textContent ?? '')
    expect(targets.some(text => text.includes('Button') && text.includes('Component') && text.includes(button.id))).toBe(true)
    expect(targets.some(text => text.includes('Card') && text.includes('Component'))).toBe(true)
    expect(targets.some(text => text.includes('Instance') && text.includes(instance.id))).toBe(true)
    expect(targets.some(text => text.includes('Plain layer'))).toBe(false)
    expect(selectedTarget().dataset.value).toBe(instance.id)
    expect(selectedTarget().querySelector('.app-select-label')?.textContent).toContain(instance.id)
    await act(async () => selectedTarget().click())
    expect(document.querySelector(`[role="listbox"] [role="option"][data-value="${button.id}"]`)).not.toBeNull()
    await act(async () => selectedTarget().click())
    expect(listCodeConnectMappings(doc.id)).toEqual([])
  })

  test('adds, edits, validates, and removes mappings without mutating the design document', async () => {
    const { doc, button, instance } = await openFromDevEntry()
    const stateDoc = editor!.state.doc
    const documentBefore = JSON.stringify(stateDoc)
    const versionBefore = editor?.state.version
    expect(selectedTarget().dataset.value).toBe(instance.id)
    await setFieldValue(field<HTMLInputElement>('code-connect-label'), 'React')
    await setFieldValue(field<HTMLInputElement>('code-connect-component-name'), 'Button')
    await setFieldValue(field<HTMLInputElement>('code-connect-source'), "import { Button } from './Button'")
    await setFieldValue(field<HTMLTextAreaElement>('code-connect-snippet'), 'export function Button() { return <button /> }')
    await act(async () => field<HTMLButtonElement>('code-connect-save').click())
    expect(document.querySelector('[data-testid="code-connect-error"]')).toBeNull()
    expect(document.querySelector('[data-testid="code-connect-status"]')?.textContent).toContain('Saved for this session')
    expect(document.querySelector('[data-testid="code-connect-mapping-count"]')?.textContent).toContain('1 / 200')
    expect(document.querySelector('[data-testid="code-connect-mapping"]')?.textContent).toContain("import { Button } from './Button'")
    expect(listCodeConnectMappings(doc.id)).toMatchObject([{
      nodeId: instance.id,
      componentId: button.id,
      label: 'React',
      componentName: 'Button',
    }])
    expect(editor?.state.doc).toBe(stateDoc)
    expect(editor?.state.version).toBe(versionBefore)
    expect(JSON.stringify(editor?.state.doc)).toBe(documentBefore)

    // Editing keeps the original mapping key and updates the stored fields.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-edit"]')?.click())
    expect(field<HTMLInputElement>('code-connect-component-name').value).toBe('Button')
    await setFieldValue(field<HTMLInputElement>('code-connect-component-name'), 'PrimaryButton')
    await setFieldValue(field<HTMLInputElement>('code-connect-source'), "import { PrimaryButton } from './PrimaryButton'")
    await act(async () => clickButton('Save changes').click())
    expect(listCodeConnectMappings(doc.id)[0].componentName).toBe('PrimaryButton')
    expect(document.querySelector('[data-testid="code-connect-mapping"]')?.textContent).toContain('PrimaryButton')

    // A duplicate node+label with different fields is refused like the local MCP map.
    await chooseTarget(instance.id)
    await setFieldValue(field<HTMLInputElement>('code-connect-label'), 'React')
    await setFieldValue(field<HTMLInputElement>('code-connect-component-name'), 'Duplicate')
    await setFieldValue(field<HTMLInputElement>('code-connect-source'), "import { Duplicate } from './Duplicate'")
    await act(async () => field<HTMLButtonElement>('code-connect-save').click())
    expect(document.querySelector('[data-testid="code-connect-error"]')?.textContent).toContain('already exists')
    expect(listCodeConnectMappings(doc.id)).toHaveLength(1)
    expect(document.querySelector('[data-testid="code-connect-error"]')?.getAttribute('role')).toBe('alert')

    // Missing fields are rejected with an accessible error before save.
    await chooseTarget(instance.id)
    await setFieldValue(field<HTMLInputElement>('code-connect-label'), '')
    await act(async () => field<HTMLButtonElement>('code-connect-save').click())
    expect(document.querySelector('[data-testid="code-connect-error"]')?.textContent).toContain('Framework / label is required')
    expect(field<HTMLInputElement>('code-connect-label').getAttribute('aria-invalid')).toBe('true')

    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-remove"]')?.click())
    expect(listCodeConnectMappings(doc.id)).toEqual([])
    expect(document.querySelector('[data-testid="code-connect-mappings-empty"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="code-connect-status"]')?.textContent).toContain('Removed from this session')
    expect(JSON.stringify(editor?.state.doc)).toBe(documentBefore)
  })

  test('Escape closes the dialog and returns focus to the opener', async () => {
    const { doc } = setupDocument()
    const current = makeEditor(doc)
    await render(<DevCodeConnectEntry editor={current} document={current.state.doc} selection={[doc.pages[0].children[0]]} locale="en" />)
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="dev-code-connect-open"]')
    expect(trigger).not.toBeNull()
    trigger?.focus()
    await act(async () => trigger?.click())
    expect(dialog()).not.toBeNull()
    await act(async () => {
      dialog()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  test('mounts in Dev Mode inspector with the selected component context', async () => {
    const { doc, button, instance } = setupDocument()
    const current = makeEditor(doc)
    await render(<DevInspector editor={current} document={current.state.doc} page={doc.pages[0].id} selection={[instance.id]} locale="en" />)
    const entry = document.querySelector<HTMLElement>('[data-testid="dev-code-connect"]')
    expect(entry?.textContent).toContain('Code Connect')
    expect(entry?.textContent).toContain('Button')
    expect(entry?.textContent).toContain('Instance')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-code-connect-open"]')?.click())
    expect(dialog()).not.toBeNull()
    expect(selectedTarget().dataset.value).toBe(instance.id)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-close"]')?.click())
    expect(dialog()).toBeNull()
    expect(button.name).toBe('Button')
  })
})

describe('Code Connect entries', () => {
  test('quick actions find Code Connect and 代码连接 and open the local panel', async () => {
    const { doc } = setupDocument()
    const current = makeEditor(doc)
    await render(<CodeConnectHost editor={current} />)
    const context = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
    const entries = commandSearchEntries(current, context, 'en')
    const row = entries.find(item => item.id === 'panel-code-connect')
    expect(row).toBeTruthy()
    expect(row?.label).toBe('Open Code Connect')
    expect(row?.aliases).toEqual(expect.arrayContaining(['code connect', '代码连接']))
    expect(filterCommandSearch(entries, 'Code Connect').some(item => item.id === 'panel-code-connect')).toBe(true)
    expect(filterCommandSearch(entries, '代码连接').some(item => item.id === 'panel-code-connect')).toBe(true)
    await act(async () => { await runCommandSearch(current, row!, context) })
    expect(dialog()).not.toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-close"]')?.click())
    expect(dialog()).toBeNull()

    const sketchEntries = commandSearchEntries(current, { ...context, profile: 'sketch-like', uiMode: 'sketch' }, 'zh-CN')
    expect(sketchEntries.some(item => item.id === 'panel-code-connect')).toBe(false)
  })

  test('plugin menu command and explicit open events reach the mounted host', async () => {
    const { doc, instance } = setupDocument()
    const current = makeEditor(doc)
    await render(<CodeConnectHost editor={current} />)
    const setMenu = vi.fn()
    const setPluginPanelView = vi.fn()
    const setPluginLaunch = vi.fn()
    const options = {
      editor: current,
      uiMode: 'figma' as const,
      setMenu,
      setPluginPanelView,
      setPluginLaunch,
      pluginLaunchToken: { current: 0 },
    }
    await act(async () => { expect(handleSketchPluginCommand('figma-code-connect', options)).toBe(true) })
    expect(setMenu).toHaveBeenCalledWith(false)
    expect(dialog()).not.toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-close"]')?.click())
    expect(dialog()).toBeNull()

    await act(async () => { requestOpenCodeConnect({ nodeId: instance.id }) })
    expect(dialog()).not.toBeNull()
    expect(selectedTarget().dataset.value).toBe(instance.id)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-close"]')?.click())
    expect(dialog()).toBeNull()
  })
})

describe('Code Connect persistent desktop host', () => {
  function installHost(host: Record<string, unknown>) {
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, codeConnect: host }
  }

  function persisted(nodeId: string, componentId: string, label: string, componentName: string, source: string) {
    return {
      id: `${nodeId}-${label}`, nodeId, componentId, label, componentName, source,
      snippet: '', documentRevision: 3, catalogRevision: 1, confirmed: false, confirmedRevision: null,
    }
  }

  async function flush() {
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
  }

  test('loads persisted mappings, saves and removes through the desktop host with persistent copy', async () => {
    const { doc, button, instance } = setupDocument()
    const current = makeEditor(doc)
    const first = persisted(button.id, button.id, 'React', 'PersistedButton', 'src/Persisted.tsx')
    const list = vi.fn(async () => ({ status: 'ok', mappings: [first] }))
    const save = vi.fn(async (payload: Record<string, unknown>) => ({
      status: 'ok', created: true,
      mapping: {
        id: 'saved-1', nodeId: payload.nodeId, componentId: payload.componentId, label: payload.label,
        componentName: payload.componentName, source: payload.source, snippet: payload.snippet ?? '',
        documentRevision: payload.documentRevision, catalogRevision: 2, confirmed: false, confirmedRevision: null,
      },
    }))
    const remove = vi.fn(async () => ({ status: 'ok', removed: true }))
    installHost({ list, save, remove })
    await render(<DevCodeConnectEntry editor={current} document={current.state.doc} selection={[instance.id]} locale="en" />)
    await flush()
    expect(list).toHaveBeenCalledWith({ documentId: doc.id })
    expect(document.querySelector('[data-testid="dev-code-connect"]')?.textContent).toContain('1 local Code Connect mapping')
    expect(document.querySelector('[data-testid="dev-code-connect"]')?.textContent?.includes('Session-local')).toBe(false)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-code-connect-open"]')?.click())
    await flush()
    expect(document.querySelector('[data-testid="code-connect-session-note"]')?.textContent).toContain('persist across app restarts')
    expect(document.querySelector('[data-testid="code-connect-session-note"]')?.textContent?.includes('not kept across app restarts')).toBe(false)
    expect(document.querySelector('[data-testid="code-connect-dialog"]')?.textContent).toContain('PersistedButton')
    expect(selectedTarget().dataset.value).toBe(instance.id)

    await setFieldValue(field<HTMLInputElement>('code-connect-label'), 'Vue')
    await setFieldValue(field<HTMLInputElement>('code-connect-component-name'), 'VueButton')
    await setFieldValue(field<HTMLInputElement>('code-connect-source'), 'src/Vue.tsx')
    await act(async () => field<HTMLButtonElement>('code-connect-save').click())
    await flush()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      documentId: doc.id, nodeId: instance.id, componentId: button.id, label: 'Vue',
      componentName: 'VueButton', source: 'src/Vue.tsx', documentRevision: current.state.version,
    }))
    expect(document.querySelector('[data-testid="code-connect-status"]')?.textContent).toContain('Saved locally')
    expect(document.querySelector('[data-testid="code-connect-mapping-count"]')?.textContent).toContain('2 / 200')
    expect(document.querySelector('[data-testid="code-connect-dialog"]')?.textContent).toContain('VueButton')

    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-remove"]')?.click())
    await flush()
    expect(remove).toHaveBeenCalledWith({ documentId: doc.id, nodeId: button.id, label: 'React' })
    expect(document.querySelector('[data-testid="code-connect-status"]')?.textContent).toContain('Removed from local mappings')
    expect(document.querySelector('[data-testid="code-connect-dialog"]')?.textContent?.includes('PersistedButton')).toBe(false)
    expect(listCodeConnectMappings(doc.id).map(mapping => mapping.label)).toEqual(['Vue'])
  })

  test('marks stale persisted mappings as invalid and keeps removal possible', async () => {
    const { doc, button, card, instance } = setupDocument()
    const current = makeEditor(doc)
    // The instance now points at Button, but the persisted mapping recorded Card.
    const stale = persisted(instance.id, card.id, 'React', 'StaleButton', 'src/Stale.tsx')
    const list = vi.fn(async () => ({ status: 'ok', mappings: [stale] }))
    const remove = vi.fn(async () => ({ status: 'ok', removed: true }))
    installHost({ list, save: vi.fn(), remove })
    await render(<DevCodeConnectEntry editor={current} document={current.state.doc} selection={[instance.id]} locale="en" />)
    await flush()
    expect(document.querySelector('[data-testid="dev-code-connect"]')?.textContent).toContain('0 local Code Connect mappings')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-code-connect-open"]')?.click())
    await flush()
    const mapping = document.querySelector<HTMLElement>('[data-testid="code-connect-mapping"]')
    expect(mapping?.getAttribute('data-stale')).toBe('true')
    expect(mapping?.querySelector('[data-testid="code-connect-mapping-stale"]')?.textContent).toContain('Stale')
    expect(mapping?.querySelector<HTMLButtonElement>('[data-testid="code-connect-edit"]')?.disabled).toBe(true)
    expect(document.querySelector('[data-testid="code-connect-mapping-count"]')?.textContent).toContain('1 / 200 (1 stale)')
    await act(async () => mapping?.querySelector<HTMLButtonElement>('[data-testid="code-connect-remove"]')?.click())
    await flush()
    expect(remove).toHaveBeenCalledWith({ documentId: doc.id, nodeId: instance.id, label: 'React' })
    expect(document.querySelector('[data-testid="code-connect-mappings-empty"]')?.textContent).toContain('no locally saved')
    expect(button.id).not.toBe(card.id)
  })

  test('shows localized zh-CN host error copy without leaking host paths', async () => {
    const { doc, instance } = setupDocument()
    const current = makeEditor(doc)
    installHost({
      list: vi.fn(async () => { throw new Error('/private/secret/code-connect.json') }),
      save: vi.fn(), remove: vi.fn(),
    })
    await render(<DevCodeConnectEntry editor={current} document={current.state.doc} selection={[instance.id]} locale="zh-CN" />)
    await flush()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-code-connect-open"]')?.click())
    await flush()
    const note = document.querySelector('[data-testid="code-connect-session-note"]')?.textContent ?? ''
    expect(note).toContain('重启应用后仍会保留')
    expect(note.includes('仅保存在本次应用会话内存中')).toBe(false)
    const error = document.querySelector('[data-testid="code-connect-error"]')?.textContent ?? ''
    expect(error).toContain('无法读取或写入本机')
    expect(error.includes('/private/secret')).toBe(false)
  })

  test('last-request-wins reload prevents an older async list from overwriting newer mappings', async () => {
    let resolveOld: (value: unknown) => void = () => {}
    let resolveNew: (value: unknown) => void = () => {}
    const oldList = new Promise(resolve => { resolveOld = resolve })
    const newList = new Promise(resolve => { resolveNew = resolve })
    let call = 0
    installHost({ list: vi.fn(() => (++call === 1 ? oldList : newList)), save: vi.fn(), remove: vi.fn() })
    const doc = blank('Race document')
    const firstLoad = loadCodeConnectMappings(doc.id)
    const secondLoad = loadCodeConnectMappings(doc.id)
    const button = componentNode('Button')
    const record = (label: string, componentName: string) => ({
      nodeId: button.id, componentId: button.id, label, componentName,
      source: `src/${componentName}.tsx`, snippet: '', documentRevision: 1,
    })
    resolveNew({ status: 'ok', mappings: [record('React', 'Newest')] })
    await secondLoad
    resolveOld({ status: 'ok', mappings: [record('React', 'Older')] })
    await firstLoad
    expect(listCodeConnectMappings(doc.id).map(mapping => mapping.componentName)).toEqual(['Newest'])
  })
})
