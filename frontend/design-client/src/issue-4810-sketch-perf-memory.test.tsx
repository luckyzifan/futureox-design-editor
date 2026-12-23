import { act, Profiler, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Layers } from './Layers'
import { NumberField } from './fields'
import { BlurEffectPanel } from './BlurEffectPanel'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { SketchAssetBrowser } from './SketchAssetBrowser'
import { Editor } from './engine'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge } from './desktop'
import { blank, effect, node, paint } from './model'
import { interfacePreference } from './interface-preference'

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
const sessions: DesktopSession[] = []
let frames: FrameRequestCallback[] = []

function makeEditor(doc = blank('Issue 4810')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

const flushFrames = () => { for (const frame of frames.splice(0)) frame(0) }

beforeEach(() => {
  dom = installDom(
    ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'],
    '<!doctype html><html><body><div id="root"></div></body></html>',
  )
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  frames = []
  installTestGlobals({
    requestAnimationFrame: (frame: FrameRequestCallback) => { frames.push(frame); return frames.length },
    cancelAnimationFrame: () => {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  })
  mount = document.getElementById('root') as HTMLDivElement
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  sessions.splice(0).forEach(session => session.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

function pointerEvent(type: string, clientX: number, movementX = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 12 })
  Object.defineProperties(event, {
    pointerId: { value: 7 }, isPrimary: { value: true }, movementX: { value: movementX },
  })
  return event
}

test('256 selected layers coalesce scroll into the virtual window and keep rows selected', async () => {
  const doc = blank('Layers 4810'), ids = Array.from({ length: 256 }, (_, index) => {
    const item = node('rectangle', index * 4, 0, 40, 24)
    item.name = `Layer ${index}`
    doc.nodes[item.id] = item
    return item.id
  })
  doc.pages[0].children = ids
  const editor = makeEditor(doc)
  editor.select(ids)
  let renders = 0
  await act(async () => {
    root.render(<Profiler id="layers" onRender={() => { renders++ }}><Layers editor={editor} showPages={false} /></Profiler>)
  })
  const list = mount.querySelector<HTMLDivElement>('.layer-list')!
  const baseRenders = renders
  await act(async () => {
    for (let step = 1; step <= 60; step++) {
      list.scrollTop = step * 50
      list.dispatchEvent(new Event('scroll'))
    }
    expect(frames).toHaveLength(1)
    flushFrames()
  })
  expect(renders).toBe(baseRenders + 1)
  const rendered = [...mount.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  expect(rendered.length).toBeGreaterThan(10)
  expect(rendered.every(row => row.getAttribute('aria-selected') === 'true')).toBe(true)
  const afterScroll = renders
  await act(async () => {
    list.scrollTop = list.scrollTop + 1
    list.dispatchEvent(new Event('scroll'))
    flushFrames()
  })
  expect(renders).toBe(afterScroll)
})

test('idle NumberFields own no global capture listeners; gestures attach and release them', async () => {
  const docAdd = vi.spyOn(document, 'addEventListener')
  const docRemove = vi.spyOn(document, 'removeEventListener')
  const winAdd = vi.spyOn(window, 'addEventListener')
  const winRemove = vi.spyOn(window, 'removeEventListener')
  const pointerTypes = new Set(['pointermove', 'pointerup', 'pointercancel', 'pointerlockchange'])
  const fieldCalls = (spy: typeof docAdd) => spy.mock.calls.filter(([type]) => pointerTypes.has(String(type)) || (type === 'keydown' && spy === winAdd))
  function Fields() {
    const [value, setValue] = useState(10)
    return <>
      {Array.from({ length: 51 }, (_, index) =>
        <NumberField key={index} label={`Field ${index}`} value={value + index}
          onChange={next => { if (index === 0) setValue(next) }} />)}
      <output data-testid="field-value">{value}</output>
    </>
  }
  await act(async () => root.render(<Fields />))
  expect(docAdd.mock.calls.filter(([type]) => pointerTypes.has(String(type)))).toHaveLength(0)
  expect(winAdd.mock.calls.filter(([type]) => pointerTypes.has(String(type)))).toHaveLength(0)
  expect(winAdd.mock.calls.filter(([type, , capture]) => type === 'keydown' && capture === true).length).toBeLessThanOrEqual(1)
  const scrub = mount.querySelector<HTMLElement>('.number-scrub')!
  Object.assign(scrub, { setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => false })
  await act(async () => { scrub.dispatchEvent(pointerEvent('pointerdown', 10)) })
  expect(docAdd.mock.calls.some(([type, , capture]) => type === 'pointermove' && capture === true)).toBe(true)
  await act(async () => { document.dispatchEvent(pointerEvent('pointermove', 15, 5)) })
  expect(mount.querySelector('[data-testid="field-value"]')?.textContent).toBe('15')
  await act(async () => { document.dispatchEvent(pointerEvent('pointerup', 15, 5)) })
  expect(docRemove.mock.calls.filter(([type]) => pointerTypes.has(String(type))).length).toBeGreaterThanOrEqual(4)
  expect(winRemove.mock.calls.filter(([type]) => pointerTypes.has(String(type))).length).toBeGreaterThanOrEqual(2)
  expect(fieldCalls(docAdd).length).toBeGreaterThan(0)
})

test('closed Glass and Blur effect popovers do not mount hidden NumberFields', async () => {
  const glass = createGlassEffect('sketch')
  const blur = effect('gaussian-blur')
  await act(async () => {
    root.render(<>
      <GlassEffectPanel effect={glass} mode="sketch" styleScale={1} openOnCreate={false} onOpened={() => {}} onChange={() => {}} />
      <BlurEffectPanel effect={blur} layer={{ width: 120, height: 80 }} label="图层模糊" styleScale={1}
        coordinateScale={[1, 1]} openOnCreate={false} onOpened={() => {}} onChange={() => {}} actions={null} />
    </>)
  })
  expect(mount.querySelectorAll('input')).toHaveLength(0)
})

test('property preview keeps panelSnapshot frozen until commit and then publishes the authored result', () => {
  const doc = blank('Preview 4810'), rect = node('rectangle', 0, 0, 80, 60)
  rect.fills = [paint('#123456')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])
  const snapshot = editor.panelSnapshot()
  const lease = editor.acquirePropertyPreview([{ kind: 'solid-fill', nodeId: rect.id, fillId: rect.fills[0].id, fillIndex: 0 }])
  expect(lease).toBeTruthy()
  expect(editor.previewProperty(lease!, { color: '#ff0000' })).toBe('preview')
  expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#ff0000')
  expect(editor.panelSnapshot()).toBe(snapshot)
  expect(editor.panelSnapshot().doc.nodes[rect.id].fills[0].color).toBe('#123456')
  expect(editor.commitProperty(lease!)).toBe('committed')
  const committed = editor.panelSnapshot()
  expect(committed).not.toBe(snapshot)
  expect(committed.doc.nodes[rect.id].fills[0].color).toBe('#ff0000')
})

test('Editor.dispose and reclaim release cached inactive tab histories', () => {
  const first = makeEditor(blank('A'))
  first.change('rename', draft => { draft.name = 'A1' })
  expect(first.load(blank('B'))).toBe(true)
  const histories = (first as unknown as { tabHistories: Map<string, { core: { free(): void } }> }).tabHistories
  expect(histories.size).toBe(1)
  const cached = [...histories.values()][0]
  const free = vi.spyOn(cached.core, 'free')
  first.reclaimInactiveTabHistories()
  expect(free).toHaveBeenCalledOnce()
  expect(histories.size).toBe(0)

  const second = makeEditor(blank('C'))
  second.change('rename', draft => { draft.name = 'C1' })
  expect(second.load(blank('D'))).toBe(true)
  const secondHistories = (second as unknown as { tabHistories: Map<string, { core: { free(): void } }> }).tabHistories
  const cachedSecond = [...secondHistories.values()][0]
  const freeSecond = vi.spyOn(cachedSecond.core, 'free')
  second.dispose()
  editors.splice(editors.indexOf(second), 1)
  expect(freeSecond).toHaveBeenCalledOnce()
  expect(secondHistories.size).toBe(0)
})

test('DesktopSession.reclaimInactiveMemory releases inactive tab histories and saved source text', () => {
  const editor = makeEditor(blank('Current'))
  const bridge = { version: 1 } as unknown as DesktopBridge
  const session = new DesktopSession(bridge, editor, async (): Promise<LeaveDecision> => 'discard')
  sessions.push(session)
  const internals = session as unknown as {
    currentDocument: { id: string }
    sourceSavedText: Map<string, unknown>
  }
  internals.sourceSavedText.set(internals.currentDocument.id, { json: 'current' })
  internals.sourceSavedText.set('inactive-doc', { json: 'inactive' })
  const reclaim = vi.spyOn(editor, 'reclaimInactiveTabHistories')
  expect(session.reclaimInactiveMemory()).toBe(true)
  expect(reclaim).toHaveBeenCalledOnce()
  expect(internals.sourceSavedText.size).toBe(0)
})

test('Sketch asset browser bounds rendered cards, shares one IntersectionObserver, and End reaches the last asset', async () => {
  let observers = 0, peakObservers = 0
  class SharedObserver {
    private active = true
    constructor(_callback: IntersectionObserverCallback) { observers++; peakObservers = Math.max(peakObservers, observers) }
    observe() {}
    unobserve() {}
    disconnect() { if (this.active) { this.active = false; observers-- } }
    takeRecords(): IntersectionObserverEntry[] { return [] }
  }
  installTestGlobals({ IntersectionObserver: SharedObserver })
  const doc = blank('Assets 4810')
  const items = Array.from({ length: 120 }, (_, index) => ({ id: `asset-${index}`, name: `Asset ${index}`, detail: 'symbol' }))
  await act(async () => {
    root.render(<SketchAssetBrowser editor={undefined} doc={doc} items={items} category="symbols" id="assets-4810"
      title="Components" icon={<span />} needle="" empty="None" en={false}
      actions={() => null} insert={() => {}} returnToCanvas={() => {}} />)
  })
  const cards = () => [...mount.querySelectorAll<HTMLButtonElement>('.asset-select')]
  const ids = () => cards().map(card => card.dataset.assetId)
  const first = ids()
  expect(first.length).toBeGreaterThan(0)
  expect(first.length).toBeLessThanOrEqual(48)
  expect(first).toContain('asset-0')
  expect(first).not.toContain('asset-119')
  expect(observers).toBe(1)
  const list = mount.querySelector<HTMLElement>('.sketch-asset-list')!
  await act(async () => {
    list.scrollTop = 1000
    list.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(cards().length).toBeGreaterThan(0)
  expect(cards().length).toBeLessThanOrEqual(48)
  expect(ids()).not.toEqual(first)
  expect(observers).toBe(1)
  list.focus()
  await act(async () => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })) })
  const last = cards().find(card => card.dataset.assetId === 'asset-119')
  expect(last).toBeDefined()
  expect(document.activeElement).toBe(last)
  expect(last?.getAttribute('aria-pressed')).toBe('true')
  expect(cards().length).toBeLessThanOrEqual(48)
  await act(async () => { last!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })) })
  expect(document.activeElement).toBe(cards().find(card => card.dataset.assetId === 'asset-0'))
  expect(ids()).not.toContain('asset-119')
  expect(observers).toBe(1)
  const start = cards().find(card => card.dataset.assetId === 'asset-0')!
  await act(async () => { start.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })) })
  expect(document.activeElement).toBe(cards().find(card => card.dataset.assetId === 'asset-119'))
  expect(cards().length).toBeLessThanOrEqual(48)
  expect(peakObservers).toBe(1)
  await act(async () => root.render(null))
  expect(observers).toBe(0)
})
