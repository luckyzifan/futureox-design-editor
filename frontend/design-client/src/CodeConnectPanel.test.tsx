import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CodeConnectHost, DevCodeConnectEntry } from './CodeConnectPanel'
import { DevInspector } from './DevInspector'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { clearCodeConnectStore, listCodeConnectMappings, requestOpenCodeConnect } from './code-connect'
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

async function setFieldValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const view = element.ownerDocument.defaultView
    if (!view) throw new Error('Missing window')
    const proto = element.tagName === 'SELECT' ? view.HTMLSelectElement.prototype
      : element.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype
        : view.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new view.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    element.dispatchEvent(new view.Event('change', { bubbles: true }))
  })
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
    expect(field<HTMLSelectElement>('code-connect-target-select').value).toBe(instance.id)
    expect(field<HTMLSelectElement>('code-connect-target-select').querySelector(`option[value="${button.id}"]`)).not.toBeNull()
    expect(listCodeConnectMappings(doc.id)).toEqual([])
  })

  test('adds, edits, validates, and removes mappings without mutating the design document', async () => {
    const { doc, button, instance } = await openFromDevEntry()
    const stateDoc = editor!.state.doc
    const documentBefore = JSON.stringify(stateDoc)
    const versionBefore = editor?.state.version
    expect(field<HTMLSelectElement>('code-connect-target-select').value).toBe(instance.id)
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
    await setFieldValue(field<HTMLSelectElement>('code-connect-target-select'), instance.id)
    await setFieldValue(field<HTMLInputElement>('code-connect-label'), 'React')
    await setFieldValue(field<HTMLInputElement>('code-connect-component-name'), 'Duplicate')
    await setFieldValue(field<HTMLInputElement>('code-connect-source'), "import { Duplicate } from './Duplicate'")
    await act(async () => field<HTMLButtonElement>('code-connect-save').click())
    expect(document.querySelector('[data-testid="code-connect-error"]')?.textContent).toContain('already exists')
    expect(listCodeConnectMappings(doc.id)).toHaveLength(1)
    expect(document.querySelector('[data-testid="code-connect-error"]')?.getAttribute('role')).toBe('alert')

    // Missing fields are rejected with an accessible error before save.
    await setFieldValue(field<HTMLSelectElement>('code-connect-target-select'), instance.id)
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
    expect(field<HTMLSelectElement>('code-connect-target-select').value).toBe(instance.id)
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
    expect(field<HTMLSelectElement>('code-connect-target-select').value).toBe(instance.id)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-close"]')?.click())
    expect(dialog()).toBeNull()
  })
})
