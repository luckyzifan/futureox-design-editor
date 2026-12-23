// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, type DesignDocument } from '../model'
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

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function largeLayoutDocument(count = 700): DesignDocument {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 42
  const page = doc.pages[0]
  for (let index = 0; index < count; index++) {
    let item
    if (index % 4 === 0) {
      item = node('frame', index * 10, index * 4, 200, 80)
      item.layout = { ...defaultLayout(), mode: 'vertical', gap: 4, padding: [4, 4, 4, 4] }
      item.sizing = { ...defaultSizing(), height: 'hug' }
    } else if (index % 4 === 1) {
      item = node('text', index * 10, index * 4, 120, 24)
      item.text = `Text ${index}`
      item.textStyle = defaultTextStyle()
    } else if (index % 4 === 2) {
      item = node('rectangle', index * 10, index * 4, 24, 24)
      item.fills = [paint('#d7373f')]
    } else {
      item = node('ellipse', index * 10, index * 4, 12, 12)
    }
    doc.nodes[item.id] = item
    page.children.push(item.id)
  }
  return doc
}

type MockPlugin = { grant: string; manifest: Record<string, unknown>; files: Record<string, string>; manifestPath?: string; sketchFiles?: string[] }
type FontMode = 'ok' | 'hang' | 'none'

const interFace = { id: 'fixture-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
const interBytes = readFileSync(resolve(process.cwd(), 'public/fonts/inter/Inter-Regular.ttf')).toString('base64')

const fixtureRoot = resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/figma')
const barChart: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005316',
  manifest: JSON.parse(readFileSync(resolve(fixtureRoot, 'barchart/manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(fixtureRoot, 'barchart/code.ts'), 'utf8'),
    'ui.html': readFileSync(resolve(fixtureRoot, 'barchart/ui.html'), 'utf8'),
  },
}
const labeledRectanglesRoot = resolve(process.cwd(), 'plugins/labeled-rectangles')
const labeledRectangles: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005317',
  manifest: JSON.parse(readFileSync(resolve(labeledRectanglesRoot, 'manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(labeledRectanglesRoot, 'code.js'), 'utf8'),
    'ui.html': readFileSync(resolve(labeledRectanglesRoot, 'ui.html'), 'utf8'),
  },
}
const conditionalRoot = resolve(fixtureRoot, 'create-rects-shapes')
const conditional: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005318',
  manifest: JSON.parse(readFileSync(resolve(conditionalRoot, 'manifest.json'), 'utf8')) as Record<string, unknown>,
  files: {
    'code.js': readFileSync(resolve(conditionalRoot, 'code.ts'), 'utf8')
      .replace(/: SceneNode\[\]/g, '')
      .replace(/: SceneNode/g, ''),
  },
}
const nameMyColorManifest = {
  name: 'Name My Color',
  identifier: 'com.carlosflrg.name-my-color',
  version: '1.0',
  compatibleVersion: '3',
  bundleVersion: 1,
  commands: [{ name: 'Name your fill!', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } }],
}
const nameMyColorScript = `
const sketch = require('sketch')
const UI = require('sketch/ui')
const document = sketch.getSelectedDocument()
const selectedLayers = document.selectedLayers
if (selectedLayers.length === 0) {
  UI.message('Please select a layer')
} else {
  selectedLayers.forEach(function (layer) {
    const paints = layer.style.fills
    const item = paints && paints[0]
    if (!item || !item.color) throw new Error('Selected layer has no fill color')
    const colorHex = item.color.substring(0, item.color.length - 2).toLowerCase()
    layer.name = layer.name + 'Red'
    const x = layer.frame.x
    const y = layer.frame.y
    const h = layer.frame.height
    const hexLabel = new sketch.Text({
      parent: layer.parent, frame: layer.frame, text: colorHex, name: colorHex, fixedWidth: 0,
      style: { alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 22, paragraphSpacing: 0, textColor: '#333333', fontSize: 18, fontFamily: 'Lato', fontWeight: '9', borders: [] },
    })
    hexLabel.frame.x = x
    hexLabel.frame.y = y + h + 31
    const nameLabel = new sketch.Text({
      parent: layer.parent, frame: layer.frame, text: 'Red', name: 'Red', fixedWidth: 0,
      style: { alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 18, paragraphSpacing: 0, textColor: '#999999', fontSize: 15, fontFamily: 'Lato', fontWeight: '9', borders: [] },
    })
    nameLabel.frame.x = x
    nameLabel.frame.y = y + h + 11
  })
}
UI.message('Color Named')
`
const nameMyColor: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005321',
  manifestPath: 'Contents/Sketch/manifest.json',
  sketchFiles: ['script.js'],
  manifest: nameMyColorManifest,
  files: { 'script.js': nameMyColorScript },
}
const otherPlugin: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005399',
  manifest: {
    name: 'Other Runner',
    id: 'local.other.5399',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: { 'code.js': "figma.createRectangle().name = 'Other ran'; figma.closePlugin('other-done')" },
}
const hangingFontPlugin: MockPlugin = {
  grant: '00000000-0000-4000-8000-000000005350',
  manifest: {
    name: 'Hanging Font Runner',
    id: 'local.hanging.font.panel',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['none'] },
  },
  files: {
    'code.js': `
      ;(async function () {
        await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
        figma.createRectangle().name = 'late hanging output'
        figma.closePlugin('late')
      })()
    `,
  },
}

function makeDesktop(plugins: MockPlugin[], options: { fonts?: FontMode } = {}) {
  const grants = new Map(plugins.map(plugin => [plugin.grant, plugin]))
  const state: {
    openUi: unknown[]
    closeUi: number
    message: ((message: { pluginMessage: unknown }) => void) | null
    closed: (() => void) | null
    notice: ((notice: { kind: string; filename?: string }) => void) | null
    listed: boolean
  } = { openUi: [], closeUi: 0, message: null, closed: null, notice: null, listed: false }
  const fontMode = options.fonts ?? 'none'
  const fonts = fontMode === 'none' ? undefined : {
    list: async () => {
      state.listed = true
      if (fontMode === 'hang') return new Promise<never>(() => {})
      return { status: 'ok' as const, fonts: [interFace], truncated: false, skippedCollections: 0, complete: true }
    },
    read: async () => ({ status: 'ok' as const, font: interFace, data: interBytes, index: 0, sourceIndex: 0, extracted: false }),
  }
  const desktop = {
    ...(fonts ? { fonts } : {}),
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: plugins.map(plugin => ({
          grant: plugin.grant,
          manifestText: JSON.stringify(plugin.manifest),
          id: String(plugin.manifest.identifier ?? plugin.manifest.id),
          name: String(plugin.manifest.name),
          displayName: String(plugin.manifest.name),
          ...(plugin.manifestPath ? { manifestPath: plugin.manifestPath, sketchFiles: plugin.sketchFiles } : {}),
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
      storage: {
        begin: async () => ({ status: 'ok' as const, token: 'lease' }),
        call: async (request: { operation?: { kind?: string } }) => ({
          status: 'ok' as const,
          value: request.operation?.kind === 'keys' ? [] : null,
        }),
        end: async () => ({ status: 'ok' as const }),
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
      onUiNotice: (callback: (notice: { kind: string; filename?: string }) => void) => {
        state.notice = callback
        return () => { if (state.notice === callback) state.notice = null }
      },
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  return { desktop, state }
}

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function row(name: string) {
  return [...document.querySelectorAll('.plugin-local-list li')].find(item => item.textContent?.includes(name))
}

function rowButton(name: string, label: string) {
  return [...(row(name)?.querySelectorAll('button') ?? [])].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function pressEscape(target: EventTarget) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

function Harness({ desktop, editor, onClosed }: { desktop: DesktopBridge; editor: Editor; onClosed?: () => void }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>reopen</button>
      <PluginPanel editor={editor} desktop={desktop} open={open} onClose={() => { setOpen(false); onClosed?.() }} />
    </>
  )
}

async function renderPanel(desktop: DesktopBridge, editor: Editor, onClosed?: () => void) {
  await act(async () => { root?.render(<Harness desktop={desktop} editor={editor} onClosed={onClosed} />) })
  await vi.waitFor(() => expect(rowButton('Other Runner', 'Run') ?? rowButton('Bar Chart Sample', 'Run') ??
    rowButton('Labeled rectangles', 'Run') ?? rowButton('Conditional Plugin', 'Run') ?? rowButton('Name My Color', 'Run')).toBeTruthy())
}

async function click(element: HTMLButtonElement | undefined) {
  expect(element).toBeTruthy()
  await act(async () => { element?.click() })
}

async function closeAndVerifyEscape(desktop: DesktopBridge, editor: Editor, onClosed?: () => void) {
  const close = document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')
  await click(close ?? undefined)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await click(document.querySelector<HTMLButtonElement>('[data-testid="reopen"]') ?? undefined)
  expect(document.querySelector('.plugin-panel')).toBeTruthy()
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(document.querySelector('.plugin-panel')).toBeNull()
  void desktop; void editor; void onClosed
}

test('#5316 Bar Chart Sample commits output on a large doc and reports sandbox/close recovery', async () => {
  const editor = makeEditor(largeLayoutDocument())
  const { desktop, state } = makeDesktop([barChart, otherPlugin], { fonts: 'ok' })
  let closed = 0
  await renderPanel(desktop, editor, () => { closed += 1 })
  const framesBefore = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'frame').length
  const textBefore = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text').length

  await click(rowButton('Bar Chart Sample', 'Run'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  await vi.waitFor(() => expect(document.body.textContent).toContain('The plugin interface opens in its own sandboxed window.'))
  expect(button('Stop plugin')?.disabled).toBe(false)
  expect(rowButton('Other Runner', 'Run')?.disabled).toBe(true)

  await act(async () => { state.message?.({ pluginMessage: [1, 3, 10, 28, 41, 87, 100, 114, 94] }) })
  await vi.waitFor(() => {
    expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'frame')).toHaveLength(framesBefore + 1)
    expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text')).toHaveLength(textBefore + 9)
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(rowButton('Bar Chart Sample', 'Run')?.disabled).toBe(false)
    expect(rowButton('Other Runner', 'Remove')?.disabled).toBe(false)
  })
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')

  // Running again and closing the sandbox window with its X must restore rows.
  await click(rowButton('Bar Chart Sample', 'Run'))
  await vi.waitFor(() => expect(state.openUi).toHaveLength(2))
  await vi.waitFor(() => expect(state.closed).not.toBeNull())
  await act(async () => { state.closed?.() })
  await vi.waitFor(() => {
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(rowButton('Bar Chart Sample', 'Run')?.disabled).toBe(false)
    expect(rowButton('Other Runner', 'Run')?.disabled).toBe(false)
  })
  expect(document.body.textContent).not.toContain('The plugin interface opens in its own sandboxed window.')

  await click(document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn') ?? undefined)
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await click(document.querySelector<HTMLButtonElement>('[data-testid="reopen"]') ?? undefined)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})

test('#5316/#5318 Stop, Close, and Escape stay responsive while a font host request hangs', async () => {
  const editor = makeEditor(largeLayoutDocument(40))
  const { desktop, state } = makeDesktop([hangingFontPlugin, otherPlugin], { fonts: 'hang' })
  let closed = 0
  await renderPanel(desktop, editor, () => { closed += 1 })

  await click(rowButton('Hanging Font Runner', 'Run'))
  await vi.waitFor(() => expect(state.listed).toBe(true))
  expect(button('Stop plugin')?.disabled).toBe(false)
  await click(button('Stop plugin') ?? undefined)
  await vi.waitFor(() => {
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(rowButton('Hanging Font Runner', 'Run')?.disabled).toBe(false)
    expect(rowButton('Other Runner', 'Run')?.disabled).toBe(false)
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(Object.values(editor.authoredDocument.nodes).some(item => item.name === 'late hanging output')).toBe(false)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')

  await click(rowButton('Other Runner', 'Run'))
  await vi.waitFor(() => expect(Object.values(editor.authoredDocument.nodes).some(item => item.name === 'Other ran')).toBe(true))
  expect(button('Stop plugin')?.disabled).toBe(true)

  // Close while a no-prompt run is still pending hides the manager; Escape
  // closes after reopen and Stop still resets it.
  await click(rowButton('Hanging Font Runner', 'Run'))
  await vi.waitFor(() => expect(button('Stop plugin')?.disabled).toBe(false))
  await click(document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn') ?? undefined)
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await click(document.querySelector<HTMLButtonElement>('[data-testid="reopen"]') ?? undefined)
  expect(document.querySelector('.plugin-panel')).toBeTruthy()
  await click(button('Stop plugin') ?? undefined)
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(rowButton('Hanging Font Runner', 'Run')?.disabled).toBe(false)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})

test('#5317 Labeled rectangles command Create commits labels and both UI Close and window X restore rows', async () => {
  const editor = makeEditor(largeLayoutDocument())
  const { desktop, state } = makeDesktop([labeledRectangles, otherPlugin])
  let closed = 0
  await renderPanel(desktop, editor, () => { closed += 1 })
  const count = (kind: string, name?: string) => Object.values(editor.authoredDocument.nodes).filter(item => item.kind === kind && (name === undefined || item.name === name)).length

  await click(rowButton('Labeled rectangles', 'Run'))
  await vi.waitFor(() => expect(button('Create labeled rectangles')).toBeTruthy())
  await click(button('Create labeled rectangles') ?? undefined)
  await vi.waitFor(() => expect(state.openUi).toHaveLength(1))
  expect(button('Stop plugin')?.disabled).toBe(false)
  await vi.waitFor(() => expect(count('rectangle')).toBeGreaterThan(0))
  const rectanglesBefore = count('rectangle')
  const textsBefore = count('text')

  await act(async () => { state.message?.({ pluginMessage: { type: 'create', label: 'Note', count: 3 } }) })
  await vi.waitFor(() => {
    expect(count('rectangle')).toBe(rectanglesBefore + 3)
    expect(count('text')).toBe(textsBefore + 3)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Created 3 labels')
  })
  expect(count('rectangle', 'Note')).toBe(3)

  // The plugin UI's own Close button posts { type: 'cancel' }; closePlugin
  // must close the sandbox window and restore the manager rows.
  const closesBefore = state.closeUi
  await act(async () => { state.message?.({ pluginMessage: { type: 'cancel' } }) })
  await vi.waitFor(() => {
    expect(state.closeUi).toBeGreaterThan(closesBefore)
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(rowButton('Labeled rectangles', 'Run')?.disabled).toBe(false)
    expect(rowButton('Other Runner', 'Remove')?.disabled).toBe(false)
  })
  expect(rowButton('Other Runner', 'Run')?.disabled).toBe(false)

  await click(rowButton('Labeled rectangles', 'Run'))
  await vi.waitFor(() => expect(button('Create labeled rectangles')).toBeTruthy())
  await click(button('Create labeled rectangles') ?? undefined)
  await vi.waitFor(() => expect(state.openUi).toHaveLength(2))
  await vi.waitFor(() => expect(state.closed).not.toBeNull())
  await act(async () => { state.closed?.() })
  await vi.waitFor(() => {
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(rowButton('Labeled rectangles', 'Run')?.disabled).toBe(false)
    expect(rowButton('Other Runner', 'Run')?.disabled).toBe(false)
  })

  await click(document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn') ?? undefined)
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await click(document.querySelector<HTMLButtonElement>('[data-testid="reopen"]') ?? undefined)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})

test('#5318 Conditional Plugin finishes and commits all rectangles on a large document', async () => {
  const editor = makeEditor(largeLayoutDocument())
  const { desktop, state } = makeDesktop([conditional, otherPlugin])
  let closed = 0
  await renderPanel(desktop, editor, () => { closed += 1 })
  const before = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'rectangle').length

  await click(rowButton('Conditional Plugin', 'Run'))
  await vi.waitFor(() => {
    expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'rectangle')).toHaveLength(before + 5)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Plugin finished: Conditional Plugin')
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(rowButton('Other Runner', 'Run')?.disabled).toBe(false)
  })
  expect(state.openUi).toHaveLength(0)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')

  await closeAndVerifyEscape(desktop, editor, () => { closed += 1 })
  expect(closed).toBe(2)
})

test('#5321 Name My Color on a large Sketch doc commits renamed fill and labels, then closes', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = largeLayoutDocument()
  const rect = node('rectangle', 637.5, 558.56, 25, 42.42)
  rect.name = 'Adobe-6'
  rect.fills = [paint('#d7373f')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = makeEditor(doc)
  editor.select([rect.id])
  const { desktop, state } = makeDesktop([nameMyColor, otherPlugin])
  let closed = 0
  await renderPanel(desktop, editor, () => { closed += 1 })

  await click(rowButton('Name My Color', 'Run'))
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Color Named')
    expect(editor.authoredDocument.nodes[rect.id].name).toBe('Adobe-6Red')
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(button('Run')?.disabled).toBe(false)
  })
  const labels = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text' && (item.name === '#d7373f' || item.name === 'Red'))
  expect(labels).toHaveLength(2)
  expect(labels.every(item => item.name === item.text)).toBe(true)
  expect(state.openUi).toHaveLength(0)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')

  await click(document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn') ?? undefined)
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await click(document.querySelector<HTMLButtonElement>('[data-testid="reopen"]') ?? undefined)
  ;(document.activeElement as HTMLElement | null)?.blur()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})
