// Mounted production Inspector + Editor + real WASM regression for #6127.
// DOM/CPU-WASM only; no packaged Electron/GPU acceptance claim.
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { canvasContextItems } from './canvas-menu-model'
import { booleanOperationLabel } from './property-interface-messages'
import { VectorEngine, binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function booleanFixture() {
  const doc = blank('Boolean radius #6127')
  doc.schemaVersion = 16
  const a = node('rectangle', 0, 0, 60, 40)
  const b = node('rectangle', 0, 0, 40, 60)
  a.fills = [paint('#e85d4c')]
  b.fills = [paint('#3b82f6')]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  return { doc, a, b }
}

function renderRgba(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width: 60,
      height: 60,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
    }))
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, x: number, y: number) {
  const offset = (y * 60 + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}

async function mountInspector(editor: Editor) {
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  })
}

async function commitInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

test('#6127 Figma live boolean exposes Corner radius, recomputes WASM geometry, persists and undoes', async () => {
  const { doc, a, b } = booleanFixture()
  const editor = new Editor(doc)
  try {
    editor.select([a.id, b.id])
    await act(async () => { await dispatchEditorCommand(editor, 'boolean-union') })
    const unionId = editor.state.selection[0]
    expect(editor.state.doc.nodes[unionId].booleanOperation).toBe('union')
    expect(editor.state.doc.nodes[unionId].radii).toEqual([0, 0, 0, 0])

    const sharp = renderRgba(editor.state.doc)
    expect(pixelAt(sharp, 1, 1)[3]).toBe(255)
    expect(pixelAt(sharp, 30, 30)[3]).toBe(255)

    await mountInspector(editor)
    expect(host!.querySelector('.property-selection-title h2')?.textContent).toBe('联集')
    const appearance = host!.querySelector<HTMLElement>('[data-property-section="appearance"]')!
    const row = appearance.querySelector<HTMLElement>('.figma-appearance-row')
    expect(row).not.toBeNull()
    expect(row!.querySelector('input[aria-label="透明度 %"]')).not.toBeNull()
    const radiusInput = row!.querySelector<HTMLInputElement>('input[aria-label="圆角"]')
    expect(radiusInput).not.toBeNull()
    // A boolean result uses one result-wide radius; unsupported per-corner and
    // smoothing controls stay hidden instead of silently doing nothing.
    expect(appearance.querySelector('button.corner-independence')).toBeNull()
    expect(appearance.querySelector('details.figma-appearance-more')).toBeNull()

    await commitInput(radiusInput!, '18')
    expect(editor.state.doc.nodes[unionId].radii).toEqual([18, 18, 18, 18])
    expect(editor.undoLabel).toBe('圆角')
    const rounded = renderRgba(editor.state.doc)
    expect(pixelAt(rounded, 1, 1)[3]).toBe(0)
    expect(pixelAt(rounded, 30, 30)[3]).toBe(255)
    expect(Buffer.compare(rounded, sharp)).not.toBe(0)

    // .fd binary persistence keeps the authored radius and identical pixels.
    const reopened = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(editor.state.doc)))) as DesignDocument
    expect(reopened.nodes[unionId]).toMatchObject({
      booleanOperation: 'union',
      radii: [18, 18, 18, 18],
      children: [a.id, b.id],
    })
    expect(() => validateDocument(reopened)).not.toThrow()
    expect(Buffer.compare(renderRgba(reopened), rounded)).toBe(0)

    // Moving an operand live-recomputes the rounded union silhouette.
    editor.update([b.id], target => { target.transform = [1, 0, 0, 1, 20, 0] }, '移动')
    const moved = renderRgba(editor.state.doc)
    expect(Buffer.compare(moved, rounded)).not.toBe(0)
    expect(pixelAt(moved, 45, 55)[3]).toBe(255)
    expect(pixelAt(rounded, 45, 55)[3]).toBe(0)
    expect(pixelAt(moved, 1, 1)[3]).toBe(0)

    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[unionId].radii).toEqual([18, 18, 18, 18])
    expect(Buffer.compare(renderRgba(editor.state.doc), rounded)).toBe(0)
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[unionId].radii).toEqual([0, 0, 0, 0])
    expect(Buffer.compare(renderRgba(editor.state.doc), sharp)).toBe(0)
    await act(async () => editor.redo())
    expect(editor.state.doc.nodes[unionId].radii).toEqual([18, 18, 18, 18])
    expect(Buffer.compare(renderRgba(editor.state.doc), rounded)).toBe(0)
  } finally {
    editor.dispose()
  }
})

test('#6127 Figma boolean menus, layer names and Inspector title share one localized terminology', async () => {
  const { doc, a, b } = booleanFixture()
  const editor = new Editor(doc)
  try {
    editor.select([a.id, b.id])
    const context = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
    const labels = {
      'zh-CN': { union: '联集', subtract: '减去', intersect: '相交', exclude: '排除' },
      en: { union: 'Union', subtract: 'Subtract', intersect: 'Intersect', exclude: 'Exclude' },
    } as const
    for (const locale of ['zh-CN', 'en'] as const) {
      interfacePreference.set({ uiMode: 'figma', locale })
      const items = canvasContextItems(editor, context, 'figma', 'canvas')
      for (const [command, operation] of [
        ['boolean-union', 'union'], ['boolean-subtract', 'subtract'],
        ['boolean-intersect', 'intersect'], ['boolean-exclude', 'exclude'],
      ] as const) {
        expect(items.find(item => item.command === command)?.label, `${locale} ${command}`).toBe(labels[locale][operation])
        expect(booleanOperationLabel(operation, locale, 'figma'), `${locale} ${operation}`).toBe(labels[locale][operation])
      }
    }

    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    for (const operation of ['union', 'subtract', 'intersect', 'exclude'] as const) {
      editor.select([a.id, b.id])
      await act(async () => { editor.group(false, operation) })
      const id = editor.state.selection[0]
      expect(editor.state.doc.nodes[id].name).toBe(labels['zh-CN'][operation])
      await act(async () => editor.undo())
    }

    editor.select([a.id, b.id])
    await act(async () => { await dispatchEditorCommand(editor, 'boolean-union') })
    const unionId = editor.state.selection[0]
    await mountInspector(editor)
    expect(host!.querySelector('.property-selection-title h2')?.textContent).toBe('联集')
    expect([...host!.querySelectorAll('.boolean-op-strip button')].map(button => button.textContent)).toEqual([
      '联集', '减去', '相交', '排除',
    ])
    await act(async () => { editor.update([unionId], target => { target.booleanOperation = 'subtract' }, '切换布尔运算') })
    expect(host!.querySelector('.property-selection-title h2')?.textContent).toBe('减去')
    await act(async () => interfacePreference.set({ locale: 'en', uiMode: 'figma' }))
    expect(host!.querySelector('.property-selection-title h2')?.textContent).toBe('Subtract')
    expect([...host!.querySelectorAll('.boolean-op-strip button')].map(button => button.textContent)).toEqual([
      'Union', 'Subtract', 'Intersect', 'Exclude',
    ])
    expect(host!.querySelector('[data-property-section="appearance"] input[aria-label="Corner radius"]')).not.toBeNull()
  } finally {
    editor.dispose()
  }
})
