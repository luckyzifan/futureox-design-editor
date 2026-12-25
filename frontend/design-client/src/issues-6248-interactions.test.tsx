// @vitest-environment jsdom
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, uid, type DesignDocument, type Paint } from './model'
import type { AnimationClip } from './animation'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { GradientPaintDialog } from './ColorPickerPopover'
import { MotionAudioControls } from './MotionAudioControls'
import { NodeExportPanel } from './NodeExportPanel'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'

let root: Root | undefined
let editor: Editor | undefined
let mount: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

const captures = new WeakMap<Element, number | null>()
function preparePointer(target: Element) {
  if (captures.has(target)) return
  captures.set(target, null)
  Object.defineProperties(target, {
    setPointerCapture: { configurable: true, value(id: number) { captures.set(target, id) } },
    hasPointerCapture: { configurable: true, value(id: number) { return captures.get(target) === id } },
    releasePointerCapture: { configurable: true, value(id: number) { if (captures.get(target) === id) captures.set(target, null) } },
  })
}
async function pointer(target: Element, type: string, init: {
  button?: number; pointerId?: number; isPrimary?: boolean; x?: number; y?: number; clientX?: number; clientY?: number
} = {}) {
  preparePointer(target)
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, button: init.button ?? 0,
    clientX: init.clientX ?? init.x ?? 0, clientY: init.clientY ?? init.y ?? 0,
  })
  Object.defineProperties(event, { pointerId: { value: init.pointerId ?? 1 }, isPrimary: { value: init.isPrimary ?? true } })
  await act(async () => { target.dispatchEvent(event) })
  return event
}
async function loseCapture(target: Element, pointerId = 1) {
  preparePointer(target)
  captures.set(target, null)
  await pointer(target, 'lostpointercapture', { pointerId })
}
async function keyDown(target: EventTarget, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => { target.dispatchEvent(event) })
  return event
}
async function windowBlur() {
  await act(async () => { window.dispatchEvent(new Event('blur')) })
}
async function setRangeValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function GradientHarness({ editor, shapeId, initialPaint, onClose }: {
  editor: Editor; shapeId: string; initialPaint: Paint; onClose: () => void
}) {
  const paint = useSyncExternalStore(editor.subscribe, () => editor.state.doc.nodes[shapeId]?.fills[0] ?? initialPaint)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={trigger} type="button">trigger</button>
    <GradientPaintDialog trigger={trigger} paint={paint}
      onChange={next => {
        editor.updateProperties([shapeId], target => {
          if (target.fills[0]) target.fills[0] = next
        }, '修改填充')
      }}
      onKind={() => {}} onClose={onClose} />
  </>
}

async function openGradientEditor() {
  const doc = blank('Gradient 6248')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 100, 80)
  const initialPaint: Paint = {
    ...paint('#ff0000'), kind: 'linear', color: '#ff0000', angle: 0,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }
  shape.fills = [initialPaint]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const ed = new Editor(doc)
  editor = ed
  ed.select([shape.id])
  const closed = vi.fn()
  root = createRoot(mount)
  await act(async () => {
    root?.render(<PendingEditContext.Provider value={ed}>
      <GradientHarness editor={ed} shapeId={shape.id} initialPaint={initialPaint} onClose={closed} />
    </PendingEditContext.Provider>)
  })
  const popover = document.querySelector<HTMLElement>('.property-color-popover')
  if (!popover) throw new Error('Missing gradient popover')
  const area = popover.querySelector<HTMLElement>('[data-color-area]')
  if (!area) throw new Error('Missing color area')
  area.getBoundingClientRect = () => rect(0, 0, 100, 100)
  const bar = popover.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')
  if (!bar) throw new Error('Missing gradient stops')
  bar.getBoundingClientRect = () => rect(0, 0, 100, 20)
  return { ed, shape, popover, area, bar, closed }
}

test('#6248 right-click and non-primary pointers cannot edit gradient color/slider values or open a transaction', async () => {
  const { ed, area, popover } = await openGradientEditor()
  const base = ed.state.doc
  const version = ed.state.version

  await pointer(area, 'pointerdown', { button: 2, x: 25, y: 25 })
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(version)
  expect(ed.interactionActive).toBe(false)
  await pointer(area, 'pointerdown', { button: 0, isPrimary: false, x: 25, y: 25 })
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(version)
  expect(ed.interactionActive).toBe(false)

  for (const selector of ['.property-color-hue', '.property-color-opacity']) {
    const slider = popover.querySelector<HTMLInputElement>(selector)
    if (!slider) throw new Error(`Missing ${selector}`)
    await pointer(slider, 'pointerdown', { button: 2 })
    expect(ed.interactionActive, selector).toBe(false)
    expect(slider.hasPointerCapture?.(1), selector).toBe(false)
    await pointer(slider, 'pointerdown', { button: 0, isPrimary: false })
    expect(ed.interactionActive, selector).toBe(false)
    expect(slider.hasPointerCapture?.(1), selector).toBe(false)
  }
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(version)
})

test('#6248 gradient area and slider drags cancel and close the transaction on lost capture, blur, Escape, and unmount', async () => {
  const { ed, area, popover } = await openGradientEditor()
  const base = ed.state.doc
  const version = ed.state.version
  const opacity = popover.querySelector<HTMLInputElement>('.property-color-opacity')
  if (!opacity) throw new Error('Missing opacity slider')

  await pointer(area, 'pointerdown', { x: 20, y: 20 })
  expect(ed.interactionActive).toBe(true)
  expect(ed.state.doc).not.toBe(base)
  await loseCapture(area)
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(area, 'pointerdown', { x: 30, y: 30 })
  expect(ed.interactionActive).toBe(true)
  await windowBlur()
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(area, 'pointerdown', { x: 40, y: 40 })
  expect(ed.interactionActive).toBe(true)
  const escaped = await keyDown(area, 'Escape')
  expect(escaped.defaultPrevented).toBe(true)
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(opacity, 'pointerdown')
  expect(ed.interactionActive).toBe(true)
  await setRangeValue(opacity, '25')
  expect(ed.state.doc).not.toBe(base)
  await loseCapture(opacity)
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)
  expect(opacity.value).toBe('100')

  await pointer(opacity, 'pointerdown')
  await setRangeValue(opacity, '35')
  expect(ed.interactionActive).toBe(true)
  await windowBlur()
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)
  expect(opacity.value).toBe('100')

  await pointer(opacity, 'pointerdown')
  await setRangeValue(opacity, '45')
  expect(ed.interactionActive).toBe(true)
  await keyDown(window, 'Escape')
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)
  expect(opacity.value).toBe('100')

  await pointer(area, 'pointerdown', { x: 50, y: 50 })
  expect(ed.interactionActive).toBe(true)
  const unmounted = root
  root = undefined
  await act(async () => { unmounted?.unmount() })
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(version)
})

test('#6248 gradient stop drags cancel on lost capture, blur, Escape, and unmount', async () => {
  const { ed, popover } = await openGradientEditor()
  const base = ed.state.doc
  const version = ed.state.version
  const thumb = () => {
    const element = popover.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[1]
    if (!element) throw new Error('Missing gradient stop')
    return element
  }

  await pointer(thumb(), 'pointerdown', { clientX: 100 })
  expect(ed.interactionActive).toBe(true)
  await pointer(thumb(), 'pointermove', { clientX: 50 })
  expect(ed.state.doc).not.toBe(base)
  await loseCapture(thumb())
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(thumb(), 'pointerdown', { clientX: 100 })
  await pointer(thumb(), 'pointermove', { clientX: 60 })
  expect(ed.interactionActive).toBe(true)
  await windowBlur()
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(thumb(), 'pointerdown', { clientX: 100 })
  await pointer(thumb(), 'pointermove', { clientX: 70 })
  expect(ed.interactionActive).toBe(true)
  const escaped = await keyDown(window, 'Escape')
  expect(escaped.defaultPrevented).toBe(true)
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(thumb(), 'pointerdown', { clientX: 100 })
  await pointer(thumb(), 'pointermove', { clientX: 80 })
  expect(ed.interactionActive).toBe(true)
  const unmounted = root
  root = undefined
  await act(async () => { unmounted?.unmount() })
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(version)
})

function audioEditor() {
  const doc = blank('Audio 6248')
  doc.schemaVersion = 40
  const shape = node('rectangle', 0, 0, 50, 50)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const clip: AnimationClip = {
    id: uid(), name: 'Clip', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once', tracks: [],
  }
  clip.motion = {
    audio: [{ id: 'track1', assetId: 'asset1', name: 'Audio 1', startMs: 0, offsetMs: 0, durationMs: 1000, volume: 0.5, muted: false }],
    audioAssets: { asset1: { format: 'wav', durationMs: 1000, data: 'UklGRi4AAABXQVZF' } },
  }
  doc.animations = [clip]
  const ed = new Editor(doc)
  editor = ed
  return { ed, clip }
}

function AudioHarness({ editor, clipId }: { editor: Editor; clipId: string }) {
  const clip = useSyncExternalStore(editor.subscribe, () => editor.state.doc.animations?.find(item => item.id === clipId))
  return clip ? <MotionAudioControls editor={editor} clip={clip} time={0} /> : null
}

async function mountAudio() {
  const { ed, clip } = audioEditor()
  root = createRoot(mount)
  await act(async () => { root?.render(<AudioHarness editor={ed} clipId={clip.id} />) })
  const track = mount.querySelector<HTMLButtonElement>('[data-motion-audio-track="track1"]')
  if (!track) throw new Error('Missing audio track')
  await act(async () => { track.click() })
  const slider = mount.querySelector<HTMLInputElement>('input[name="motion-audio-volume"]')
  if (!slider) throw new Error('Missing volume slider')
  return { ed, clip, slider }
}

test('#6248 audio volume scrub rolls back on lost capture, blur, Escape, and unmount and rejects non-primary pointers', async () => {
  const { ed, clip, slider } = await mountAudio()
  const base = ed.state.doc
  const baseVersion = ed.state.version
  const volume = () => ed.state.doc.animations?.find(item => item.id === clip.id)?.motion?.audio?.[0]?.volume

  await pointer(slider, 'pointerdown', { button: 2 })
  expect(ed.interactionActive).toBe(false)
  expect(slider.hasPointerCapture?.(1)).toBe(false)
  await pointer(slider, 'pointerdown', { button: 0, isPrimary: false })
  expect(ed.interactionActive).toBe(false)
  expect(slider.hasPointerCapture?.(1)).toBe(false)
  expect(ed.state.doc).toBe(base)

  await pointer(slider, 'pointerdown')
  expect(ed.interactionActive).toBe(true)
  await setRangeValue(slider, '30')
  expect(volume()).toBe(0.3)
  expect(ed.state.doc).not.toBe(base)
  await loseCapture(slider)
  expect(ed.interactionActive).toBe(false)
  expect(volume()).toBe(0.5)
  expect(ed.state.doc).toBe(base)
  expect(slider.value).toBe('50')

  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '35')
  expect(ed.interactionActive).toBe(true)
  await windowBlur()
  expect(ed.interactionActive).toBe(false)
  expect(volume()).toBe(0.5)
  expect(slider.value).toBe('50')

  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '40')
  expect(ed.interactionActive).toBe(true)
  const escaped = await keyDown(window, 'Escape')
  expect(escaped.defaultPrevented).toBe(true)
  expect(ed.interactionActive).toBe(false)
  expect(volume()).toBe(0.5)
  expect(slider.value).toBe('50')

  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '20')
  expect(ed.interactionActive).toBe(true)
  await pointer(slider, 'pointerup')
  expect(ed.interactionActive).toBe(false)
  expect(volume()).toBe(0.2)
  expect(ed.state.version).toBe(baseVersion + 1)

  const beforeUnmount = ed.state.doc
  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '15')
  expect(ed.interactionActive).toBe(true)
  const unmounted = root
  root = undefined
  await act(async () => { unmounted?.unmount() })
  expect(ed.interactionActive).toBe(false)
  expect(volume()).toBe(0.2)
  expect(ed.state.doc).toBe(beforeUnmount)
})

function ExportHarness({ editor, nodeId }: { editor: Editor; nodeId: string }) {
  const target = useSyncExternalStore(editor.subscribe, () => editor.state.doc.nodes[nodeId])
  return target ? <NodeExportPanel editor={editor} node={target} figmaMode={false} /> : null
}

async function mountExportPanel() {
  const doc: DesignDocument = blank('Export 6248')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 60, 40)
  shape.exportSettings = [{ id: uid(), format: 'jpeg', scale: 1, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  setLayerExportOptions(doc, shape, 0, { jpegQuality: 85 })
  const ed = new Editor(doc)
  editor = ed
  root = createRoot(mount)
  await act(async () => { root?.render(<ExportHarness editor={ed} nodeId={shape.id} />) })
  const slider = mount.querySelector<HTMLInputElement>('input[aria-label="JPG 质量 1"]')
  if (!slider) throw new Error('Missing JPG quality slider')
  const quality = () => readLayerExportOptions(ed.state.doc, ed.state.doc.nodes[shape.id], 0).jpegQuality
  return { ed, shape, slider, quality }
}

test('#6248 Sketch JPG quality drag is one transaction with Escape rollback and failure-safe cancellation', async () => {
  const { ed, slider, quality, shape } = await mountExportPanel()
  const base = ed.state.doc
  expect(slider.value).toBe('85')
  expect(ed.state.version).toBe(0)

  await pointer(slider, 'pointerdown')
  expect(ed.interactionActive).toBe(true)
  for (const next of ['84', '75', '60', '50']) await setRangeValue(slider, next)
  expect(quality()).toBe(50)
  expect(ed.state.version).toBe(0)
  await pointer(slider, 'pointerup')
  expect(ed.interactionActive).toBe(false)
  expect(quality()).toBe(50)
  expect(ed.state.version).toBe(1)
  await act(async () => { ed.undo() })
  expect(quality()).toBe(85)
  expect(ed.state.doc).toBe(base)
  const revertedVersion = ed.state.version

  await pointer(slider, 'pointerdown')
  for (const next of ['70', '40']) await setRangeValue(slider, next)
  expect(ed.interactionActive).toBe(true)
  expect(quality()).toBe(40)
  const escaped = await keyDown(slider, 'Escape')
  expect(escaped.defaultPrevented).toBe(true)
  expect(ed.interactionActive).toBe(false)
  expect(quality()).toBe(85)
  expect(slider.value).toBe('85')
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(revertedVersion)

  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '55')
  expect(ed.interactionActive).toBe(true)
  await loseCapture(slider)
  expect(ed.interactionActive).toBe(false)
  expect(quality()).toBe(85)
  expect(slider.value).toBe('85')

  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '65')
  expect(ed.interactionActive).toBe(true)
  await windowBlur()
  expect(ed.interactionActive).toBe(false)
  expect(quality()).toBe(85)
  expect(slider.value).toBe('85')

  await pointer(slider, 'pointerdown', { button: 2 })
  expect(ed.interactionActive).toBe(false)
  expect(slider.hasPointerCapture?.(1)).toBe(false)
  expect(ed.state.doc).toBe(base)
  expect(ed.authoredDocument.nodes[shape.id].exportSettings?.[0]).toBeTruthy()

  await pointer(slider, 'pointerdown')
  await setRangeValue(slider, '45')
  expect(ed.interactionActive).toBe(true)
  const unmounted = root
  root = undefined
  await act(async () => { unmounted?.unmount() })
  expect(ed.interactionActive).toBe(false)
  expect(quality()).toBe(85)
  expect(ed.state.doc).toBe(base)
  expect(ed.state.version).toBe(revertedVersion)
})
