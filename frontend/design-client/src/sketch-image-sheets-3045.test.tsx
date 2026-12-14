// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { Editor } from './engine'
import { blank, node, paint, type Paint } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { encodePngDataUri } from './png-rgba'
import { SketchImageDialogs } from './SketchImageDialogs'

const modalSystem = postcss.parse(readFileSync(new FileURL('./modal-system.css', import.meta.url), 'utf8'))

function declarations(selector: string) {
  const found: Record<string, string>[] = []
  modalSystem.walkRules(rule => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== selector) return
    found.push(Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value])))
  })
  return found
}

let mounted: { host: HTMLDivElement; root: Root } | null = null

function mount(element: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  }
  if (!predicate()) throw new Error('Timed out waiting for UI condition')
}

function makePngDataUri(width: number, height: number, painter: (x: number, y: number) => [number, number, number, number]) {
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4
      pixels.set(painter(x, y), offset)
    }
  }
  return encodePngDataUri(width, height, pixels)
}

function imagePaint(uri: string): Paint {
  return { ...paint('#ffffff'), kind: 'image', image: uri, fit: 'cover' }
}

function imageDocument() {
  const doc = blank('Image sheets')
  const image = node('rectangle', 0, 0, 40, 40)
  image.name = 'Oversized Photo'
  image.fills = [imagePaint(makePngDataUri(160, 160, (x, y) => [x & 255, y & 255, 128, 255]))]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  return { doc, image }
}

function press(target: EventTarget, key: string) {
  return act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
}

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  document.body.innerHTML = ''
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#3045 .modal-card and .sketch-reduce-size-list define a real card surface and row list', () => {
  const card = declarations('.modal-card')
  expect(card).toHaveLength(1)
  expect(card[0]).toMatchObject({
    background: 'var(--workspace-panel, #ffffff)',
    border: '1px solid var(--workspace-border, #e3e6ee)',
    'border-radius': '12px',
    padding: '18px 20px',
    width: 'min(420px, calc(100vw - 32px))',
  })
  expect(card[0].background).not.toBe('transparent')

  const list = declarations('.modal-card .sketch-reduce-size-list')
  expect(list).toHaveLength(1)
  expect(list[0]).toMatchObject({ display: 'flex', 'flex-direction': 'column', 'list-style': 'none' })

  const row = declarations('.modal-card .sketch-reduce-size-list > li')
  expect(row).toHaveLength(1)
  expect(row[0].display).toBe('grid')
  expect(row[0]['grid-template-columns']).toBe('minmax(0, 1fr) auto auto')
})

test('#3045 Reduce File Size works as a card dialog and Escape dismisses it from inside', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc } = imageDocument()
  const editor = new Editor(doc)
  try {
    const { host } = mount(<SketchImageDialogs editor={editor} />)
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-reduce-file-size') })
    await waitUntil(() => !!host.querySelector('[data-testid="sketch-reduce-size-confirm"]'))

    const card = host.querySelector<HTMLElement>('[data-testid="sketch-reduce-size-dialog"]')!
    expect(card.className).toBe('modal-card')
    expect(card.getAttribute('role')).toBe('dialog')
    expect(card.getAttribute('aria-modal')).toBe('true')
    expect(card.tabIndex).toBe(-1)
    expect(host.querySelector('.sketch-reduce-size-list > li span')).not.toBeNull()

    // The shared modal path moves focus into the sheet, so Escape reaches it.
    expect(card.contains(document.activeElement)).toBe(true)
    await press(document.activeElement!, 'Escape')
    expect(host.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()
  } finally {
    editor.dispose()
  }
})

test('#3045 Remove Background sheet is a card dialog and Escape cancels it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc } = imageDocument()
  const editor = new Editor(doc)
  try {
    const cancel = vi.fn(async () => ({ status: 'ok' as const }))
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      imageSegmentation: {
        status: vi.fn(async () => ({ status: 'ok' as const, available: true, modes: ['people', 'object'] })),
        removeBackground: vi.fn(() => new Promise(() => {})),
        cancel,
      },
    }
    const { host } = mount(<SketchImageDialogs editor={editor} />)
    await act(async () => { editor.select([Object.keys(editor.state.doc.nodes)[0]]) })
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-image-remove-bg-object') })
    await waitUntil(() => {
      const sheet = host.querySelector('[data-testid="sketch-remove-bg-sheet"]')
      return !!sheet && !!host.querySelector('[data-testid="sketch-remove-bg-cancel"]')
    })

    const sheet = host.querySelector<HTMLElement>('[data-testid="sketch-remove-bg-sheet"]')!
    expect(sheet.className).toBe('modal-card')
    expect(sheet.tabIndex).toBe(-1)
    expect(sheet.contains(document.activeElement)).toBe(true)

    await press(document.activeElement!, 'Escape')
    expect(host.querySelector('[data-testid="sketch-remove-bg-sheet"]')).toBeNull()
    await waitUntil(() => cancel.mock.calls.length > 0, 500)
  } finally {
    editor.dispose()
  }
})
