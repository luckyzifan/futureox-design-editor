import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'
import { blank, node } from './model'
import { SketchOffsetPathPanel } from './SketchOffsetPathPanel'
import { NumberField } from './fields'

test.each(['pointercancel', 'Escape', 'blur'] as const)('#5416 Sketch Offset Path scrub %s restores displayed and authored preview', async (cancel) => {
  const dom = installDom(['window','document','navigator','HTMLElement','HTMLInputElement','HTMLButtonElement','Element','Node','Event','MouseEvent','KeyboardEvent','localStorage'])
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const frames = new Map<number, FrameRequestCallback>()
  let idx = 0
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (frame: FrameRequestCallback) => { frames.set(++idx, frame); return idx },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
  })
  const flush = () => { for (const [id, frame] of [...frames]) if (frames.delete(id)) frame(0) }
  const pointer = (type: string, x: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x })
    Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } })
    return event
  }
  const doc = blank('Offset Path'), shape = node('rectangle', 0, 0, 100, 80)
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editor.select([shape.id])
  const original = editor.state.doc
  const mount = document.createElement('div'); document.body.append(mount)
  const attached = createRoot(mount)
  try {
    await act(async () => attached.render(<SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[shape.id]} />))
    const scrub = mount.querySelector<HTMLElement>('.number-scrub')!
    Object.assign(scrub, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false })
    const field = mount.querySelector<HTMLInputElement>('[role="spinbutton"]')!
    const slider = mount.querySelector<HTMLInputElement>('input[type="range"]')!
    const values = () => ({ field: field.value, aria: field.getAttribute('aria-valuenow'), slider: slider.value, offset: editor.state.doc.nodes[shape.id].pathOffset ?? 0, undo: editor.canUndo })
    expect(values()).toEqual({ field: '0', aria: '0', slider: '0', offset: 0, undo: false })
    await act(async () => {
      scrub.dispatchEvent(pointer('pointerdown', 10))
      document.dispatchEvent(pointer('pointermove', 15))
      flush()
    })
    expect(values()).toEqual({ field: '5', aria: '5', slider: '5', offset:5, undo:false })
    await act(async () => {
      if (cancel === 'pointercancel') document.dispatchEvent(pointer('pointercancel', 15))
      else if (cancel === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      else window.dispatchEvent(new Event('blur'))
    })
    const cancelled = values()
    expect(cancelled).toEqual({ field:'0', aria:'0', slider:'0', offset:0, undo:false })
    expect(frames.size).toBe(0)
    // The panel owns its preview transaction; restoring this gesture does not
    // commit or discard that transaction. A second drag releases normally.
    expect(editor.interactionActive).toBe(true)
    await act(async () => {
      scrub.dispatchEvent(pointer('pointerdown', 10))
      document.dispatchEvent(pointer('pointermove', 14))
      document.dispatchEvent(pointer('pointerup', 17))
      flush()
    })
    expect(values()).toEqual({ field:'7', aria:'7', slider:'7', offset:7, undo:false })
    expect(frames.size).toBe(0)
    await act(async () => {
      document.dispatchEvent(pointer('pointermove', 30))
      document.dispatchEvent(pointer('pointercancel', 30))
      flush()
    })
    expect(values()).toEqual({ field:'7', aria:'7', slider:'7', offset:7, undo:false })
    // Cancel the panel's own transaction and prove no stray authored offset.
    const cancelPanel = [...mount.querySelectorAll('button')].find(button => button.textContent === 'Cancel')
    expect(cancelPanel).toBeTruthy()
    await act(async () => cancelPanel?.click())
    expect(editor.state.doc).toBe(original)
    expect(editor.interactionActive).toBe(false)
    expect(editor.canUndo).toBe(false)
    expect(values()).toEqual({ field:'0', aria:'0', slider:'0', offset:0, undo:false })
  } finally {
    await act(async () => { attached.unmount() }); editor.dispose(); mount.remove()
    interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
  }
})

test('#5416 standalone NumberField cancels unpublished frames without onChange and reverts one published value', async () => {
  const dom = installDom(['window','document','navigator','HTMLElement','HTMLInputElement','Element','Node','Event','MouseEvent','KeyboardEvent','localStorage'])
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (frame: FrameRequestCallback) => { frames.set(++frameId, frame); return frameId },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
  })
  const flush = () => { for (const [id, frame] of [...frames]) if (frames.delete(id)) frame(0) }
  const pointer = (target: EventTarget, type: string, x: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x })
    Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } })
    target.dispatchEvent(event)
  }
  const mount = document.createElement('div'); document.body.append(mount)
  const root = createRoot(mount), callbacks: number[] = []
  function Harness() {
    const [value, setValue] = useState(10)
    return <NumberField label="Offset" value={value} onChange={next => { callbacks.push(next); setValue(next) }} />
  }
  try {
    await act(async () => root.render(<Harness />))
    const scrub = mount.querySelector<HTMLElement>('.number-scrub')!
    const field = mount.querySelector<HTMLInputElement>('[role="spinbutton"]')!
    Object.assign(scrub, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false })
    await act(async () => {
      pointer(scrub, 'pointerdown', 10)
      pointer(document, 'pointermove', 15)
      pointer(document, 'pointercancel', 15)
      flush()
    })
    expect(callbacks).toEqual([])
    expect(field.value).toBe('10')
    expect(frames.size).toBe(0)

    await act(async () => {
      pointer(scrub, 'pointerdown', 10)
      pointer(document, 'pointermove', 15)
      flush()
    })
    expect(callbacks).toEqual([15])
    await act(async () => {
      pointer(document, 'pointermove', 20)
      pointer(document, 'pointercancel', 20)
      flush()
    })
    expect(callbacks).toEqual([15, 10])
    expect(field.value).toBe('10')
    expect(field.getAttribute('aria-valuenow')).toBe('10')
    expect(frames.size).toBe(0)

    await act(async () => {
      pointer(scrub, 'pointerdown', 10)
      pointer(document, 'pointermove', 15)
      pointer(document, 'pointerup', 17)
      flush()
      pointer(document, 'pointercancel', 17)
    })
    expect(callbacks).toEqual([15, 10, 17])
    expect(field.value).toBe('17')
    expect(field.getAttribute('aria-valuenow')).toBe('17')
    expect(frames.size).toBe(0)
  } finally {
    await act(async () => root.unmount()); mount.remove()
    dom.window.close(); vi.unstubAllGlobals()
  }
})

test('#6227 number scrub clamps overshoot at min so reversing drag responds immediately', async () => {
  const dom = installDom(['window','document','navigator','HTMLElement','HTMLInputElement','Element','Node','Event','MouseEvent','KeyboardEvent','localStorage'])
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (frame: FrameRequestCallback) => { frames.set(++frameId, frame); return frameId },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
  })
  const flush = () => { for (const [id, frame] of [...frames]) if (frames.delete(id)) frame(0) }
  const pointer = (target: EventTarget, type: string, x: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x })
    Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } })
    target.dispatchEvent(event)
  }
  const mount = document.createElement('div'); document.body.append(mount)
  const root = createRoot(mount), values: number[] = []
  function Harness() {
    const [value, setValue] = useState(10)
    return <NumberField label="Opacity" value={value} min={0} max={100} step={1}
      onChange={next => { values.push(next); setValue(next) }} />
  }
  try {
    await act(async () => root.render(<Harness />))
    const scrub = mount.querySelector<HTMLElement>('.number-scrub')!
    Object.assign(scrub, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false })
    await act(async () => {
      pointer(scrub, 'pointerdown', 100)
      pointer(document, 'pointermove', -200)
      flush()
    })
    expect(values.at(-1)).toBe(0)
    // 300px of leftward overshoot must not become a dead zone: reversing 100px immediately reaches 100.
    await act(async () => {
      pointer(document, 'pointermove', -100)
      flush()
    })
    expect(values.at(-1)).toBe(100)
    await act(async () => { pointer(document, 'pointerup', -100); flush() })
    expect(frames.size).toBe(0)
  } finally {
    await act(async () => root.unmount()); mount.remove()
    dom.window.close(); vi.unstubAllGlobals()
  }
})

test('#5416 unmount during offset scrub must not reopen the parent preview transaction', async () => {
  const dom = installDom(['window','document','navigator','HTMLElement','HTMLInputElement','HTMLButtonElement','Element','Node','Event','MouseEvent','KeyboardEvent','localStorage'])
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  let nextFrame = 0
  const frames = new Map<number, FrameRequestCallback>()
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (frame: FrameRequestCallback) => { frames.set(++nextFrame, frame); return nextFrame },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
  })
  const doc = blank('Offset unmount'), shape = node('rectangle', 0, 0, 100, 80)
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editor.select([shape.id])
  const original = editor.state.doc
  const mount = document.createElement('div'); document.body.append(mount)
  const root = createRoot(mount)
  const pointer = (target: EventTarget, type: string, x: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x })
    Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } })
    target.dispatchEvent(event)
  }
  let mounted = true
  try {
    await act(async () => root.render(<SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[shape.id]} />))
    const scrub = mount.querySelector<HTMLElement>('.number-scrub')!
    Object.assign(scrub, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false })
    await act(async () => {
      pointer(scrub, 'pointerdown', 10)
      pointer(document, 'pointermove', 15)
      for (const [id, frame] of [...frames]) if (frames.delete(id)) frame(0)
      pointer(document, 'pointermove', 20)
    })
    expect(editor.state.doc.nodes[shape.id].pathOffset).toBe(5)
    expect(editor.interactionActive).toBe(true)
    expect(frames.size).toBe(1)
    await act(async () => root.unmount())
    mounted = false
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc).toBe(original)
    expect(editor.canUndo).toBe(false)
    expect(frames.size).toBe(0)
  } finally {
    if (mounted) await act(async () => root.unmount())
    editor.dispose(); mount.remove(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
  }
})
