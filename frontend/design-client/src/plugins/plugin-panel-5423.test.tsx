// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runningGrant = '00000000-0000-4000-8000-000000005423'
const queuedGrant = '00000000-0000-4000-8000-000000005424'
const idleGrant = '00000000-0000-4000-8000-000000005425'
const raceGrant = '00000000-0000-4000-8000-000000005426'

const runningManifest = JSON.stringify({
  name: 'Running A', id: 'local.running.a.5423', api: '1.0.0', main: 'code.js', ui: 'ui.html',
  editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
})
const queuedManifest = JSON.stringify({
  name: 'Queued B', id: 'local.queued.b.5423', api: '1.0.0', main: 'code.js',
  editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
  menu: [{ name: 'Create One', command: 'one' }, { name: 'Create Two', command: 'two' }],
})
const idleManifest = JSON.stringify({
  name: 'Idle C', id: 'local.idle.c.5423', api: '1.0.0', main: 'code.js',
  editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
})
const raceManifest = JSON.stringify({
  name: 'Race C', id: 'local.race.c.5423', api: '1.0.0', main: 'code.js',
  editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
  menu: [{ name: 'Race One', command: 'race' }],
})

const runningCode = `
  figma.showUI(__html__, { width: 240, height: 160 })
  figma.ui.onmessage = function (message) {
    if (message.type === 'finish') figma.closePlugin('A done')
  }
`
const queuedCode = `
  figma.on('run', function (event) {
    figma.createRectangle().name = 'B:' + event.command
    figma.closePlugin('B done')
  })
`
const idleCode = "figma.closePlugin('C done')"

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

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
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor() {
  const editor = new Editor(blank('Concurrency panel 5423'))
  editors.push(editor)
  return editor
}

function row(name: string) {
  return [...document.querySelectorAll('.plugin-local-list li')]
    .find(item => item.textContent?.includes(name))
}

function rowButton(name: string, label: string) {
  return [...(row(name)?.querySelectorAll('button') ?? [])]
    .find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

test('#5423 idle plugins stay removable while another plugin runs', async () => {
  const installed = [
    { grant: runningGrant, manifestText: runningManifest },
    { grant: queuedGrant, manifestText: queuedManifest },
    { grant: idleGrant, manifestText: idleManifest },
  ]
  const removed: string[] = []
  const state = { closeUi: 0, openUi: 0 }
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: installed.filter(plugin => !removed.includes(plugin.grant)) }),
      read: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        if (grant === runningGrant) {
          return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path === 'code.js' ? path : path, path === 'code.js' ? runningCode : '<p>A</p>'])) }
        }
        return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, queuedCode])) }
      },
      remove: async ({ grant }: { grant: string }) => {
        removed.push(grant)
        return { status: 'ok' as const, id: 'local.idle.c.5423', name: 'Idle C' }
      },
      openUi: async () => { state.openUi += 1; return { status: 'ok' as const } },
      closeUi: async () => { state.closeUi += 1; return { status: 'ok' as const } },
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor()
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => expect(rowButton('Running A', 'Run')).toBeTruthy())

  await act(async () => { rowButton('Running A', 'Run')?.click() })
  await vi.waitFor(() => {
    expect(button('Stop plugin')?.disabled).toBe(false)
    expect(state.openUi).toBe(1)
  })
  expect(rowButton('Running A', 'Remove')?.disabled).toBe(true)
  expect(rowButton('Idle C', 'Remove')?.disabled).toBe(false)
  expect(rowButton('Queued B', 'Remove')?.disabled).toBe(false)

  await act(async () => { rowButton('Idle C', 'Remove')?.click() })
  expect(document.querySelector('[data-testid="plugin-remove-confirm"]')).toBeTruthy()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-confirm"]')?.click() })
  await vi.waitFor(() => expect(removed).toEqual([idleGrant]))
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
  expect(button('Stop plugin')?.disabled).toBe(false)
  expect(state.closeUi).toBe(0)
  expect(rowButton('Running A', 'Remove')?.disabled).toBe(true)
})

test('#5423 launching a multi-command plugin keeps the running plugin until a command is confirmed', async () => {
  const state = { closeUi: 0, openUi: 0 }
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [
          { grant: runningGrant, manifestText: runningManifest },
          { grant: queuedGrant, manifestText: queuedManifest },
        ],
      }),
      read: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        if (grant === runningGrant) {
          return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, path === 'code.js' ? runningCode : '<p>A</p>'])) }
        }
        return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, queuedCode])) }
      },
      openUi: async () => { state.openUi += 1; return { status: 'ok' as const } },
      closeUi: async () => { state.closeUi += 1; return { status: 'ok' as const } },
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor()
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => expect(rowButton('Running A', 'Run')).toBeTruthy())

  await act(async () => { rowButton('Running A', 'Run')?.click() })
  await vi.waitFor(() => {
    expect(button('Stop plugin')?.disabled).toBe(false)
    expect(state.openUi).toBe(1)
  })

  // The queued plugin has a command menu, so its Run control can open the
  // chooser without stopping A first.
  expect(rowButton('Queued B', 'Run')?.disabled).toBe(false)
  await act(async () => { rowButton('Queued B', 'Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')).toBeTruthy())
  expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Create One')
  expect(button('Stop plugin')?.disabled).toBe(false)
  expect(state.closeUi).toBe(0)
  expect(Object.values(editor.state.doc.nodes).some(node => node.name.startsWith('B:'))).toBe(false)

  // Cancelling the command chooser must leave the running plugin untouched.
  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-command-list .dialog-btn')?.click() })
  expect(document.querySelector('.plugin-command-list')).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(false)
  expect(state.closeUi).toBe(0)

  // Confirming a command is the switch point: A stops and B runs.
  await act(async () => { rowButton('Queued B', 'Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')).toBeTruthy())
  const second = [...document.querySelectorAll('.plugin-command-list button')]
    .find(item => item.textContent === 'Create Two') as HTMLButtonElement | undefined
  await act(async () => { second?.click() })
  await vi.waitFor(() => {
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'B:two')).toBe(true)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('B done')
    expect(button('Stop plugin')?.disabled).toBe(true)
  })
  expect(state.closeUi).toBeGreaterThanOrEqual(1)
})

test('#5423 a stale launch cannot swallow the newer request and stopping A does not cancel a queued launch', async () => {
  const readResolvers = new Map<string, Array<(value: { status: 'ok'; files: Record<string, string> }) => void>>()
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [
          { grant: runningGrant, manifestText: runningManifest },
          { grant: queuedGrant, manifestText: queuedManifest },
          { grant: raceGrant, manifestText: raceManifest },
        ],
      }),
      read: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        if (grant === runningGrant) {
          return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, path === 'code.js' ? runningCode : '<p>A</p>'])) }
        }
        return await new Promise<{ status: 'ok'; files: Record<string, string> }>(resolve => {
          const queue = readResolvers.get(grant) ?? []
          queue.push(resolve)
          readResolvers.set(grant, queue)
        })
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = makeEditor()
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => expect(rowButton('Running A', 'Run')).toBeTruthy())

  await act(async () => { rowButton('Running A', 'Run')?.click() })
  await vi.waitFor(() => expect(button('Stop plugin')?.disabled).toBe(false))

  // Start B, then C while B's manifest read is still pending. Latest wins.
  await act(async () => { rowButton('Queued B', 'Run')?.click() })
  await vi.waitFor(() => expect(readResolvers.get(queuedGrant)?.length).toBe(1))
  await act(async () => { rowButton('Race C', 'Run')?.click() })
  await vi.waitFor(() => expect(readResolvers.get(raceGrant)?.length).toBe(1))
  await act(async () => {
    readResolvers.get(queuedGrant)?.[0]({ status: 'ok', files: { 'code.js': queuedCode } })
    await Promise.resolve()
  })
  expect(document.querySelector('.plugin-command-list')).toBeNull()
  await act(async () => {
    readResolvers.get(raceGrant)?.[0]({ status: 'ok', files: { 'code.js': queuedCode.replace('event.command', '"race"') } })
  })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Race One'))
  expect(document.querySelector('.plugin-command-list')?.textContent).not.toContain('Create One')
  expect(button('Stop plugin')?.disabled).toBe(false)

  // Queue B while A still runs, then stop A before B's read resolves.
  // Stopping A must not invalidate B's pending launch request.
  await act(async () => { rowButton('Queued B', 'Run')?.click() })
  await vi.waitFor(() => expect(readResolvers.get(queuedGrant)?.length).toBe(2))
  await act(async () => { button('Stop plugin')?.click() })
  expect(button('Stop plugin')?.disabled).toBe(true)
  await act(async () => {
    readResolvers.get(queuedGrant)?.[1]({ status: 'ok', files: { 'code.js': queuedCode } })
  })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Create One'))
})
