import { afterEach, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { CanvasScrollbars } from './CanvasScrollbars'
import { Editor } from './engine'
import { blank } from './model'

let cleanup = () => {}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function fixture() {
  const dom = new JSDOM('<div id="root"></div>')
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true })) vi.stubGlobal(key, value)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const editor = new Editor(blank()), callback = vi.fn(), root = createRoot(document.getElementById('root')!)
  const entries = [{ id: 'frame', parent: 'page', matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], bounds: { x: 0, y: 0, width: 2000, height: 1600 }, depth: 0, ancestors: [], locked: false }]
  const render = () => act(() => root.render(<CanvasScrollbars editor={editor} entries={entries.map(entry => ({ ...entry }))} view={editor.state.view} size={{ width: 800, height: 600 }} onPanGestureChange={callback} />))
  render()
  const bar = document.querySelector('.horizontal') as HTMLElement
  const thumb = bar.querySelector('.canvas-scrollbar-thumb') as HTMLElement
  let captured = false
  bar.setPointerCapture = () => { captured = true }; bar.hasPointerCapture = () => captured; bar.releasePointerCapture = () => { captured = false }
  function event(type: string, x: number, pointerId = 7, target: HTMLElement = bar) {
    const ev = new dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX: x })
    Object.defineProperty(ev, 'pointerId', { value: pointerId })
    act(() => target.dispatchEvent(ev))
  }
  cleanup = () => { act(() => root.unmount()); editor.dispose(); dom.window.close() }
  return { editor, callback, render, bar, thumb, event }
}
const translateX = (thumb: HTMLElement) => {
  const match = /translate3d\(([-0-9.e]+)px/.exec(thumb.style.transform)
  return parseFloat(match?.[1] ?? 'NaN')
}
const scaleX = (thumb: HTMLElement) => {
  const match = /scaleX\(([-0-9.e]+)\)/.exec(thumb.style.transform)
  return parseFloat(match?.[1] ?? 'NaN')
}
test('thumb range stays fixed while dragging and renderer receives held/released lifecycle', () => {
  const f = fixture(), scale = scaleX(f.thumb), offset = translateX(f.thumb)
  expect(f.thumb.style.left).toBe('')
  expect(f.thumb.style.top).toBe('')
  expect(f.thumb.style.width).toBe('')
  expect(f.thumb.style.height).toBe('')
  expect(f.thumb.style.transform).toContain('translate3d(')
  f.event('pointerdown', 100, 7, f.thumb)
  expect(f.callback.mock.calls).toEqual([[true]])
  f.event('pointermove', 140); f.editor.flushPendingView(); f.render()
  expect(scaleX(f.thumb)).toBeCloseTo(scale)
  expect(translateX(f.thumb)).toBeCloseTo(offset + 40)
  f.event('pointerup', 140, 99)
  expect(f.callback.mock.calls).toEqual([[true]])
  f.event('pointerup', 150)
  expect(f.callback.mock.calls).toEqual([[true], [false]])
  expect(f.editor.state.view.x).not.toBe(0)
})
test.each(['pointercancel', 'lostpointercapture'])('%s ends only the matching gesture', kind => {
  const f = fixture(); f.event('pointerdown', 100, 7, f.thumb)
  f.event(kind, 100, 99); expect(f.callback.mock.calls).toEqual([[true]])
  f.event(kind, 100); expect(f.callback.mock.calls).toEqual([[true], [false]])
})
test('page replacement clears a held scrollbar before the new canvas gesture', () => {
  const f = fixture(); f.event('pointerdown', 100, 7, f.thumb)
  f.editor.state.page = 'another-page'; f.render()
  expect(f.callback.mock.calls).toEqual([[true], [false]])
})
