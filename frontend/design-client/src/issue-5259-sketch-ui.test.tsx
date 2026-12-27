// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { requestRotateCopies } from './sketch-rotate-copies'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, validateDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'
import { installTestGlobals } from './test-dom'
import { SketchOffsetPathPanel } from './SketchOffsetPathPanel'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { getRotateCopiesPreview, updateRotateCopiesCenter } from './vector-editing-depth'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  shortcutPreference.set('sketch-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  document.body.replaceChildren()
  host = document.createElement('div')
  document.body.append(host)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  installTestGlobals({
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
  })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function squareShape() {
  const doc = blank('sketch ui 5259')
  doc.schemaVersion = 19
  const shape = node('vector', 100, 100, 100, 100)
  shape.fills = [paint('#0d99ff')]
  shape.network = {
    fillRule: 'evenodd',
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 },
      { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' },
    ],
  }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

test('#5259 Sketch Cmd+A in vector editing selects all anchors instead of the page', async () => {
  const { doc, shape } = squareShape()
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'vector' })
  editor.select([shape.id])
  root = createRoot(host)
  await act(async () => root!.render(<Canvas editor={editor!} />))
  const canvas = host.querySelector<HTMLElement>('[data-testid="canvas"]')!
  canvas.focus()
  await act(async () => {
    canvas.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'a', code: 'KeyA', metaKey: true, bubbles: true, cancelable: true,
    }))
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(editor.state.selection).toEqual([shape.id])
  expect(new Set(editor.state.editingVertices ?? [])).toEqual(new Set(['a', 'b', 'c', 'd']))
})

test('#5259 offset path panel only renders for supported selections and failed previews release interactionActive', async () => {
  const { doc, shape } = squareShape()
  const frame = node('frame', 0, 0, 100, 100)
  const group = node('group', 0, 0, 100, 100)
  const text = node('text', 0, 0, 100, 100)
  doc.nodes[frame.id] = frame
  doc.nodes[group.id] = group
  doc.nodes[text.id] = text
  doc.pages[0].children.push(frame.id, group.id, text.id)
  editor = new Editor(doc)
  editor.set({ tool: 'offset-path' })
  root = createRoot(host)
  for (const id of [frame.id, group.id, text.id]) {
    await act(async () => editor!.select([id]))
    await act(async () => root!.render(
      <PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>,
    ))
    expect(host.querySelector('[data-testid="sketch-offset-path-panel"]')).toBeNull()
  }
  await act(async () => editor!.select([shape.id]))
  await act(async () => root!.render(
    <PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>,
  ))
  expect(host.querySelector('[data-testid="sketch-offset-path-panel"]')).not.toBeNull()

  await act(async () => root!.render(
    <SketchOffsetPathPanel editor={editor!} node={editor!.state.doc.nodes[shape.id]} />,
  ))
  vi.spyOn(editor!, 'preview').mockReturnValue(false)
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Path offset"]')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '12')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(editor!.interactionActive).toBe(false)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not preview')
  expect(() => validateDocument(editor!.state.doc)).not.toThrow()
})

test('#5259 clearing rotate-copies count keeps the dragged rotation center', async () => {
  const { doc, shape } = squareShape()
  editor = new Editor(doc)
  editor.select([shape.id])
  root = createRoot(host)
  await act(async () => root!.render(<SketchRotateCopiesDialog editor={editor!} />))
  await act(async () => { requestRotateCopies(editor!) })
  const custom = { x: 130, y: 170 }
  await act(async () => { updateRotateCopiesCenter(editor!, custom) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="rotate-copies-center-toggle"]')!.click() })
  const copies = document.querySelector<HTMLInputElement>('input[aria-label="Copies"]')!
  const centerX = document.querySelector<HTMLInputElement>('input[aria-label="Rotation center X"]')!
  const centerY = document.querySelector<HTMLInputElement>('input[aria-label="Rotation center Y"]')!
  expect(centerX.value).toBe('130')
  expect(centerY.value).toBe('170')
  const setValue = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  await act(async () => { setValue(copies, '') })
  expect(centerX.value).toBe('130')
  expect(centerY.value).toBe('170')
  await act(async () => { setValue(copies, '4') })
  expect(getRotateCopiesPreview(editor)?.center).toEqual(custom)
})
