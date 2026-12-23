// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  mount.remove()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === text)
  expect(button, `button "${text}"`).toBeTruthy()
  return button as HTMLButtonElement
}

async function renderPanel(desktop: DesktopBridge, editor: Editor) {
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
}

async function waitForUi(check: () => void) {
  const deadline = Date.now() + 20_000
  while (true) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    try {
      check()
      return
    } catch (error) {
      if (Date.now() > deadline) throw error
    }
  }
}

const manifest = {
  name: 'Content Generator',
  identifier: 'com.sketchapp.tcarpeev.contentgenerator',
  version: '1.2',
  commands: [
    { identifier: 'insta', name: 'Instagram', script: 'Images/Ig Keywords.js', handler: 'onRun' },
    { identifier: 'numbers-numbers', name: 'Pure numbers', script: 'Numbers/Pure numbers.js', handler: 'onRun' },
  ],
}
const repairedManifest = {
  ...manifest,
  commands: manifest.commands.map(command => command.identifier === 'insta'
    ? { ...command, script: 'Images/IG Keywords.js' }
    : command),
}
const actualScripts: Record<string, string> = {
  'Images/IG Keywords.js': "function onRun() { require('sketch/ui').message('ig-stub') }",
  'Numbers/Pure numbers.js': "function onRun() { require('sketch/ui').message('numbers-local') }",
}

test('#5535 desktop folder import waits for explicit case-repair confirmation before installing', async () => {
  const grant = '00000000-0000-4000-8000-000000005535'
  const pickCalls: unknown[] = []
  let installed = false
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: installed ? [{
          grant,
          manifestText: JSON.stringify(repairedManifest),
          manifestPath: 'Contents/Sketch/manifest.json',
          // Simulate a host scan list truncated below the full declared set.
          sketchFiles: ['Images/IG Keywords.js'],
        }] : [],
      }),
      pick: async (request?: unknown) => {
        pickCalls.push(request)
        const repairSketchCase = !!request && typeof request === 'object' &&
          (request as { repairSketchCase?: unknown }).repairSketchCase === true
        if (repairSketchCase) {
          installed = true
          return {
            status: 'ok' as const,
            grant,
            manifestText: JSON.stringify(repairedManifest),
            displayName: 'Content Generator',
            manifestPath: 'Contents/Sketch/manifest.json',
            sketchFiles: ['Images/IG Keywords.js'],
          }
        }
        return {
          status: 'error' as const,
          code: 'PLUGIN_INSTALL_SKETCH_CASE_REPAIR',
          message: 'The Sketch plugin manifest has case-mismatched script paths.',
        }
      },
      read: async ({ paths }: { paths: string[] }) => ({
        status: 'ok' as const,
        files: Object.fromEntries(paths.map(path => [path, actualScripts[path] ?? ''])),
      }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = new Editor(blank('Panel case repair #5535'))
  editors.push(editor)
  await renderPanel(desktop, editor)
  await waitForUi(() => expect(buttonByText('Load plugin folder…')).toBeTruthy())

  await act(async () => { buttonByText('Load plugin folder…').click() })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')).toBeTruthy())
  expect(pickCalls).toEqual([undefined])
  expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')?.textContent).toContain('Repair Sketch script path case')
  expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')?.textContent).toContain('original package is not modified')

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-sketch-case-repair-confirm"]')?.click() })
  await waitForUi(() => {
    expect(pickCalls).toEqual([undefined, { repairSketchCase: true }])
    expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')).toBeNull()
    expect(document.body.textContent).toContain('Pure numbers')
  })
  await act(async () => { buttonByText('Pure numbers').click() })
  await waitForUi(() => {
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
    expect(document.querySelector('[role="status"]')?.textContent).toBe('numbers-local')
  })
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
})

test('#5535 archive import shows mapped paths and runs only after explicit repair confirmation', async () => {
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [] }),
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = new Editor(blank('Archive case repair #5535'))
  editors.push(editor)
  await renderPanel(desktop, editor)
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-archive"]')).toBeTruthy())

  const singleManifest = {
    name: 'Archive Case Plugin',
    identifier: 'local.sketch.archive.case.5535',
    commands: [{ identifier: 'run', name: 'Run', script: 'Images/Ig Keywords.js', handler: 'onRun' }],
  }
  const bytes = zipSync({
    'ArchiveCase.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(singleManifest)),
    'ArchiveCase.sketchplugin/Contents/Sketch/Images/IG Keywords.js': strToU8(
      "function onRun() { require('sketch/ui').message('archive-local') }",
    ),
  })
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')
  expect(input).toBeTruthy()
  const copy = bytes.slice()
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [{ name: 'content-generator.zip', arrayBuffer: async () => copy.buffer }],
  })
  await act(async () => { input?.dispatchEvent(new Event('change', { bubbles: true })) })
  await waitForUi(() => expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')).toBeTruthy())
  expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')?.textContent).toContain('Images/Ig Keywords.js')
  expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')?.textContent).toContain('Images/IG Keywords.js')
  expect(document.querySelector('[role="status"]')?.textContent ?? '').not.toContain('archive-local')

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-sketch-case-repair-confirm"]')?.click() })
  await waitForUi(() => {
    expect(document.querySelector('[data-testid="plugin-sketch-case-repair"]')).toBeNull()
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
    expect(document.querySelector('[role="status"]')?.textContent).toBe('archive-local')
  })
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
})
