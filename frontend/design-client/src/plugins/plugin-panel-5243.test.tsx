// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const reattachGrant = '00000000-0000-4000-8000-000000000524'
const secondGrant = '00000000-0000-4000-8000-000000000525'
const sketchGrant = '00000000-0000-4000-8000-000000000526'
const reattachManifest = JSON.stringify({
  name: 'Reattach Instance', id: '741415678427267506', api: '1.0.0', main: 'code.js',
})
const secondManifest = JSON.stringify({
  name: 'Second Plugin', id: 'local.second.5243', api: '1.0.0', main: 'code.js',
})
const sketchManifest = JSON.stringify({
  name: 'Sketch Prompt',
  identifier: 'sketch.ui.prompt.5243',
  commands: [{ identifier: 'ask', name: 'Ask', script: 'ask.js', handler: 'onRun' }],
})
const reattachCode = readFileSync(
  resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/community/reattach-instance/code.js'),
  'utf8',
)
const sketchPromptCode = `
  const sketch = require('sketch')
  const UI = require('sketch/ui')
  function onRun() {
    UI.getInputFromUser('Badge label?', { initialValue: 'New' }, function (err, value) {
      const page = sketch.getSelectedDocument().selectedPage
      new sketch.ShapePath({ parent: page, name: err ? 'cancelled-prompt' : 'confirmed:' + value, frame: { x: 0, y: 0, width: 64, height: 24 } })
      figma.closePlugin('prompt done')
    })
  }
`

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

function makeEditor(title = 'Reattach panel') {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

function makeDesktop(): DesktopBridge {
  return {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [
          { grant: reattachGrant, manifestText: reattachManifest },
          { grant: secondGrant, manifestText: secondManifest },
          { grant: sketchGrant, manifestText: sketchManifest, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['ask.js'] },
        ],
      }),
      read: async ({ grant }: { grant: string }) => {
        if (grant === reattachGrant) return { status: 'ok' as const, files: { 'code.js': reattachCode } }
        if (grant === sketchGrant) return { status: 'ok' as const, files: { 'ask.js': sketchPromptCode } }
        return {
          status: 'ok' as const,
          files: { 'code.js': "figma.createRectangle().name = 'second-ran'; figma.closePlugin('second done')" },
        }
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
}

function Harness({ desktop, editor, opener, onClosed }: {
  desktop: DesktopBridge
  editor: Editor
  opener?: HTMLElement | null
  onClosed?: () => void
}) {
  const [open, setOpen] = useState(true)
  const [launch] = useState<{ grant: string; token: number } | null>(null)
  return (
    <>
      <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>reopen</button>
      <PluginPanel
        editor={editor}
        desktop={desktop}
        open={open}
        launch={launch}
        returnFocus={opener}
        onClose={() => { setOpen(false); onClosed?.() }}
      />
    </>
  )
}

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

async function renderPanel(desktop = makeDesktop(), editor = makeEditor(), opener?: HTMLElement | null, onClosed?: () => void) {
  await act(async () => {
    root?.render(<Harness desktop={desktop} editor={editor} opener={opener} onClosed={onClosed} />)
  })
  await vi.waitFor(() => expect(document.body.textContent).toContain(interfacePreference.getSnapshot().uiMode === 'sketch' ? 'Sketch Prompt' : 'Reattach Instance'))
  return { desktop, editor }
}

test('Reattach Instance with no selected frame reports the message, resets running, and allows retry after reopen', async () => {
  const editor = makeEditor()
  const desktop = makeDesktop()
  const opener = document.createElement('button')
  opener.textContent = 'Plugins opener'
  document.body.append(opener)
  let closed = 0
  await renderPanel(desktop, editor, opener, () => { closed += 1 })

  const reattach = [...document.querySelectorAll('.plugin-local-list li')]
    .find(row => row.textContent?.includes('Reattach Instance'))
    ?.querySelector('button')
  expect(reattach?.textContent).toBe('Run')
  await act(async () => { reattach?.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Select frames you want to replace with instances')
  })
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run sample plugin')?.disabled).toBe(false)
  expect([...document.querySelectorAll('.plugin-local-list button')].filter(item => item.textContent === 'Run')
    .every(item => !(item as HTMLButtonElement).disabled)).toBe(true)

  const secondRow = [...document.querySelectorAll('.plugin-local-list li')]
    .find(row => row.textContent?.includes('Second Plugin'))
  await act(async () => { secondRow?.querySelector('button')?.click() })
  await vi.waitFor(() => {
    expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'second-ran')).toBe(true)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('second done')
  })
  expect(button('Stop plugin')?.disabled).toBe(true)

  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.activeElement).toBe(opener)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')?.click() })
  expect(document.querySelector('.plugin-panel')).toBeTruthy()
  const retry = [...document.querySelectorAll('.plugin-local-list li')]
    .find(row => row.textContent?.includes('Reattach Instance'))
    ?.querySelector('button')
  expect(retry?.disabled).toBe(false)
  await act(async () => { retry?.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Select frames you want to replace with instances')
    expect(button('Stop plugin')?.disabled).toBe(true)
  })
  opener.remove()
})

test('Stop cancels an unresolved host prompt without hidden mutation and the plugin can run again', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = makeEditor('Sketch prompt stop')
  await renderPanel(makeDesktop(), editor)
  const promptRow = () => [...document.querySelectorAll('.plugin-local-list li')]
    .find(row => row.textContent?.includes('Sketch Prompt'))
  await act(async () => { promptRow()?.querySelector('button')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  expect(button('Stop plugin')?.disabled).toBe(false)
  await act(async () => { button('Stop plugin')?.click() })
  expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(Object.values(editor.state.doc.nodes).map(node => node.name)).not.toContain('cancelled-prompt')

  await act(async () => { promptRow()?.querySelector('button')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-prompt-confirm"]')?.click() })
  await vi.waitFor(() => {
    expect(Object.values(editor.state.doc.nodes).map(node => node.name)).toContain('confirmed:New')
    expect(document.querySelector('[role="status"]')?.textContent).toBe('prompt done')
    expect(button('Stop plugin')?.disabled).toBe(true)
  }, { timeout: 20_000 })
})

test('Close stops an unanswered prompt, resets running on reopen, and Escape closes from detached focus', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = makeEditor('Sketch prompt close')
  let closed = 0
  await renderPanel(makeDesktop(), editor, null, () => { closed += 1 })
  const promptRow = () => [...document.querySelectorAll('.plugin-local-list li')]
    .find(row => row.textContent?.includes('Sketch Prompt'))
  await act(async () => { promptRow()?.querySelector('button')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(Object.values(editor.state.doc.nodes).map(node => node.name)).not.toContain('cancelled-prompt')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')?.click() })
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect([...document.querySelectorAll('.plugin-local-list button')].filter(item => item.textContent === 'Run')
    .every(item => !(item as HTMLButtonElement).disabled)).toBe(true)

  ;(document.activeElement as HTMLElement | null)?.blur()
  expect(document.activeElement).toBe(document.body)
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})

test('Escape cancels a focused prompt without hanging and document switch stops a pending prompt', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = makeEditor('Sketch prompt escape')
  await renderPanel(makeDesktop(), editor)
  const promptRow = () => [...document.querySelectorAll('.plugin-local-list li')]
    .find(row => row.textContent?.includes('Sketch Prompt'))
  await act(async () => { promptRow()?.querySelector('button')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  const prompt = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-input"]')
  expect(prompt).toBeTruthy()
  await act(async () => {
    prompt?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
    expect(Object.values(editor.state.doc.nodes).map(node => node.name)).toContain('cancelled-prompt')
  }, { timeout: 20_000 })
  expect(document.querySelector('.plugin-panel')).toBeTruthy()

  await act(async () => { promptRow()?.querySelector('button')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
  await act(async () => { editor.load(blank('Other document')) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
    expect(button('Stop plugin')?.disabled).toBe(true)
  }, { timeout: 20_000 })
})
