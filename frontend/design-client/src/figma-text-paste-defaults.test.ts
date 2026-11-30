import { afterEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'

const origFetch = globalThis.fetch
const origClipboard = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

async function ensureKernel() {
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const s = String(url)
    if (s.startsWith('/kernel/') || s.startsWith('/fonts/')) {
      const target = new URL(`../public${s}`, import.meta.url)
      return new Response(readFileSync(target), { status: 200 })
    }
    return origFetch(url)
  }) as typeof fetch
  await initializePicking()
}

function stubClipboardText(text: string) {
  vi.stubGlobal('navigator', {
    ...(typeof navigator === 'object' ? navigator : {}),
    clipboard: {
      readText: vi.fn(async () => text),
      writeText: vi.fn(async () => {}),
    },
  })
}

afterEach(() => {
  interfacePreference.set({ uiMode: 'figma' })
  vi.unstubAllGlobals()
  globalThis.fetch = origFetch
  if (origClipboard) Object.defineProperty(globalThis, 'navigator', origClipboard)
})

test('Figma plain-text paste uses #000000 black, 12px auto line-height, and centers in viewport instead of (10,10) #818cf8', async () => {
  await ensureKernel()
  interfacePreference.set({ uiMode: 'figma' })
  stubClipboardText('Hello 中文')
  const editor = new Editor()
  editor.set({ view: { x: -200, y: -150, zoom: 1 } })
  await dispatchEditorCommand(editor, 'paste')
  const id = editor.state.selection[0]
  const pasted = editor.state.doc.nodes[id]
  expect(pasted).toBeDefined()
  expect(pasted.kind).toBe('text')
  expect(pasted.text).toBe('Hello 中文')
  expect(pasted.fontSize).toBe(12)
  expect(pasted.fills[0].color).toBe('#000000')
  expect(pasted.textStyle?.lineHeightAuto).toBe(true)
  // Viewport fallback is 800x600 with view (-200, -150, zoom 1) -> center (600, 450), minus (120, 16) = (480, 434).
  expect(pasted.transform[4]).toBe(480)
  expect(pasted.transform[5]).toBe(434)
})

test('Figma plain-text paste honors explicit worldPoint and Sketch mode keeps existing paste semantics', async () => {
  await ensureKernel()
  interfacePreference.set({ uiMode: 'figma' })
  stubClipboardText('World point')
  const editor = new Editor()
  await dispatchEditorCommand(editor, 'paste', { worldPoint: { x: 320, y: 180 } })
  const placed = editor.state.doc.nodes[editor.state.selection[0]]
  expect(placed.transform.slice(4)).toEqual([320, 180])
  expect(placed.fills[0].color).toBe('#000000')

  interfacePreference.set({ uiMode: 'sketch' })
  stubClipboardText('Sketch text')
  const sketchEditor = new Editor()
  await dispatchEditorCommand(sketchEditor, 'paste')
  const sketchPasted = sketchEditor.state.doc.nodes[sketchEditor.state.selection[0]]
  expect(sketchPasted.text).toBe('Sketch text')
  expect(sketchPasted.transform.slice(4)).toEqual([10, 10])
})
