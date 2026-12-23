// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const grant = '11111111-1111-4111-8111-111111111525'
let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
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
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(title: string) {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function pressEscape(target: EventTarget) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

function Harness({ desktop, editor, trigger }: { desktop: DesktopBridge; editor: Editor; trigger: HTMLButtonElement }) {
  const [open, setOpen] = useState(true)
  return <PluginPanel editor={editor} desktop={desktop} open={open} returnFocus={trigger} onClose={() => setOpen(false)} />
}

function socketDesktop(manifest: object, files: Record<string, string>, overrides: Record<string, unknown> = {}) {
  const manifestText = JSON.stringify(manifest)
  const state = { openUi: 0, closeUi: 0 }
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async ({ paths }: { paths: string[] }) => ({
        status: 'ok' as const,
        files: Object.fromEntries(paths.map(path => [path, files[path] ?? ''])),
      }),
      storage: {
        begin: async () => ({ status: 'ok' as const, token: 'lease' }),
        call: async () => ({ status: 'ok' as const, value: null }),
        end: async () => ({ status: 'ok' as const }),
      },
      openUi: async () => { state.openUi += 1; return { status: 'ok' as const } },
      closeUi: async () => { state.closeUi += 1; return { status: 'ok' as const } },
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      ...overrides,
    },
  } as unknown as DesktopBridge
  return { desktop, state }
}

async function renderPanel(desktop: DesktopBridge, editor: Editor, trigger: HTMLButtonElement) {
  await act(async () => { root?.render(<Harness desktop={desktop} editor={editor} trigger={trigger} />) })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

test('#5251 layout-kit without showUI reports its result, updates the document, and Close dismisses the manager', async () => {
  const pluginRoot = existsSync(resolve(process.cwd(), 'plugins/layout-kit'))
    ? resolve(process.cwd(), 'plugins/layout-kit')
    : resolve(process.cwd(), 'frontend/design-client/plugins/layout-kit')
  const manifestText = readFileSync(resolve(pluginRoot, 'manifest.json'), 'utf8')
  const files = {
    'code.js': readFileSync(resolve(pluginRoot, 'code.js'), 'utf8'),
    'ui.html': readFileSync(resolve(pluginRoot, 'ui.html'), 'utf8'),
  }
  const { desktop, state } = socketDesktop(JSON.parse(manifestText), files)
  const editor = makeEditor('Layout kit 5251')
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  const before = editor.state.version
  await renderPanel(desktop, editor, trigger)
  const run = button('Run')
  expect(run).toBeTruthy()
  await act(async () => { run!.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('layout-kit')
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'Board')).toBe(true)
  })
  expect(editor.state.version).not.toBe(before)
  expect(state.openUi).toBe(0)
  expect(state.closeUi).toBe(0)
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run')?.disabled).toBe(false)

  const close = document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!
  await act(async () => { close.click() })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#5251 a no-UI plugin ending without closePlugin shows an explicit finished result and Escape closes from BODY focus', async () => {
  const { desktop, state } = socketDesktop(
    { name: 'Silent walker', id: 'local.silent.5251', api: '1.0.0', main: 'code.js', editorType: ['figma'] },
    { 'code.js': "figma.createRectangle().name = 'Silent rect'" },
  )
  const editor = makeEditor('Silent completion 5251')
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  await renderPanel(desktop, editor, trigger)
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Plugin finished: Silent walker')
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'Silent rect')).toBe(true)
  })
  expect(state.closeUi).toBe(0)
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run')?.disabled).toBe(false)
  document.body.focus()
  await act(async () => { pressEscape(document.body) })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#5251 a failed no-UI plugin clears stale status and Escape closes from BODY focus', async () => {
  const { desktop } = socketDesktop(
    { name: 'Broken plugin', id: 'local.broken.5251', api: '1.0.0', main: 'code.js', editorType: ['figma'] },
    { 'code.js': "throw new Error('5251 boom')" },
  )
  const editor = makeEditor('Failed plugin 5251')
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  await renderPanel(desktop, editor, trigger)
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('5251 boom'))
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run')?.disabled).toBe(false)
  await act(async () => { pressEscape(document.body) })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#5251 Close dismisses the manager after a plugin error so the canvas is reachable again', async () => {
  const { desktop } = socketDesktop(
    { name: 'Broken plugin 2', id: 'local.broken2.5251', api: '1.0.0', main: 'code.js', editorType: ['figma'] },
    { 'code.js': "throw new Error('5251 second boom')" },
  )
  const editor = makeEditor('Failed close 5251')
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  await renderPanel(desktop, editor, trigger)
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('5251 second boom'))
  const close = document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!
  await act(async () => { close.click() })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#5251 Stop ends a running no-UI plugin, restores row controls, and Escape closes from BODY focus', async () => {
  const { desktop, state } = socketDesktop(
    { name: 'Waiting plugin', id: 'local.waiting.5251', api: '1.0.0', main: 'code.js', editorType: ['figma'] },
    { 'code.js': "figma.on('documentchange', function () {}); figma.notify('waiting for edit')" },
  )
  const editor = makeEditor('Stop state 5251')
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  await renderPanel(desktop, editor, trigger)
  await act(async () => { button('Run')!.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('waiting for edit'))
  expect(button('Stop plugin')?.disabled).toBe(false)
  expect(button('Run')?.disabled).toBe(true)
  expect(state.closeUi).toBe(0)
  await act(async () => { button('Stop plugin')!.click() })
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run')?.disabled).toBe(false)
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(state.closeUi).toBe(0)
  document.body.focus()
  await act(async () => { pressEscape(document.body) })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#5251 Escape cancels a pending prompt before closing the manager even when focus fell to BODY', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const manifest = {
    name: 'Prompt Echo 5251',
    identifier: 'sketch.ui.prompt.5251',
    commands: [{ identifier: 'ask', name: 'Ask', script: 'ask.js', handler: 'onRun' }],
  }
  const script = `
    const sketch = require('sketch')
    const UI = require('sketch/ui')
    function onRun() {
      UI.getInputFromUser('Cancel label?', { initialValue: 'New' }, function (err, value) {
        const page = sketch.getSelectedDocument().selectedPage
        new sketch.ShapePath({ parent: page, name: err ? 'cancelled-prompt-5251' : 'confirmed:' + value, frame: { x: 0, y: 0, width: 64, height: 24 } })
      })
    }
  `
  const editor = makeEditor('Prompt cancel 5251')
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  let closed = 0
  await act(async () => {
    root?.render(<PluginPanel editor={editor} returnFocus={trigger} onClose={() => { closed += 1 }} />)
  })
  const bytes = zipSync({
    'Prompt5251.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
    'Prompt5251.sketchplugin/Contents/Sketch/ask.js': strToU8(script),
  })
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')!
  const copy = bytes.slice()
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'prompt.zip', arrayBuffer: async () => copy.buffer }] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  document.body.focus()
  await act(async () => { pressEscape(document.body) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'cancelled-prompt-5251')).toBe(true)
  }, { timeout: 20_000 })
  expect(closed).toBe(0)
  expect(document.querySelector('.plugin-panel')).toBeTruthy()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(1)
})
