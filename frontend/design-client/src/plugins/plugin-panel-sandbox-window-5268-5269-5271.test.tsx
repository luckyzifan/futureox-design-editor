// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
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

const labelUiCode = readFileSync(resolve(process.cwd(), 'src/plugins/rich-host/sample-ui/code.js'), 'utf8')
const labelUiHtml = readFileSync(resolve(process.cwd(), 'src/plugins/rich-host/sample-ui/ui.html'), 'utf8')
const interBytes = readFileSync(resolve(process.cwd(), 'public/fonts/inter/Inter-Regular.ttf')).toString('base64')
const interFace = {
  id: 'fixture-inter-regular',
  family: 'Inter',
  style: 'Regular',
  postscript: 'Inter-Regular',
  index: 0,
  sourceIndex: 0,
  weight: 400,
  italic: false,
}

const labeledFrameUi: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005268',
  manifest: {
    name: 'Labeled frame UI',
    id: 'futureox.sample.labeled-frame-ui',
    api: '1.0.0',
    main: 'code.js',
    ui: 'ui.html',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: { 'code.js': labelUiCode, 'ui.html': labelUiHtml },
}

const barChartSample: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005271',
  manifest: {
    name: 'Bar Chart Sample',
    id: 'bar-chart-sample',
    api: '1.0.0',
    main: 'code.js',
    ui: 'ui.html',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: {
    'ui.html': '<!doctype html><p>Bar Chart Sample</p>',
    'code.js': `
      figma.showUI(__html__, { width: 300, height: 240 })
      figma.ui.onmessage = async numbers => {
        await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
        const frame = figma.createFrame()
        frame.name = 'Bar Chart'
        frame.resize(320, 180)
        for (let index = 0; index < numbers.length; index++) {
          const bar = figma.createRectangle()
          bar.name = 'Bar ' + index
          bar.resize(20, Math.max(1, numbers[index]))
          frame.appendChild(bar)
          const label = figma.createText()
          label.characters = String(numbers[index])
          label.fontName = { family: 'Inter', style: 'Regular' }
          frame.appendChild(label)
        }
        figma.viewport.scrollAndZoomIntoView([frame])
        figma.closePlugin('bar-chart-created')
      }
    `,
  },
}

const conditionalPlugin: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005269',
  manifest: {
    name: 'Conditional Plugin',
    id: '1009724408344532126',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: {
    'code.js': `
      for (let index = 0; index < 5; index++) {
        const rect = figma.createRectangle()
        rect.name = 'Conditional ' + index
        rect.x = index * 150
        rect.fills = [{ type: 'SOLID', color: { r: 1, g: 0.5, b: 0 } }]
        figma.currentPage.appendChild(rect)
      }
      figma.currentPage.selection = figma.currentPage.children
      figma.viewport.scrollAndZoomIntoView(figma.currentPage.selection)
      figma.closePlugin()
    `,
  },
}

const otherPlugin: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005200',
  manifest: {
    name: 'Other Plugin',
    id: 'local.other.5200',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: {
    'code.js': "figma.createRectangle().name = 'Other ran'; figma.closePlugin('other-done')",
  },
}

function makeDesktop(plugins: MockPlugin[], options: { fonts?: boolean } = {}) {
  const grants = new Map(plugins.map(plugin => [plugin.grant, plugin]))
  const state: {
    openUi: unknown[]
    closeUi: number
    message: ((message: { pluginMessage: unknown }) => void) | null
    closed: (() => void) | null
    notice: ((notice: { kind: string }) => void) | null
  } = { openUi: [], closeUi: 0, message: null, closed: null, notice: null }
  const fonts = options.fonts === false ? undefined : {
    list: async () => ({ status: 'ok' as const, fonts: [interFace], truncated: false, skippedCollections: 0, complete: true }),
    read: async () => ({
      status: 'ok' as const,
      font: interFace,
      data: interBytes,
      index: 0,
      sourceIndex: 0,
      extracted: false,
    }),
  }
  const desktop = {
    ...(fonts ? { fonts } : {}),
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
      onUiNotice: (callback: (notice: { kind: string }) => void) => {
        state.notice = callback
        return () => { if (state.notice === callback) state.notice = null }
      },
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  return { desktop, state }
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
  return [...document.querySelectorAll('button')]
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

async function runRow(name: string) {
  const run = rowButton(name, 'Run')
  expect(run, `Run button for ${name}`).toBeTruthy()
  await act(async () => { run!.click() })
}

test('#5268 Labeled frame UI Create commits the frame and restores other plugin rows', async () => {
  const current = new Editor(blank('Labeled frame UI panel'))
  editor = current
  const { desktop, state } = makeDesktop([labeledFrameUi, otherPlugin])
  await renderPanel(desktop, current)
  await vi.waitFor(() => expect(rowButton('Labeled frame UI', 'Run')).toBeTruthy())

  await runRow('Labeled frame UI')
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  await act(async () => {
    await vi.waitFor(() => expect(document.body.textContent).toContain('The plugin interface opens in its own sandboxed window.'))
  })
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(true)
  expect(button('Stop plugin')?.disabled).toBe(false)

  await act(async () => { state.message?.({ pluginMessage: { type: 'create-label', text: 'Futureox' } }) })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('created'))
  const frame = Object.values(current.authoredDocument.nodes).find(node => node.kind === 'frame' && node.name === 'Plugin sample')
  expect(frame).toBeTruthy()
  expect(Object.values(current.authoredDocument.nodes).some(node => node.kind === 'text' && node.text === 'Futureox')).toBe(true)
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  expect(rowButton('Other Plugin', 'Remove')?.disabled).toBe(false)
  expect(state.closeUi).toBeGreaterThan(0)

  await runRow('Other Plugin')
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.querySelector('[role="status"]')?.textContent).toBe('other-done')
      expect(Object.values(current.authoredDocument.nodes).some(node => node.name === 'Other ran')).toBe(true)
    })
  })
  expect(button('Stop plugin')?.disabled).toBe(true)
})

test('#5271 Bar Chart Sample async Create mutates the document and closing its sandbox window ends the run', async () => {
  const current = new Editor(blank('Bar chart panel'))
  editor = current
  const { desktop, state } = makeDesktop([barChartSample, otherPlugin], { fonts: true })
  await renderPanel(desktop, current)
  await vi.waitFor(() => expect(rowButton('Bar Chart Sample', 'Run')).toBeTruthy())

  await runRow('Bar Chart Sample')
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  await act(async () => { state.message?.({ pluginMessage: [1, 3, 5] }) })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('bar-chart-created'))
  const frame = Object.values(current.authoredDocument.nodes).find(node => node.kind === 'frame' && node.name === 'Bar Chart')
  expect(frame).toBeTruthy()
  expect(Object.values(current.authoredDocument.nodes).filter(node => node.kind === 'rectangle' && node.name.startsWith('Bar '))).toHaveLength(3)
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  expect(rowButton('Other Plugin', 'Remove')?.disabled).toBe(false)

  // Closing the sandbox window while a UI plugin is still running must end
  // the run and clear the sandbox hint instead of leaving the manager stuck.
  await runRow('Bar Chart Sample')
  await vi.waitFor(() => expect(state.openUi).toHaveLength(2))
  await act(async () => {
    await vi.waitFor(() => expect(state.closed).not.toBeNull())
  })
  await act(async () => { state.closed?.() })
  await vi.waitFor(() => expect(button('Stop plugin')?.disabled).toBe(true))
  expect(document.body.textContent).not.toContain('The plugin interface opens in its own sandboxed window.')
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  expect(rowButton('Other Plugin', 'Remove')?.disabled).toBe(false)
})

test('#5271 Bar Chart font failure surfaces an explicit error and keeps rows usable', async () => {
  const current = new Editor(blank('Bar chart font failure'))
  editor = current
  const { desktop, state } = makeDesktop([barChartSample, otherPlugin], { fonts: false })
  await renderPanel(desktop, current)
  await vi.waitFor(() => expect(rowButton('Bar Chart Sample', 'Run')).toBeTruthy())

  await runRow('Bar Chart Sample')
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  await act(async () => { state.message?.({ pluginMessage: [1, 3, 5] }) })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('Font Inter'))
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  expect(rowButton('Other Plugin', 'Remove')?.disabled).toBe(false)
  expect(document.querySelector('[role="status"]')).toBeNull()
})

test('#5269 Conditional Plugin completes with an explicit result and Close/Escape still work from lost focus', async () => {
  const current = new Editor(blank('Conditional panel'))
  editor = current
  const { desktop, state } = makeDesktop([conditionalPlugin, otherPlugin])
  let closed = 0
  await renderPanel(desktop, current, () => { closed += 1 })
  await vi.waitFor(() => expect(rowButton('Conditional Plugin', 'Run')).toBeTruthy())

  await runRow('Conditional Plugin')
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Plugin finished: Conditional Plugin')
    expect(Object.values(current.authoredDocument.nodes).filter(node => node.kind === 'rectangle' && node.name.startsWith('Conditional '))).toHaveLength(5)
  })
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  expect(rowButton('Other Plugin', 'Remove')?.disabled).toBe(false)
  expect(state.closeUi).toBe(0)

  ;(document.activeElement as HTMLElement | null)?.blur()
  expect(document.activeElement).toBe(document.body)
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(1)
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click()
  })
  expect(closed).toBe(2)
})

test('#5269 failed no-UI run surfaces its error, clears stale status, and allows Close and Escape', async () => {
  const current = new Editor(blank('Failed plugin panel'))
  editor = current
  const broken: MockPlugin = {
    grant: '00000000-0000-4000-8000-000000005269',
    manifest: {
      name: 'Broken Plugin',
      id: 'local.broken.5269',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    },
    files: { 'code.js': "throw new Error('5269 boom')" },
  }
  const { desktop } = makeDesktop([broken, otherPlugin])
  let closed = 0
  await renderPanel(desktop, current, () => { closed += 1 })
  await vi.waitFor(() => expect(rowButton('Broken Plugin', 'Run')).toBeTruthy())

  await runRow('Broken Plugin')
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('5269 boom'))
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  expect(rowButton('Other Plugin', 'Remove')?.disabled).toBe(false)

  await act(async () => {
    document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click()
  })
  expect(closed).toBe(1)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
})

test('#5268 stopping while the sandbox window is still opening closes the late window and restores rows', async () => {
  const current = new Editor(blank('Late sandbox window'))
  editor = current
  const { desktop, state } = makeDesktop([labeledFrameUi, otherPlugin])
  let resolveOpen: ((result: { status: 'ok' }) => void) | null = null
  desktop.plugins!.openUi = () => new Promise(resolve => { resolveOpen = resolve })
  await renderPanel(desktop, current)
  await vi.waitFor(() => expect(rowButton('Labeled frame UI', 'Run')).toBeTruthy())

  await runRow('Labeled frame UI')
  await vi.waitFor(() => expect(resolveOpen).not.toBeNull())
  expect(button('Stop plugin')?.disabled).toBe(false)
  await act(async () => { button('Stop plugin')?.click() })
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
  const closesBeforeLateOpen = state.closeUi
  await act(async () => {
    resolveOpen?.({ status: 'ok' })
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(state.closeUi).toBeGreaterThan(closesBeforeLateOpen)
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Other Plugin', 'Run')?.disabled).toBe(false)
})
