// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import {
  bitmapEditSnapshot,
  bytesToPngDataUrl,
  closeBitmapEdit,
  combineSelectionMasks,
  createRectSelectionMask,
  encodeRgbaToPngBytes,
  requestBitmapEdit,
} from './bitmap-pixel-edit'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'

let root: Root | null = null
let host: HTMLDivElement | null = null
let editor: Editor | null = null

function makeBuffer(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4)
  }
  return { width, height, data }
}

function makePaddedPng(width: number, height: number) {
  const buffer = makeBuffer(width, height, (x, y) =>
    x >= 2 && x < 6 && y >= 2 && y < 6 ? [220, 40, 60, 255] : [0, 0, 0, 0],
  )
  return {
    buffer,
    uri: bytesToPngDataUrl(encodeRgbaToPngBytes(buffer.data, width, height)),
  }
}

function setup(bounds = { width: 80, height: 80 }) {
  const { buffer, uri } = makePaddedPng(8, 8)
  const doc: DesignDocument = blank('Bitmap modifiers')
  const layer = node('rectangle', 100, 100, bounds.width, bounds.height)
  const fill = { ...paint('#ffffff'), kind: 'image' as const, image: uri, fit: 'cover' as const }
  layer.fills = [fill]
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  editor = new Editor(doc)
  editor.select([layer.id])
  expect(requestBitmapEdit(editor, layer.id, fill.id)).toBe(true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const activeEditor = editor
  const activeLayer = layer
  act(() => {
    root?.render(
      <BitmapEditOverlay
        editor={activeEditor}
        node={activeEditor.state.doc.nodes[activeLayer.id]}
        paintId={fill.id}
        imageUri={uri}
        initialBuffer={buffer}
      />,
    )
  })
  const canvas = document.body.querySelector<HTMLCanvasElement>('[data-testid="bitmap-edit-interaction"]')
  if (!canvas) throw new Error('missing bitmap edit canvas')
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 80, bottom: 80, width: 80, height: 80, x: 0, y: 0, toJSON() {},
  })
  return { canvas, layer, fill, buffer, uri, editor: activeEditor }
}

function drag(
  canvas: HTMLCanvasElement,
  from: { x: number; y: number },
  to: { x: number; y: number },
  modifiers: { shiftKey?: boolean; altKey?: boolean } = {},
) {
  const down = new MouseEvent('pointerdown', { bubbles: true, clientX: from.x, clientY: from.y, button: 0, ...modifiers })
  const move = new MouseEvent('pointermove', { bubbles: true, clientX: to.x, clientY: to.y, button: 0, ...modifiers })
  const up = new MouseEvent('pointerup', { bubbles: true, clientX: to.x, clientY: to.y, button: 0, ...modifiers })
  for (const event of [down, move, up]) Object.defineProperty(event, 'pointerId', { value: 1 })
  act(() => {
    canvas.dispatchEvent(down)
    canvas.dispatchEvent(move)
    canvas.dispatchEvent(up)
  })
}

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = null
  host?.remove()
  host = null
  editor?.dispose()
  editor = null
  closeBitmapEdit()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

test('selection mask combination supports replace, Shift add and Option subtract', () => {
  const base = createRectSelectionMask(8, 8, { x: 0, y: 0, width: 2, height: 2 })
  const next = createRectSelectionMask(8, 8, { x: 4, y: 4, width: 2, height: 2 })
  const added = combineSelectionMasks(base, next, 'add')
  let addedCount = 0
  for (const value of added) if (value) addedCount++
  expect(addedCount).toBe(8)
  const removed = combineSelectionMasks(added, base, 'subtract')
  let removedCount = 0
  for (const value of removed) if (value) removedCount++
  expect(removedCount).toBe(4)
  expect(removed[(4 * 8) + 4]).toBe(1)
  expect(removed[0]).toBe(0)
  expect(combineSelectionMasks(base, next, 'replace')).toBe(next)
})

test('BitmapEditOverlay marquee adds with Shift, subtracts with Option, and auto-trims edges on confirm', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { canvas, layer, editor: active } = setup()
  drag(canvas, { x: 10, y: 10 }, { x: 29, y: 29 })
  expect(document.body.textContent ?? '').toContain('2 × 2 px')
  drag(canvas, { x: 40, y: 40 }, { x: 59, y: 59 }, { shiftKey: true })
  expect(document.body.textContent ?? '').toContain('8 像素')
  drag(canvas, { x: 10, y: 10 }, { x: 29, y: 29 }, { altKey: true })
  expect(document.body.textContent ?? '').toContain('4 像素')
  expect(document.body.textContent ?? '').not.toContain('2 × 2 px（8 像素）')
  const fill = [...(document.body.querySelectorAll('button') ?? [])].find(button => button.textContent?.trim() === '填充选区')
  if (!fill) throw new Error('missing fill button')
  act(() => { fill.click() })

  await act(async () => {
    document.body.querySelector<HTMLElement>('[data-testid="bitmap-edit-overlay"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
  })
  expect(bitmapEditSnapshot()).toBeNull()
  const updated = active.state.doc.nodes[layer.id]
  expect(updated.width).toBe(40)
  expect(updated.height).toBe(40)
  expect(updated.transform[4]).toBe(120)
  expect(updated.transform[5]).toBe(120)
  const image = updated.fills[0].image ?? ''
  expect(image).toMatch(/^data:image\/png;base64,/)
})

test('#7745 Escape keeps dirty edits until the user explicitly confirms saving them', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { canvas, layer, editor: active } = setup()
  drag(canvas, { x: 10, y: 10 }, { x: 29, y: 29 })
  const beforeUri = active.state.doc.nodes[layer.id].fills[0].image
  const fill = [...(document.body.querySelectorAll('button') ?? [])].find(button => button.textContent?.trim() === '填充选区')
  if (!fill) throw new Error('missing fill button')
  act(() => { fill.click() })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(bitmapEditSnapshot()?.nodeId).toBe(layer.id)
  expect(active.state.doc.nodes[layer.id].fills[0].image).toBe(beforeUri)
  expect(active.canUndo).toBe(false)
  await act(async()=>{document.querySelector<HTMLButtonElement>('[data-testid=bitmap-save]')!.click()})
  expect(bitmapEditSnapshot()).toBeNull()
  const updated = active.state.doc.nodes[layer.id]
  expect(updated.fills[0].image).not.toBe(beforeUri)
  expect(active.canUndo).toBe(true)
})

test('#7745 local undo, IME and discard leave the authored image untouched',async()=>{
  interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
  const {canvas,editor:active,layer}=setup()
  const button=(text:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===text)!
  const before=active.authoredDocument
  drag(canvas,{x:10,y:10},{x:29,y:29})
  act(()=>button('填充选区').click())
  expect(button('撤销一步').disabled).toBe(false)
  act(()=>button('撤销一步').click())
  expect(button('撤销一步').disabled).toBe(true)
  act(()=>button('填充选区').click())
  const ime=new KeyboardEvent('keydown',{key:'Escape',bubbles:true})
  Object.defineProperty(ime,'keyCode',{value:229})
  act(()=>{window.dispatchEvent(ime)})
  expect(document.querySelector('[role=alertdialog]')).toBeNull()
  expect(bitmapEditSnapshot()?.nodeId).toBe(layer.id)
  act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))})
  act(()=>document.querySelector<HTMLButtonElement>('[data-testid=bitmap-discard]')!.click())
  expect(active.authoredDocument).toBe(before)
  expect(active.canUndo).toBe(false)
  expect(bitmapEditSnapshot()).toBeNull()
})

test.each(['pointercancel','lostpointercapture','blur'])('#7745 %s cancels a drag before later movement',type=>{
  const {canvas}=setup()
  const send=(name:string,x:number)=>{
    const event=new MouseEvent(name,{clientX:x,clientY:x,button:0,bubbles:true})
    Object.defineProperty(event,'pointerId',{value:1})
    canvas.dispatchEvent(event)
  }
  act(()=>{send('pointerdown',10);send('pointermove',30)})
  act(()=>{if(type==='blur')window.dispatchEvent(new Event('blur'));else send(type,30)})
  act(()=>{send('pointermove',60);send('pointerup',60)})
  expect(document.querySelector('.bitmap-edit-statusbar')!.textContent).not.toContain('6 × 6')
  expect(document.querySelector('.bitmap-edit-statusbar')!.textContent).not.toContain('36 像素')
})
