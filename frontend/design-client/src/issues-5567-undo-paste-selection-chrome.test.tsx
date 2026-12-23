// @ts-expect-error jsdom is a test-only runtime dependency.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { prepareDocument } from './prepared-document'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { applyInterfaceLayout } from './interface-layout'

const surfaceState = vi.hoisted(() => ({ props: null as import('./kernel/Surface').SurfaceProps | null }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    surfaceState.props = props
    return <div data-testid="surface-boundary" />
  },
}))

async function present(frame: Partial<import('./kernel/Surface').PresentedFrame> = {}) {
  const props = surfaceState.props!
  await act(async () => {
    props.onPresentation?.({
      ...props,
      ...frame,
      epoch: props.presentationEpoch ?? 0,
      pixelRatio: 1,
      managed: false,
      computeBackend: 'cpu',
    })
  })
}

function fixture(): DesignDocument {
  const doc = blank('117')
  const frame = node('frame', 0, 0, 1920, 1080)
  frame.name = '117'
  const rect = node('vector', 100, 70, 33.44, 19.43)
  rect.name = '矩形 4'
  frame.children = [rect.id]
  doc.nodes = { [frame.id]: frame, [rect.id]: rect }
  doc.pages[0].children = [frame.id]
  return doc
}

let dom: ReturnType<typeof installCanvasGestureDom>, root: Root, mount: HTMLDivElement, editor: Editor
beforeEach(() => {
  ({ dom } = installCanvasGestureDom())
  localStorage.clear()
  shortcutPreference.set('sketch-like')
  applyInterfaceLayout('sketch')
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  let stored: Record<string, unknown> = {}
  const clipboard = {
    write: async (value: Record<string, unknown>) => {
      stored = { ...value }
      return { status: 'ok' as const }
    },
    read: async () => ({ status: 'ok' as const, ...stored }),
  }
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, clipboard } })
  editor = new Editor(blank())
  editor.load(prepareDocument(fixture()))
  editor.set({ view: { x: 20, y: 30, zoom: 15.26 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const outline = () => mount.querySelector('[data-testid="canvas-selection-outline"]')
const size = () => mount.querySelector('[data-testid="canvas-selection-size"]') as SVGElement | null
const handles = () => mount.querySelectorAll('[data-testid^="resize-"], [data-testid^="rotate-"]').length

test('#5567 undo paste keeps Sketch selection chrome on CPU even after stale GPU ownership metadata', async () => {
  const rect = Object.values(editor.state.doc.nodes).find(n => n.name === '矩形 4')!
  editor.select([rect.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const before = editor.state.doc
  await present({ document: before })
  expect(outline()?.getAttribute('opacity')).toBe('1')
  expect(size()?.getAttribute('opacity')).toBe('1')
  expect(handles()).toBeGreaterThan(0)

  await act(async () => { await dispatchEditorCommand(editor, 'copy') })
  await act(async () => { await dispatchEditorCommand(editor, 'paste') })
  const pasted = editor.state.doc
  await present({ document: pasted })
  expect(editor.state.selection[0]).not.toBe(rect.id)

  await act(async () => { await dispatchEditorCommand(editor, 'undo') })
  expect(editor.state.doc).toBe(before)
  expect(editor.state.selection).toEqual([rect.id])
  await present({ document: before })
  const props = surfaceState.props!
  // Simulate a delayed/fallback CPU reference frame that still carries GPU
  // ownership fields from the earlier presentation (the timeout path).
  await present({
    document: pasted,
    computeBackend: 'cpu',
    gpuOverlay: true,
    gpuOverlayIdentity: props.overlay?.uiIdentity,
    gpuSelectionIdentity: props.overlay?.selectionIdentity,
  })
  expect(outline()?.getAttribute('opacity')).toBe('1')
  expect(size()?.getAttribute('opacity')).toBe('1')
  expect(handles()).toBeGreaterThan(0)

  await act(async () => { editor.select([rect.id]) })
  expect(outline()?.getAttribute('opacity')).toBe('1')
  expect(size()?.textContent).toBe('33.44 × 19.43')
})
