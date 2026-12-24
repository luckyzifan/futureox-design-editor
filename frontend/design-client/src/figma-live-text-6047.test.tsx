// Mounted Figma canvas + real Editor/WASM. The render-device boundary is the
// only substitute; this does not claim real WebGPU pixels or Electron delivery.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank } from './model'
import { interfacePreference } from './interface-preference'
import { applyInterfaceLayout } from './interface-layout'
import { formatLogicalDimension } from './selection-size-label'
import { getLiveTextGeometry } from './live-text-geometry'
import { installDom, installTestGlobals } from './test-dom'

const bootstrapDom = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrapDom.window.close()

const surface = vi.hoisted(() => ({ props: null as import('./kernel/Surface').SurfaceProps | null }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false,
          preview: false, computeBackend: 'cpu',
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" data-interaction-preview={String(!!props.interactionPreview)} />
    },
  }
})

let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'CompositionEvent', 'InputEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  frames = new Map(); frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)' }),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); interfacePreference.reset(); applyInterfaceLayout('figma')
  surface.props = null
  editor = new Editor(blank('Live text'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'text' })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const textEditor = () => mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
}
async function flushFrames() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}
async function settle(ms = 140) {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) }
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

test('#6047 new Figma text stays visible and the live size pill follows the draft without Esc', async () => {
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 10; i++) await Promise.resolve() })
  host().focus()
  await act(async () => { pointer('pointerdown', 200, 200); pointer('pointerup', 200, 200) })
  await settle()
  const area = textEditor()
  expect(area).not.toBeNull()
  // Figma plain-text entry does not open the large rich-text/hyperlink card.
  expect(mount.querySelector('[data-testid="canvas-text-toolbar"]')).toBeNull()

  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    area!.focus()
    setter.call(area, 'Hello Figma UI3')
    area!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle(180)
  await flushFrames()

  const node = Object.values(editor.state.doc.nodes).find(candidate => candidate.kind === 'text')!
  expect(node).toBeDefined()
  expect(surface.props?.interactionPreview).toBe(false)
  expect(surface.props?.document.nodes[node.id].text).toBe('Hello Figma UI3')
  expect(mount.querySelector('[data-testid="canvas-edit-preview"]')?.getAttribute('data-active')).toBe('false')
  expect(mount.querySelector('.canvas-edit-status')).toBeNull()
  const live = getLiveTextGeometry(editor)!
  expect(live.width).toBeGreaterThan(20)
  const pill = mount.querySelector('[data-testid="canvas-selection-size"]')!.textContent ?? ''
  expect(pill).toBe(`${formatLogicalDimension(live.width)} × ${formatLogicalDimension(live.height)}`)
  expect(pill).not.toContain('0.01')
})

test('#6047 Cmd+K still opens the hyperlink field for a collapsed new text draft', async () => {
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 10; i++) await Promise.resolve() })
  host().focus()
  await act(async () => { pointer('pointerdown', 220, 220); pointer('pointerup', 220, 220) })
  await settle()
  const area = textEditor()!
  expect(document.activeElement).toBe(area)
  const chord = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true })
  await act(async () => area.dispatchEvent(chord))
  expect(chord.defaultPrevented).toBe(true)
  const link = await vi.waitFor(() => {
    const field = mount.querySelector<HTMLInputElement>('[data-testid="canvas-text-toolbar"] input[type="url"]')
    expect(field).not.toBeNull()
    return field!
  })
  expect(document.activeElement).toBe(link)
})
