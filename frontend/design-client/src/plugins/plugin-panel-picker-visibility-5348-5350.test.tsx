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

type MockPlugin = {
  grant: string
  manifest: Record<string, unknown>
  files: Record<string, string>
  readError?: string
}

const fixtureRoot = resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219')
const labeledRectanglesRoot = resolve(process.cwd(), 'plugins/labeled-rectangles')

const labeledRectangles: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005349',
  manifest: JSON.parse(readFileSync(resolve(labeledRectanglesRoot, 'manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(labeledRectanglesRoot, 'code.js'), 'utf8'),
    'ui.html': readFileSync(resolve(labeledRectanglesRoot, 'ui.html'), 'utf8'),
  },
}

const sortIt: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005348',
  manifest: JSON.parse(readFileSync(resolve(fixtureRoot, 'community/figma-sort-it/manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(fixtureRoot, 'community/figma-sort-it/code.ts'), 'utf8'),
  },
}

const pieChart: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005351',
  manifest: JSON.parse(readFileSync(resolve(fixtureRoot, 'figma/piechart/manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(fixtureRoot, 'figma/piechart/code.ts'), 'utf8')
      .replace(/:\s*number\[\]/g, '')
      .replace(/:\s*number/g, ''),
    'ui.html': readFileSync(resolve(fixtureRoot, 'figma/piechart/ui.html'), 'utf8'),
  },
}

const svgInserter: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005350',
  manifest: JSON.parse(readFileSync(resolve(fixtureRoot, 'figma/svg-inserter/manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(fixtureRoot, 'figma/svg-inserter/code.ts'), 'utf8')
      .replace(/:\s*\{icon:\s*string,\s*color:\s*string,\s*size:\s*string\}\):\s*string/g, ')')
      .replace(/:\s*ParameterInputEvent/g, '')
      .replace(/:\s*RunEvent/g, '')
      .replace(/:\s*ParameterValues/g, ''),
  },
}

const brokenTailPlugin: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005399',
  manifest: {
    name: 'Zzz Failing Plugin',
    id: 'local.zzz.failing',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: {},
  readError: 'Missing built plugin entry code.js',
}

function fillerPlugins(count: number): MockPlugin[] {
  return Array.from({ length: count }, (_, index) => {
    const serial = String(index + 1).padStart(2, '0')
    return {
      grant: `00000000-0000-4000-8000-0000000000${serial}`,
      manifest: {
        name: `Catalog Plugin ${serial}`,
        id: `catalog.plugin.${serial}`,
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
        networkAccess: { allowedDomains: ['none'] },
      },
      files: { 'code.js': 'figma.closePlugin()' },
    }
  })
}

function makeDesktop(plugins: MockPlugin[]) {
  const grants = new Map(plugins.map(plugin => [plugin.grant, plugin]))
  const state: {
    openUi: unknown[]
    closed: (() => void) | null
  } = { openUi: [], closed: null }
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
        if (plugin.readError) return { status: 'error' as const, code: 'PLUGIN_FILE_MISSING', message: plugin.readError }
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
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      resizeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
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

function installedRowButton(name: string, label: string) {
  const scroll = document.querySelector('[data-testid="plugin-local-scroll"]')
  const row = [...(scroll?.querySelectorAll('.plugin-local-list li') ?? [])]
    .find(item => item.querySelector('.plugin-local-meta span')?.textContent === name)
  return [...(row?.querySelectorAll('button') ?? [])]
    .find(item => item.textContent === label) as HTMLButtonElement | undefined
}

async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeTruthy()
  await act(async () => { button!.click() })
}

test('plugin-panel.css isolates installed list scrolling and disables scroll anchoring on the panel body (#5348 #5349 #5350)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/plugins/plugin-panel.css'), 'utf8')
  expect(css).toMatch(/\.plugin-panel\s*>\s*section\s*\{[^}]*overflow-anchor:\s*none/)
  expect(css).toMatch(/\.plugin-local-scroll\s*\{[^}]*overflow-y:\s*auto/)
  expect(css).toMatch(/\.plugin-local-scroll\s*\{[^}]*max-height:/)
})

test('#5348 #5349 #5350 running Sort It, Labeled rectangles, and SVG Inserter from a long scrolled list reveals and focuses their pickers/forms', async () => {
  const doc = blank('Long plugin list')
  const layers = ['Layer 3', 'Layer 1', 'Layer 2'].map((name, index) => {
    const rect = node('rectangle', index * 20, 0, 16, 16)
    rect.name = name
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    return rect
  })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select(layers.map(item => item.id))

  const { desktop, state } = makeDesktop([
    ...fillerPlugins(18),
    labeledRectangles,
    pieChart,
    sortIt,
    svgInserter,
    brokenTailPlugin,
  ])

  await act(async () => {
    root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  await vi.waitFor(() => expect(installedRowButton('Sort It', 'Run')).toBeTruthy())

  const panelBody = document.querySelector<HTMLElement>('.plugin-panel > section')!
  const localScroll = document.querySelector<HTMLElement>('[data-testid="plugin-local-scroll"]')!
  expect(localScroll).toBeTruthy()

  // #5348: Sort It at the bottom of a long scrolled list reveals the command picker at the top and focuses Sort A-Z.
  panelBody.scrollTop = 480
  await click(installedRowButton('Sort It', 'Run'))
  await vi.waitFor(() => {
    const picker = document.querySelector('.plugin-command-list')
    expect(picker).toBeTruthy()
    expect(picker?.textContent).toContain('Sort It')
    expect(picker?.textContent).toContain('Sort A-Z')
    expect(picker?.textContent).toContain('Sort Z-A')
  })
  const feedback = document.querySelector<HTMLElement>('[data-testid="plugin-panel-feedback"]')!
  expect(feedback.compareDocumentPosition(localScroll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(panelBody.scrollTop).toBe(0)
  expect(document.activeElement?.textContent).toBe('Sort A-Z')

  const sortAZ = [...document.querySelectorAll<HTMLButtonElement>('.plugin-command-list ul button')]
    .find(item => item.textContent === 'Sort A-Z')
  await click(sortAZ)
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('Successfully sorted!'))

  // #5349: Labeled rectangles scrolled down reveals its command picker and launches its sandbox window when confirmed.
  panelBody.scrollTop = 420
  await click(installedRowButton('Labeled rectangles', 'Run'))
  await vi.waitFor(() => {
    const picker = document.querySelector('.plugin-command-list')
    expect(picker).toBeTruthy()
    expect(picker?.textContent).toContain('Labeled rectangles')
    expect(picker?.textContent).toContain('Create labeled rectangles')
  })
  expect(panelBody.scrollTop).toBe(0)
  expect(document.activeElement?.textContent).toBe('Create labeled rectangles')
  await click(document.activeElement as HTMLButtonElement)
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  await act(async () => { state.closed?.() })
  await vi.waitFor(() => expect(installedRowButton('SVG Inserter', 'Run')?.disabled).toBe(false))

  // #5350: After running and closing Pie Chart Sample, clicking SVG Inserter reveals & focuses its parameter inputs.
  panelBody.scrollTop = 500
  await click(installedRowButton('Pie Chart Sample', 'Run'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(2))
  await act(async () => { state.closed?.() })
  await vi.waitFor(() => expect(installedRowButton('SVG Inserter', 'Run')?.disabled).toBe(false))

  panelBody.scrollTop = 500
  await click(installedRowButton('SVG Inserter', 'Run'))
  await vi.waitFor(() => {
    const form = document.querySelector('[data-testid="plugin-parameters-form"]')
    expect(form).toBeTruthy()
    expect(form?.textContent).toContain('SVG Inserter')
    expect(document.querySelector('[data-testid="plugin-param-icon"]')).toBeTruthy()
    expect(document.querySelector('[data-testid="plugin-param-size"]')).toBeTruthy()
    expect(document.querySelector('[data-testid="plugin-param-color"]')).toBeTruthy()
  })
  expect(panelBody.scrollTop).toBe(0)
  expect(document.activeElement).toBe(document.querySelector('[data-testid="plugin-param-icon"]'))

  // Icon suggestions arrive from SVG Inserter's input handler and submitting inserts an SVG node.
  await vi.waitFor(() => {
    const option = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="plugin-parameters-form"] [role="option"]')]
      .find(item => item.textContent === 'menu')
    expect(option).toBeTruthy()
  }, { timeout: 20_000 })
  const menuOption = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="plugin-parameters-form"] [role="option"]')]
    .find(item => item.textContent === 'menu')
  await click(menuOption)
  const sizeInput = document.querySelector<HTMLInputElement>('[data-testid="plugin-param-size"]')!
  const nativeValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    nativeValueSetter.call(sizeInput, '24')
    sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const nodesBeforeSvg = Object.keys(editor.authoredDocument.nodes).length
  await click(document.querySelector<HTMLButtonElement>('[data-testid="plugin-parameters-submit"]') ?? undefined)
  await vi.waitFor(() => expect(Object.keys(editor.authoredDocument.nodes).length).toBeGreaterThan(nodesBeforeSvg), { timeout: 20_000 })

  // A read error from a tail plugin clears any stale command picker and scrolls back to top to show the alert.
  await click(installedRowButton('Sort It', 'Run'))
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')).toBeTruthy())
  panelBody.scrollTop = 520
  await click(installedRowButton('Zzz Failing Plugin', 'Run'))
  await vi.waitFor(() => {
    expect(document.querySelector('.plugin-command-list')).toBeNull()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Missing built plugin entry code.js')
  })
  expect(panelBody.scrollTop).toBe(0)
})
