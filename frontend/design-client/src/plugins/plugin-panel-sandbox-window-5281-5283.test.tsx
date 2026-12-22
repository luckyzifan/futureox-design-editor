// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

type MockPlugin = {
  grant: string
  manifest: Record<string, unknown>
  files: Record<string, string>
}

function makeDesktop(plugins: MockPlugin[]) {
  const grants = new Map(plugins.map(plugin => [plugin.grant, plugin]))
  const state: {
    openUi: unknown[]
    closeUi: number
    message: ((message: { pluginMessage: unknown }) => void) | null
    closed: (() => void) | null
  } = { openUi: [], closeUi: 0, message: null, closed: null }
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: plugins.map(plugin => ({
          grant: plugin.grant,
          manifestText: JSON.stringify(plugin.manifest),
          id: String(plugin.manifest.id),
          name: String(plugin.manifest.name),
          displayName: String(plugin.manifest.name),
        })),
      }),
      read: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        const plugin = grants.get(grant)
        if (!plugin) return { status: 'error' as const, code: 'PLUGIN_GRANT', message: 'Plugin unavailable' }
        return {
          status: 'ok' as const,
          files: Object.fromEntries(paths.filter(path => path in plugin.files).map(path => [path, plugin.files[path]])),
        }
      },
      remove: async () => ({ status: 'ok' as const }),
      openUi: async (request: unknown) => {
        state.openUi.push(request)
        return { status: 'ok' as const }
      },
      closeUi: async () => {
        state.closeUi += 1
        return { status: 'ok' as const }
      },
      postUi: async () => ({ status: 'ok' as const }),
      resizeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async () => ({ status: 'ok' as const }),
      onUiMessage: (callback: (message: { pluginMessage: unknown }) => void) => {
        state.message = callback
        return () => { if (state.message === callback) state.message = null }
      },
      onUiClosed: (callback: () => void) => {
        state.closed = callback
        return () => { if (state.closed === callback) state.closed = null }
      },
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  return { desktop, state }
}

function button(label: string) {
  return [...document.querySelectorAll('button')]
    .find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function row(name: string) {
  return [...document.querySelectorAll('.plugin-local-list li')]
    .find(item => item.textContent?.includes(name))
}

function rowButton(name: string, label: string) {
  return [...(row(name)?.querySelectorAll('button') ?? [])]
    .find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function pressEscape(target: EventTarget) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

async function renderPanel(desktop: DesktopBridge, current: Editor, onClose?: () => void) {
  await act(async () => {
    root?.render(<PluginPanel editor={current} desktop={desktop} onClose={onClose ?? (() => {})} />)
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(buttonElement: HTMLButtonElement | undefined) {
  expect(buttonElement).toBeTruthy()
  await act(async () => { buttonElement!.click() })
}

const labeledRectanglesRoot = resolve(process.cwd(), 'plugins/labeled-rectangles')
const labeledRectangles: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005281',
  manifest: JSON.parse(readFileSync(resolve(labeledRectanglesRoot, 'manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(labeledRectanglesRoot, 'code.js'), 'utf8'),
    'ui.html': readFileSync(resolve(labeledRectanglesRoot, 'ui.html'), 'utf8'),
  },
}

const sortItCode = readFileSync(
  resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/community/figma-sort-it/code.ts'),
  'utf8',
)
const sortIt: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005283',
  manifest: JSON.parse(readFileSync(
    resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/community/figma-sort-it/manifest.json'),
    'utf8',
  )) as Record<string, unknown>,
  files: { 'code.js': sortItCode },
}

test('#5281 Labeled rectangles command launch, Create, UI Close, and window X recovery', async () => {
  const current = new Editor(blank('Labeled rectangles panel'))
  editor = current
  const { desktop, state } = makeDesktop([labeledRectangles])
  let closed = 0
  await renderPanel(desktop, current, () => { closed += 1 })
  await vi.waitFor(() => expect(rowButton('Labeled rectangles', 'Run')).toBeTruthy())

  await click(rowButton('Labeled rectangles', 'Run'))
  await vi.waitFor(() => expect(button('Create labeled rectangles')).toBeTruthy())
  expect(button('Stop plugin')?.disabled).toBe(true)
  await click(button('Create labeled rectangles'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  await vi.waitFor(() => expect(Object.values(current.authoredDocument.nodes).filter(item => item.kind === 'rectangle')).toHaveLength(3))
  expect(button('Stop plugin')?.disabled).toBe(false)

  const rectanglesBeforeCreate = Object.values(current.authoredDocument.nodes).filter(item => item.kind === 'rectangle').length
  await act(async () => { state.message?.({ pluginMessage: { type: 'create', label: 'Note', count: 3 } }) })
  await vi.waitFor(() => {
    expect(Object.values(current.authoredDocument.nodes).filter(item => item.kind === 'rectangle')).toHaveLength(rectanglesBeforeCreate + 3)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Created 3 labels')
  })
  expect(button('Stop plugin')?.disabled).toBe(false)

  // The plugin UI's own Close button posts { type: 'cancel' }; the plugin
  // calls figma.closePlugin('Closed') and the host must close the sandbox
  // window and restore the manager rows.
  const closesBeforeUiClose = state.closeUi
  await act(async () => { state.message?.({ pluginMessage: { type: 'cancel' } }) })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('Closed'))
  expect(state.closeUi).toBeGreaterThan(closesBeforeUiClose)
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Labeled rectangles', 'Run')?.disabled).toBe(false)
  expect(rowButton('Labeled rectangles', 'Remove')?.disabled).toBe(false)

  // Closing the sandbox window via its OS/titlebar X while the plugin is
  // still open must also end the run and restore the manager.
  await click(rowButton('Labeled rectangles', 'Run'))
  await vi.waitFor(() => expect(button('Create labeled rectangles')).toBeTruthy())
  await click(button('Create labeled rectangles'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(2))
  await vi.waitFor(() => expect(state.closed).not.toBeNull())
  await act(async () => { state.closed?.() })
  await vi.waitFor(() => expect(button('Stop plugin')?.disabled).toBe(true))
  expect(rowButton('Labeled rectangles', 'Run')?.disabled).toBe(false)
  expect(rowButton('Labeled rectangles', 'Remove')?.disabled).toBe(false)

  await click(document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!)
  expect(closed).toBe(1)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
})

test('#5283 Sort It command selection completes sorting, reports the result, and restores the manager', async () => {
  const doc = blank('Sort It panel')
  const layers = ['Layer 3', 'Layer 1', 'Layer 2'].map((name, index) => {
    const rect = node('rectangle', index * 20, 0, 16, 16)
    rect.name = name
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    return rect
  })
  const current = new Editor(doc)
  current.select(layers.map(item => item.id))
  editor = current
  const { desktop } = makeDesktop([sortIt])
  let closed = 0
  await renderPanel(desktop, current, () => { closed += 1 })
  await vi.waitFor(() => expect(rowButton('Sort It', 'Run')).toBeTruthy())

  await click(rowButton('Sort It', 'Run'))
  await vi.waitFor(() => {
    expect(button('Sort A-Z')).toBeTruthy()
    expect(button('Sort Z-A')).toBeTruthy()
  })
  expect(button('Stop plugin')?.disabled).toBe(true)
  await click(button('Sort A-Z'))
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('Successfully sorted!'))
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Sort It', 'Run')?.disabled).toBe(false)
  expect(rowButton('Sort It', 'Remove')?.disabled).toBe(false)
  expect(current.authoredDocument.pages[0].children.map(id => current.authoredDocument.nodes[id].name))
    .toEqual(['Layer 3', 'Layer 2', 'Layer 1'])

  // A second command resolution on the same run path must not leave stale
  // running state behind.
  await click(rowButton('Sort It', 'Run'))
  await vi.waitFor(() => expect(button('Sort Z-A')).toBeTruthy())
  await click(button('Sort Z-A'))
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('Successfully sorted!'))
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Sort It', 'Run')?.disabled).toBe(false)
  expect(rowButton('Sort It', 'Remove')?.disabled).toBe(false)
  expect(current.authoredDocument.pages[0].children.map(id => current.authoredDocument.nodes[id].name))
    .toEqual(['Layer 1', 'Layer 2', 'Layer 3'])

  await click(document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!)
  expect(closed).toBe(1)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
})
