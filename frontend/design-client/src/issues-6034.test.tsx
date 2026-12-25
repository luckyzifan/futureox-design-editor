// @vitest-environment jsdom
// Issue #6034: combined shape corners/operands, Sketch mask direction,
// Mask Image command, and border-only Boolean conversion.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, defaultTextStyle, validateDocument, type DesignDocument } from './model'
import { rectangleCornerTarget, uniformCornerTarget } from './canvas-material-handles'
import { canEditSketchCorners } from './sketch-corner-commands'
import { sketchUnionDropOperands } from './layer-drop'
import { VectorEngine, binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'
import { encodePngDataUri } from './png-rgba'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface() {
    useLayoutEffect(() => {}, [])
    return <div data-testid="surface-boundary" />
  } }
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  if (typeof globalThis.ResizeObserver !== 'function')
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  if (typeof globalThis.PointerEvent !== 'function')
    globalThis.PointerEvent = MouseEvent as unknown as typeof PointerEvent
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function renderRgba(doc: DesignDocument, width = 160, height = 140, background?: string) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width, height, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'analytic', ...(background ? { background } : {}),
    }))
  } finally { engine.free() }
}
function pixelAt(rgba: Uint8Array, x: number, y: number, width = 160) {
  const offset = (y * width + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}
async function mountInspector(instance: Editor) {
  await act(async () => root!.render(
    <PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>,
  ))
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

// 2x2 opaque black PNG and 2x2 semi-transparent PNG for exact alpha checks.
const OPAQUE_PNG = encodePngDataUri(2, 2, new Uint8Array([
  0, 0, 0, 255, 0, 0, 0, 255,
  0, 0, 0, 255, 0, 0, 0, 255,
]))
const ALPHA_PNG = encodePngDataUri(2, 2, new Uint8Array([
  255, 0, 0, 127, 255, 0, 0, 127,
  255, 0, 0, 127, 255, 0, 0, 127,
]))

function imageLayer(x: number, y: number, width: number, height: number, uri = OPAQUE_PNG) {
  const layer = node('rectangle', x, y, width, height)
  layer.fills = [{ ...paint('#ffffff', 'image'), image: uri, fit: 'cover' }]
  return layer
}

test('#6034.1 Sketch combined shape exposes a uniform outer-contour corner radius, handles, commands and rounded WASM geometry', async () => {
  const doc = blank('Combined corners')
  doc.schemaVersion = 4
  const a = node('rectangle', 20, 20, 60, 40)
  const b = node('rectangle', 40, 20, 60, 40)
  a.fills = [paint('#e85d4c')]
  b.fills = [paint('#3b82f6')]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  await dispatchEditorCommand(editor, 'boolean-union')
  const unionId = editor.state.selection[0]
  const union = editor.state.doc.nodes[unionId]
  expect(union.booleanOperation).toBe('union')
  expect(rectangleCornerTarget(union)).toBe(true)
  expect(uniformCornerTarget(union)).toBe(true)
  expect(canEditSketchCorners(editor)).toBe(true)

  const sharp = renderRgba(editor.state.doc)
  expect(pixelAt(sharp, 21, 21)[3]).toBe(255)
  await mountInspector(editor)
  expect(host!.querySelector('[data-testid="boolean-inspector-section"]')).not.toBeNull()
  const input = host!.querySelector<HTMLInputElement>('input[aria-label="圆角"]')
  expect(input).not.toBeNull()
  expect(host!.querySelector('.sketch-corner-controls')?.getAttribute('data-uniform-only')).toBe('true')
  expect(host!.querySelector('button[aria-label="独立圆角"]')).toBeNull()
  await commitInput(input!, '16')
  expect(editor.state.doc.nodes[unionId].radii).toEqual([16, 16, 16, 16])
  const rounded = renderRgba(editor.state.doc)
  expect(pixelAt(rounded, 21, 21)[3]).toBe(0)
  expect(pixelAt(rounded, 50, 30)[3]).toBe(255)
  expect(Buffer.compare(rounded, sharp)).not.toBe(0)

  // Layer > Corners commands operate on combined shapes and stay undoable.
  await dispatchEditorCommand(editor, 'sketch-corners-max')
  expect(editor.state.doc.nodes[unionId].radii).toEqual([1e7, 1e7, 1e7, 1e7])
  await dispatchEditorCommand(editor, 'sketch-corners-reset')
  expect(editor.state.doc.nodes[unionId].radii).toEqual([0, 0, 0, 0])
  editor.undo()
  expect(editor.state.doc.nodes[unionId].radii).toEqual([1e7, 1e7, 1e7, 1e7])

  const reopened = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(editor.state.doc)))) as DesignDocument
  expect(() => validateDocument(reopened)).not.toThrow()
})

test('#6034.2 Sketch combine accepts editable text, frames and component instances and preserves child styles', async () => {
  // Text stays editable as a Boolean operand.
  const textDoc = blank('Text boolean')
  textDoc.schemaVersion = 4
  const plate = node('rectangle', 0, 0, 120, 80)
  plate.fills = [paint('#e85d4c')]
  const label = node('text', 20, 10, 80, 60)
  label.name = 'Editable label'
  label.text = 'A'
  label.textStyle = defaultTextStyle()
  label.fills = [paint('#ffffff')]
  textDoc.nodes = { [plate.id]: plate, [label.id]: label }
  textDoc.pages[0].children = [plate.id, label.id]
  editor = new Editor(textDoc)
  editor.select([plate.id, label.id])
  const items = canvasContextItems(editor, { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: false } as never, 'sketch')
  expect(items.find(i => i.command === 'boolean-subtract')?.disabled).toBe(false)
  await dispatchEditorCommand(editor, 'boolean-subtract')
  const textResult = editor.state.doc.nodes[editor.state.selection[0]]
  expect(textResult.booleanOperation).toBe('subtract')
  expect(textResult.children).toEqual([plate.id, label.id])
  expect(editor.state.doc.nodes[label.id]).toMatchObject({ kind: 'text', text: 'A', fills: label.fills })

  // Frame and component instance operands are admitted in one combined shape.
  const componentDoc = blank('Frame + instance boolean')
  componentDoc.schemaVersion = 4
  const main = node('frame', 230, 10, 50, 50)
  main.component = { variants: {}, properties: {} }
  const masterChild = node('rectangle', 5, 5, 40, 40)
  masterChild.fills = [paint('#00ff00')]
  main.children = [masterChild.id]
  const instance = node('frame', 250, 80, 50, 50)
  instance.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
  const frame = node('frame', 100, 80, 50, 50)
  const frameChild = node('rectangle', 5, 5, 20, 20)
  frameChild.fills = [paint('#0000ff')]
  frame.children = [frameChild.id]
  frame.fills = [paint('#ff0000')]
  componentDoc.nodes = {
    [main.id]: main, [masterChild.id]: masterChild, [instance.id]: instance,
    [frame.id]: frame, [frameChild.id]: frameChild,
  }
  componentDoc.pages[0].children = [frame.id, instance.id, main.id]
  editor.dispose()
  editor = new Editor(componentDoc)
  editor.select([frame.id, instance.id])
  await dispatchEditorCommand(editor, 'boolean-union')
  const combined = editor.state.doc.nodes[editor.state.selection[0]]
  expect(combined.booleanOperation).toBe('union')
  expect(combined.children).toEqual([frame.id, instance.id])
  // Child styling data is retained unchanged on each operand.
  expect(editor.state.doc.nodes[frame.id].fills).toEqual(frame.fills)
  expect(editor.state.doc.nodes[frameChild.id].fills).toEqual(frameChild.fills)
  expect(editor.state.doc.nodes[instance.id].instance?.componentId).toBe(main.id)
  // Both operands resolve into real WASM combined geometry (frame background and instance subtree).
  const rendered = renderRgba(editor.state.doc, 350, 180)
  expect(pixelAt(rendered, 110, 90, 350)).toEqual([255, 0, 0, 255])
  expect(pixelAt(rendered, 285, 105, 350)[3]).toBe(255)
})

test('#6034.2 layer-tree drag shape over shape auto-Unions in Sketch', async () => {
  const doc = blank('Auto union drop')
  doc.schemaVersion = 4
  const target = node('rectangle', 20, 20, 60, 40)
  const dragged = node('ellipse', 50, 30, 60, 40)
  target.fills = [paint('#e85d4c')]
  dragged.fills = [paint('#3b82f6')]
  doc.nodes = { [target.id]: target, [dragged.id]: dragged }
  doc.pages[0].children = [target.id, dragged.id]
  editor = new Editor(doc)
  expect(sketchUnionDropOperands(doc, doc.pages[0].id, [dragged.id], target.id)).toEqual([target.id, dragged.id])

  await act(async () => root!.render(<Layers editor={editor!} showPages={false} />))
  const rowOf = (id: string) => host!.querySelector<HTMLElement>(`[data-layer-id="${id}"]`)!
  const rowTarget = rowOf(target.id), rowDragged = rowOf(dragged.id)
  const rect = (top: number, height = 25) => ({ left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
  rowTarget.getBoundingClientRect = () => rect(100)
  rowDragged.getBoundingClientRect = () => rect(125)
  const data = new Map<string, string>()
  const dataTransfer = {
    effectAllowed: 'move', dropEffect: 'move',
    setData: (key: string, value: string) => data.set(key, value),
    getData: (key: string) => data.get(key) ?? '',
  }
  const dragEvent = (type: string, target: Element, clientY: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { clientY: number }
    Object.defineProperty(event, 'clientY', { value: clientY })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    target.dispatchEvent(event)
    return event
  }
  await act(async () => { dragEvent('dragstart', rowDragged, 132); dragEvent('dragover', rowTarget, 112) })
  expect(host!.querySelector(`[data-layer-id="${target.id}"]`)?.getAttribute('data-drop-position')).toBe('union')
  await act(async () => { dragEvent('drop', rowTarget, 112) })
  const combined = editor.state.doc.nodes[editor.state.selection[0]]
  expect(combined.booleanOperation).toBe('union')
  expect(new Set(combined.children)).toEqual(new Set([target.id, dragged.id]))
  editor.undo()
  expect(editor.state.doc.nodes[target.id].booleanOperation).toBeUndefined()
})

test('#6034.2 combining border-only shapes promotes the border color to the result fill', async () => {
  const doc = blank('Stroke-only boolean')
  doc.schemaVersion = 4
  const a = node('rectangle', 10, 10, 40, 40)
  const b = node('rectangle', 30, 30, 40, 40)
  a.fills = []; b.fills = []
  a.strokes = [stroke('#d946ef', 4)]
  b.strokes = [stroke('#2563eb', 2)]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  await dispatchEditorCommand(editor, 'boolean-union')
  const result = editor.state.doc.nodes[editor.state.selection[0]]
  // Sketch inherits the bottom operand style and promotes its border paint.
  expect(result.fills.map(fill => fill.color)).toEqual(['#d946ef'])
  expect(result.strokes).toEqual([])
  const pixels = renderRgba(editor.state.doc)
  expect(pixelAt(pixels, 20, 20)).toEqual([217, 70, 239, 255])
})

test('#6034.4 Sketch Mask Selection uses an above shape for an opaque photo and moves it below the image', async () => {
  const doc = blank('Opaque photo mask')
  doc.schemaVersion = 4
  const photo = imageLayer(10, 10, 120, 100, OPAQUE_PNG)
  photo.name = 'OpaquePhoto'
  const oval = node('ellipse', 40, 30, 60, 60)
  oval.name = 'MaskOvalAbove'
  oval.fills = [paint('#10b981')]
  doc.nodes = { [photo.id]: photo, [oval.id]: oval }
  doc.pages[0].children = [photo.id, oval.id]
  editor = new Editor(doc)
  editor.select([photo.id, oval.id])
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'mask-selection')
  const after = editor.authoredDocument
  const groupId = after.pages[0].children[0]
  const group = after.nodes[groupId]
  expect(group.kind).toBe('group')
  expect(group.name).toBe('蒙版组')
  expect(group.children).toEqual([oval.id, photo.id])
  expect(after.nodes[oval.id]).toMatchObject({ mask: true, maskType: 'shape', maskChain: 'start' })
  expect(after.nodes[photo.id].mask).toBe(false)
  expect(() => validateDocument(after)).not.toThrow()
  const masked = renderRgba(after)
  expect(pixelAt(masked, 15, 15)[3]).toBe(0)
  expect(pixelAt(masked, 70, 60)).toEqual([0, 0, 0, 255])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('#6034.4 Sketch Mask Selection still uses a lowest transparent image as the mask', async () => {
  const doc = blank('Alpha photo mask')
  doc.schemaVersion = 4
  const photo = imageLayer(10, 10, 120, 100, ALPHA_PNG)
  const oval = node('ellipse', 40, 30, 60, 60)
  oval.fills = [paint('#10b981')]
  doc.nodes = { [photo.id]: photo, [oval.id]: oval }
  doc.pages[0].children = [photo.id, oval.id]
  editor = new Editor(doc)
  editor.select([photo.id, oval.id])
  await dispatchEditorCommand(editor, 'mask-selection')
  const groupId = editor.state.doc.pages[0].children[0]
  expect(editor.state.doc.nodes[groupId].children).toEqual([photo.id, oval.id])
  expect(editor.state.doc.nodes[photo.id]).toMatchObject({ mask: true, maskType: 'shape' })
  expect(editor.state.doc.nodes[oval.id].mask).toBe(false)
})

test('#6034.3 Layer > Mask > Mask Image creates a grouped rectangle mask and matches Sketch command/menu wiring', async () => {
  const doc = blank('Mask Image')
  doc.schemaVersion = 4
  const photo = imageLayer(30, 40, 80, 60, OPAQUE_PNG)
  photo.transform = [1, 0, 0, 1, 30, 40]
  doc.nodes = { [photo.id]: photo }
  doc.pages[0].children = [photo.id]
  editor = new Editor(doc)
  editor.select([photo.id])
  const entry = canvasMenuItems(editor, { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: false } as never).find(i => i.command === 'mask-image')
  expect(entry?.disabled).toBe(false)
  await dispatchEditorCommand(editor, 'mask-image')
  const after = editor.state.doc
  const groupId = after.pages[0].children[0]
  const group = after.nodes[groupId]
  expect(group.kind).toBe('group')
  expect(group.name).toBe('蒙版组')
  expect(group.children).toHaveLength(2)
  const [maskId, imageId] = group.children
  expect(imageId).toBe(photo.id)
  expect(after.nodes[maskId]).toMatchObject({ kind: 'rectangle', mask: true, maskType: 'shape', maskChain: 'start', width: 80, height: 60 })
  expect(after.nodes[imageId].transform).toEqual([1, 0, 0, 1, 0, 0])
  expect(group.transform).toEqual([1, 0, 0, 1, 30, 40])
  expect(editor.state.selection).toEqual([groupId])
  expect(() => validateDocument(after)).not.toThrow()
  const masked = renderRgba(after)
  expect(pixelAt(masked, 40, 50)).toEqual([0, 0, 0, 255])
  expect(pixelAt(masked, 10, 10)[3]).toBe(0)
  editor.undo()
  expect(editor.state.doc.pages[0].children).toEqual([photo.id])
  expect(editor.state.doc.nodes[photo.id].transform).toEqual([1, 0, 0, 1, 30, 40])
})
test('#6034.2 pointer layer drag shape over shape also auto-Unions in Sketch', async () => {
  const doc = blank('Pointer auto union')
  doc.schemaVersion = 4
  const target = node('rectangle', 20, 20, 60, 40)
  const dragged = node('ellipse', 50, 30, 60, 40)
  target.fills = [paint('#e85d4c')]
  dragged.fills = [paint('#3b82f6')]
  doc.nodes = { [target.id]: target, [dragged.id]: dragged }
  doc.pages[0].children = [target.id, dragged.id]
  editor = new Editor(doc)
  await act(async () => root!.render(<Layers editor={editor!} showPages={false} />))
  const rowOf = (id: string) => host!.querySelector<HTMLElement>(`[data-layer-id="${id}"]`)!
  const rowTarget = rowOf(target.id), rowDragged = rowOf(dragged.id)
  const rect = (top: number, height = 25) => ({ left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
  rowTarget.getBoundingClientRect = () => rect(100)
  rowDragged.getBoundingClientRect = () => rect(125)
  const list = host!.querySelector<HTMLElement>('.layer-list')!
  const inner = list.firstElementChild as HTMLElement
  list.getBoundingClientRect = () => rect(100, 50)
  inner.getBoundingClientRect = () => rect(100, 50)
  const original = document.elementFromPoint
  document.elementFromPoint = () => rowTarget
  const captured = new Map<Element, Set<number>>()
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  const oldSet = proto.setPointerCapture, oldHas = proto.hasPointerCapture, oldRel = proto.releasePointerCapture
  proto.setPointerCapture = function (this: HTMLElement, id: number) { let set = captured.get(this); if (!set) { set = new Set(); captured.set(this, set) } set.add(id) }
  proto.hasPointerCapture = function (this: HTMLElement, id: number) { return captured.get(this)?.has(id) ?? false }
  proto.releasePointerCapture = function (this: HTMLElement, id: number) { captured.get(this)?.delete(id) }
  const pointer = (type: string, target: Element, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  }
  try {
    await act(async () => {
      pointer('pointerdown', rowDragged, 80, 132)
      pointer('pointermove', rowDragged, 80, 112)
      pointer('pointermove', rowDragged, 80, 112)
    })
    expect(host!.querySelector<HTMLElement>(`[data-layer-id="${target.id}"]`)?.getAttribute('data-drop-position')).toBe('union')
    await act(async () => { pointer('pointerup', rowDragged, 80, 112) })
    const combined = editor.state.doc.nodes[editor.state.selection[0]]
    expect(combined.booleanOperation).toBe('union')
    expect(new Set(combined.children)).toEqual(new Set([target.id, dragged.id]))
  } finally {
    document.elementFromPoint = original
    proto.setPointerCapture = oldSet; proto.hasPointerCapture = oldHas; proto.releasePointerCapture = oldRel
  }
})
