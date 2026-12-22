// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node, paint, type DesignDocument } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fillGrant = '22222222-2222-4222-8222-222222222530'
const waitGrant = '33333333-3333-4333-8333-333333333530'
const fillManifest = {
  name: 'Name My Color',
  identifier: 'com.carlosflrg.name-my-color',
  version: '1.0',
  compatibleVersion: '3',
  bundleVersion: 1,
  commands: [
    { name: 'Name your fill!', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } },
    { name: 'Name your border!', identifier: 'name-border', script: 'script-2.js', handlers: { run: 'onRun' } },
  ],
}
const waitManifest = {
  name: 'Name My Color Wait',
  identifier: 'com.carlosflrg.name-my-color.wait',
  version: '1.0',
  compatibleVersion: '3',
  bundleVersion: 1,
  commands: [
    { name: 'Name your fill!', identifier: 'name-fill', script: 'script.js', handlers: { run: 'onRun' } },
  ],
}

function fillScript(): string {
  return `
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
    const colorLayer = item.color
    const colorHex = colorLayer.substring(0, colorLayer.length - 2).toLowerCase()
    const colorName = colorHex === '#ff0000' ? 'Red' : 'Custom'
    layer.name = layer.name + colorName
    const x = layer.frame.x
    const y = layer.frame.y
    const h = layer.frame.height
    const hexLabel = new sketch.Text({
      parent: layer.parent,
      frame: layer.frame,
      text: colorHex,
      name: colorHex,
      fixedWidth: 0,
      style: { alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 22, paragraphSpacing: 0, textColor: '#333333', fontSize: 18, fontFamily: 'Lato', fontWeight: '9', borders: [] },
    })
    hexLabel.frame.x = x
    hexLabel.frame.y = y + h + 31
    const nameLabel = new sketch.Text({
      parent: layer.parent,
      frame: layer.frame,
      text: colorName,
      name: colorName,
      fixedWidth: 0,
      style: { alignment: 0, verticalAlignment: 3, kerning: 0, lineHeight: 18, paragraphSpacing: 0, textColor: '#999999', fontSize: 15, fontFamily: 'Lato', fontWeight: '9', borders: [] },
    })
    nameLabel.frame.x = x
    nameLabel.frame.y = y + h + 11
  })
}
UI.message('Color Named')
`
}

function waitScript(): string {
  return `
const sketch = require('sketch')
const UI = require('sketch/ui')
const document = sketch.getSelectedDocument()
const selectedLayers = document.selectedLayers
selectedLayers.forEach(function (layer) { layer.name = 'Pending' + layer.name })
UI.getInputFromUser('Continue naming?', { initialValue: 'yes' }, function (err, value) {
  if (!err) selectedLayers.forEach(function (layer) { layer.name = layer.name + ' Done' })
})
`
}

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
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

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

function pressEscape(target: EventTarget) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

function colorDoc(withFill = true): { doc: DesignDocument; rectId: string } {
  const doc = blank('Cover')
  const rect = node('rectangle', 637.5, 558.56, 25, 42.42)
  rect.name = '矩形'
  rect.fills = withFill ? [paint('#ff0000')] : []
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  return { doc, rectId: rect.id }
}

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeDesktop(plugin: { grant: string; manifest: object; files: Record<string, string> }): DesktopBridge {
  const manifestText = JSON.stringify(plugin.manifest)
  return {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [{
          grant: plugin.grant,
          manifestText,
          manifestPath: 'Contents/Sketch/manifest.json',
          sketchFiles: Object.keys(plugin.files),
        }],
      }),
      read: async ({ paths }: { paths: string[] }) => ({
        status: 'ok' as const,
        files: Object.fromEntries(paths.map(path => [path, plugin.files[path] ?? ''])),
      }),
      storage: {
        begin: async () => ({ status: 'ok' as const, token: 'lease' }),
        call: async (request: { operation?: { kind?: string } }) => ({
          status: 'ok' as const,
          value: request.operation?.kind === 'keys' ? [] : null,
        }),
        end: async () => ({ status: 'ok' as const }),
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
    },
  } as unknown as DesktopBridge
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
  await vi.waitFor(() => expect(document.body.textContent).toContain('Name My Color'))
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

test('#5306 selected fill command runs from the command picker, reports Color Named, and Close/Escape recover the manager', async () => {
  const { doc, rectId } = colorDoc()
  const editor = makeEditor(doc)
  editor.select([rectId])
  let closed = 0
  await renderPanel(makeDesktop({
    grant: fillGrant,
    manifest: fillManifest,
    files: { 'script.js': fillScript(), 'script-2.js': fillScript() },
  }), editor, () => { closed += 1 })

  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Name your fill!'))
  expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Name your border!')
  const fill = [...document.querySelectorAll('.plugin-command-list button')]
    .find(item => item.textContent === 'Name your fill!') as HTMLButtonElement | undefined
  await act(async () => { fill?.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Color Named')
    expect(editor.authoredDocument.nodes[rectId].name).toBe('矩形Red')
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(button('Run')?.disabled).toBe(false)
  })
  expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text')).toHaveLength(2)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')

  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')?.click() })
  const reopened = document.querySelector('.plugin-panel')
  expect(reopened).toBeTruthy()
  document.body.focus()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})

test('#5306 selected fill error resets running state and keeps Close and Escape available', async () => {
  const { doc, rectId } = colorDoc(false)
  const editor = makeEditor(doc)
  editor.select([rectId])
  let closed = 0
  await renderPanel(makeDesktop({
    grant: fillGrant,
    manifest: fillManifest,
    files: { 'script.js': fillScript(), 'script-2.js': fillScript() },
  }), editor, () => { closed += 1 })

  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')).toBeTruthy())
  const fill = [...document.querySelectorAll('.plugin-command-list button')]
    .find(item => item.textContent === 'Name your fill!') as HTMLButtonElement | undefined
  await act(async () => { fill?.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Selected layer has no fill color')
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(button('Run')?.disabled).toBe(false)
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})

test('#5306 Stop, Close, and Escape cancel a running selected-fill command and restore the manager', async () => {
  const desktop = makeDesktop({
    grant: waitGrant,
    manifest: waitManifest,
    files: { 'script.js': waitScript() },
  })
  const { doc, rectId } = colorDoc()
  const editor = makeEditor(doc)
  editor.select([rectId])
  let closed = 0
  await renderPanel(desktop, editor, () => { closed += 1 })

  const runWait = async () => {
    await act(async () => { button('Run')?.click() })
    await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy(), { timeout: 20_000 })
    expect(button('Stop plugin')?.disabled).toBe(false)
  }

  await runWait()
  await act(async () => { button('Stop plugin')?.click() })
  expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run')?.disabled).toBe(false)
  expect(editor.authoredDocument.nodes[rectId].name).toBe('矩形')

  await runWait()
  await act(async () => { document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')?.click() })
  expect(closed).toBe(1)
  expect(document.querySelector('.plugin-panel')).toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')?.click() })
  expect(button('Stop plugin')?.disabled).toBe(true)
  expect(button('Run')?.disabled).toBe(false)
  expect(editor.authoredDocument.nodes[rectId].name).toBe('矩形')

  await runWait()
  const prompt = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-input"]')
  await act(async () => {
    prompt?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
    expect(button('Stop plugin')?.disabled).toBe(true)
    expect(button('Run')?.disabled).toBe(false)
  }, { timeout: 20_000 })
  document.body.focus()
  await act(async () => { pressEscape(document.body) })
  expect(closed).toBe(2)
  expect(document.querySelector('.plugin-panel')).toBeNull()
})
