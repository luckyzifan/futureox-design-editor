import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals, type TestDom } from './test-dom'
import { useTimelineGrid } from './use-timeline-grid'
import { useTimelineKeys } from './use-timeline-keys'
import { useMotionDock } from './use-motion-dock'
import { Editor } from './engine'
import { blank, node } from './model'
import { createClip } from './animation'

let dom: TestDom, root: ReturnType<typeof createRoot>, e: Editor
let dock: ReturnType<typeof useMotionDock>, grid: ReturnType<typeof useTimelineGrid>, keys: ReturnType<typeof useTimelineKeys>
const onSelect = vi.fn()
function Hooks({ duration = 1000 }) {
  const clip = e.state.doc.animations?.[0]
  if (!clip) throw Error('Missing animation')
  dock = useMotionDock('en')
  grid = useTimelineGrid(true, duration, 25, 'en')
  keys = useTimelineKeys({ editor: e, clip, design: true, selected: { nodeId: clip.tracks[0].nodeId, timeMs: 0 },
    onSelect, onTime: vi.fn(), timeAt: grid.timeAt, playhead: 0, locked: () => false })
  return <div>{dock.separator}<div id="area" {...keys.area}>
    <button>Interactive</button><span contentEditable suppressContentEditableWarning /><div className="animation-track-lane" />
  </div></div>
}

beforeEach(() => {
  dom = installDom(['window','document','HTMLElement','Element','Node'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const doc = blank(), n = node('rectangle')
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  doc.animations = [createClip(doc, doc.pages[0].id, [n.id])]
  e = new Editor(doc)
  root = createRoot(document.body)
  onSelect.mockClear()
  act(() => root.render(<Hooks />))
})
afterEach(() => {
  act(() => root.unmount())
  e.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
})
function capture(selector: string) {
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) throw Error(selector)
  const captures = new Set<number>()
  el.setPointerCapture = id => { captures.add(id) }
  el.hasPointerCapture = id => captures.has(id)
  el.releasePointerCapture = id => { captures.delete(id) }
  return el
}
function pointer(el: Element, type: string, y: number, metaKey = false) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientY: y, metaKey })
  Object.assign(event, { isPrimary: true, pointerId: 8 })
  act(() => { el.dispatchEvent(event) })
}
function keyboard(el: Element, key: string, extra: KeyboardEventInit = {}) {
  const event = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...extra })
  act(() => { el.dispatchEvent(event) })
  return event
}

test('the separator ignores pointerless moves and modified arrows and ends the resize on release', () => {
  const handle = capture('[role=separator]')
  if (!dock.separator) throw Error('Missing separator')
  expect(() => dock.separator && dock.separator.props.onPointerMove({})).not.toThrow()
  expect(keyboard(handle, 'ArrowUp', { metaKey: true }).defaultPrevented).toBe(false)
  expect(dock.height).toBe(316)
  pointer(handle, 'pointerdown', 200)
  pointer(handle, 'pointermove', 160)
  pointer(handle, 'pointerup', 160)
  expect(handle.hasPointerCapture(8)).toBe(false)
  pointer(handle, 'pointermove', 110)
  expect(dock.height).toBe(356)
})

test('frame labels do not force snapping when spacing is off and zero duration has no grid', () => {
  const setControl = (index: number, value: string) => {
    if (!grid.controls) throw Error('Missing grid')
    const control = grid.controls.props.children[index] as ReactElement<{ onChange(value: string): void }>
    act(() => control.props.onChange(value))
  }
  setControl(0, 'frames')
  expect(grid.timeAt(113, 1000)).toBe(113)
  setControl(1, '1')
  expect(grid.timeAt(113, 1000)).toBe(120)
  act(() => root.render(<Hooks duration={0} />))
  expect(grid.style).toBeUndefined()
})

test('Command-marquee keeps the selection, releases capture and honors IME and shortcut modifiers', () => {
  const area = capture('#area'), lane = capture('.animation-track-lane')
  pointer(lane, 'pointerdown', 2, true)
  pointer(area, 'pointermove', 22, true)
  expect(area.hasPointerCapture(8)).toBe(true)
  pointer(area, 'pointerup', 22, true)
  expect(area.hasPointerCapture(8)).toBe(false)
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ timeMs: 0 }))
  onSelect.mockClear()
  expect(keyboard(area, 'Escape', { isComposing: true }).defaultPrevented).toBe(false)
  expect(keyboard(area, 'Delete', { ctrlKey: true }).defaultPrevented).toBe(false)
  expect(onSelect).not.toHaveBeenCalled()
})

test('pan leaves controls and editable text alone and releases pointer capture while Space stays down', () => {
  const area = capture('#area')
  for (const control of area.querySelectorAll('button,span')) {
    expect(keyboard(control, ' ', { code: 'Space' }).defaultPrevented).toBe(false)
  }
  expect(keyboard(area, ' ', { code: 'Space' }).defaultPrevented).toBe(true)
  pointer(area, 'pointerdown', 200)
  expect(area.hasPointerCapture(8)).toBe(true)
  pointer(area, 'pointerup', 190)
  expect(area.hasPointerCapture(8)).toBe(false)
  expect(area.dataset.panning).toBe('ready')
})

test('Space on a focused keyframe plays on release, except after panning', () => {
  const area = capture('#area')
  const key = capture('#area button')
  key.className = 'animation-keyframe'
  area.parentElement!.className = 'animation-panel'
  const play = document.createElement('button')
  play.dataset.testid = 'timeline-inline-play'
  const click = vi.fn()
  play.addEventListener('click', click)
  area.parentElement!.append(play)
  key.focus()
  const release = () => act(() => {
    key.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }))
  })
  expect(keyboard(key, 'Enter').defaultPrevented).toBe(false)
  expect(keyboard(key, ' ', { code: 'Space', ctrlKey: true }).defaultPrevented).toBe(false)
  expect(keyboard(key, ' ', { code: 'Space' }).defaultPrevented).toBe(true)
  expect(click).not.toHaveBeenCalled()
  release()
  expect(click).toHaveBeenCalledTimes(1)
  keyboard(key, ' ', { code: 'Space' })
  pointer(area, 'pointerdown', 200)
  pointer(area, 'pointermove', 150)
  pointer(area, 'pointerup', 150)
  release()
  expect(click).toHaveBeenCalledTimes(1)
})
