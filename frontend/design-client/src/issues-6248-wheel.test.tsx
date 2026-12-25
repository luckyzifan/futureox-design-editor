import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>

beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Wheel overlays')
  const shape = node('rectangle', 100, 100, 200, 150)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function frame() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}

test('#6248 canvas wheel listener passes through embedded interactive overlays without panning the canvas', async () => {
  await act(async () => {
    root.render(<Canvas editor={editor} inspectorVisible={false} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const canvasHost = host()
  expect(canvasHost).not.toBeNull()
  const before = { ...editor.state.view }
  for (const className of [
    'comment-popover', 'prototype-interaction-popover', 'figma-vector-operation-tools',
    'bitmap-edit-overlay', 'rich-text-toolbar', 'rich-text-editor',
  ]) {
    const overlay = document.createElement('div')
    overlay.className = className
    const child = document.createElement('textarea')
    overlay.append(child)
    canvasHost.append(overlay)
    const wheel = new dom.window.WheelEvent('wheel', {
      deltaX: 7, deltaY: 3, clientX: 400, clientY: 300, bubbles: true, cancelable: true,
    })
    await act(async () => { child.dispatchEvent(wheel) })
    expect(wheel.defaultPrevented, className).toBe(false)
    expect(editor.state.view, className).toEqual(before)
    overlay.remove()
  }

  const backgroundWheel = new dom.window.WheelEvent('wheel', {
    deltaX: 7, deltaY: 3, clientX: 400, clientY: 300, bubbles: true, cancelable: true,
  })
  await act(async () => { canvasHost.dispatchEvent(backgroundWheel) })
  expect(backgroundWheel.defaultPrevented).toBe(true)
  await frame()
  expect(editor.state.view).not.toEqual(before)
})
