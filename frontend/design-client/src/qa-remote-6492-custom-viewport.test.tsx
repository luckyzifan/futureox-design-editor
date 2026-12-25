// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { nestedPrototypeView, nestedPrototypeScroll, nestedPrototypeClip } from './prototype-nested-scroll'
import { nestedPrototypeLocalClip } from './prototype-player-helpers'
import { scene } from './geometry'
import { writeSketchViewport } from './sketch-prototype-viewport'
import { interfacePreference } from './interface-preference'
import { PrototypePlayer } from './PrototypePlayer'
import { stepPrototypeFrameState, type PrototypeState } from './prototype'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

let root: Root | undefined
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: function (this: HTMLElement, options?: ScrollToOptions) {
      this.scrollLeft = options?.left ?? 0
      this.scrollTop = options?.top ?? 0
    },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  renderedDocs.length = 0
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function mount(doc: DesignDocument, startNode: string, onClose: () => void = () => {}) {
  await act(async () => {
    root?.render(React.createElement(PrototypePlayer, { document: doc, startNode, onClose }))
  })
}

function frame(name: string, x: number, y: number, width: number, height: number) {
  const item = node('frame', x, y, width, height)
  item.name = name
  return item
}

function rect(name: string, x: number, y: number, width: number, height: number) {
  const item = node('rectangle', x, y, width, height)
  item.name = name
  return item
}


test.each(['vertical','horizontal','both'] as const)('#6492 custom Sketch overlay %s viewport owns only its enabled axes', async mode => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Custom Overlay Viewport')
  doc.schemaVersion = 43
  const home = frame('Home', 0, 0, 400, 300)
  const open = rect('Open Custom Sheet', 10, 10, 100, 30)
  home.children = [open.id]
  const overlay = frame('Custom Sheet', 400, 0, 640, 800)
  overlay.prototypeOverflow = mode
  overlay.clip = true
  const target = rect('Deep target', 540, 700, 100, 100)
  const fixed = rect('Fixed top', 10, 10, 100, 30)
  fixed.fixedToViewport = true
  overlay.children = [target.id, fixed.id]
  doc.nodes = { [home.id]: home, [open.id]: open, [overlay.id]: overlay, [target.id]: target, [fixed.id]: fixed }
  doc.pages[0].children = [home.id, overlay.id]
  doc.prototype = { startNode: home.id, interactions: { [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }], [target.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }] } }
  writeSketchViewport(doc, overlay.id, { name: 'Custom', width: 320, height: 300 })
  await mount(doc, home.id)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Custom Sheet"]')?.click() })
  const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')!
  expect(overlayEl).not.toBeNull()
  const hotspot = () => host.querySelector<HTMLButtonElement>(`[data-prototype-owner="${target.id}"]`)!
  expect(hotspot()).not.toBeNull()
  const initialClip = hotspot().style.clipPath
  for (const [dx, dy] of [[1000,0],[0,1000]]) {
    await act(async () => overlayEl.dispatchEvent(new window.WheelEvent('wheel', { deltaX: dx, deltaY: dy, clientX: 10, clientY: 10, bubbles: true, cancelable: true })))
  }
  const back = renderedDocs.at(-1)!
  const actual = back.nodes[target.id].transform.slice(4)
  const fixedPosition = back.nodes[fixed.id].transform.slice(4)
  console.log('CUSTOM_VIEWPORT_6492',JSON.stringify({mode,initialClip,after:hotspot().style.clipPath,actual,fixedPosition,width:overlayEl.style.width,height:overlayEl.style.height}))
  expect(actual).toEqual([mode==='vertical'?540:220,mode==='horizontal'?700:200])
  expect(fixedPosition).toEqual([10,10])
  expect(initialClip).toBe('inset(100%)')
  expect(hotspot().style.clipPath==='inset(100%)').toBe(mode!=='both')
  expect(doc.nodes[overlay.id].width).toBe(640)
  expect(doc.nodes[overlay.id].height).toBe(800)
})

test('custom viewport scrolls empty frame extent without changing authored dimensions, normal viewport unchanged', () => {
 const doc = blank('Content extent')
 const root = frame('Root', 0, 0, 640, 800)
 root.prototypeOverflow = 'both'; root.clip = true
 doc.nodes[root.id] = root; doc.pages[0].children = [root.id]
 const original = structuredClone(doc)
 const ordinary = nestedPrototypeView(doc, root.id, {}, true, true)
 expect(ordinary.ranges.get(root.id)?.max).toEqual({x:0,y:0})
 const custom = nestedPrototypeView(doc, root.id, {}, true, true, {width:320,height:300})
 expect(custom.ranges.get(root.id)?.max).toEqual({x:320,y:500})
 expect(nestedPrototypeScroll(custom,scene(custom.doc,doc.pages[0].id),{x:10,y:10},{x:1000,y:1000},{})).toEqual({id:root.id,x:320,y:500})
 expect(nestedPrototypeScroll(custom,scene(custom.doc,doc.pages[0].id),{x:321,y:301},{x:1000,y:1000},{})).toBeUndefined()
 const larger = nestedPrototypeView(doc,root.id,{},true,true,{width:800,height:900})
 expect(larger.ranges.get(root.id)?.max).toEqual({x:0,y:0})
 expect(doc).toEqual(original)
})
test('rotated hotspots clip in viewport-local coordinates without changing root dimensions', () => {
 const doc = blank('Rotated Custom')
 const root = frame('Root',0,0,640,800)
 root.prototypeOverflow='vertical';root.clip=true
 const child = rect('Rotated',100,700,100,20)
 child.transform=[0,1,-1,0,100,700]
 root.children=[child.id]
 doc.nodes={[root.id]:root,[child.id]:child};doc.pages[0].children=[root.id]
 const viewport={width:320,height:300}
 const view=nestedPrototypeView(doc,root.id,{},true,true,viewport)
 let table=new Map(scene(view.doc,doc.pages[0].id).map(e=>[e.id,e]))
 expect(nestedPrototypeLocalClip(view.ranges,view.doc,table,table.get(child.id)!)).toBe('inset(100%)')
 const scrolled=nestedPrototypeView(doc,root.id,{[root.id]:{x:0,y:500}},true,true,viewport)
 table=new Map(scene(scrolled.doc,doc.pages[0].id).map(e=>[e.id,e]))
 expect(nestedPrototypeLocalClip(scrolled.ranges,scrolled.doc,table,table.get(child.id)!)).toBe('polygon(0px 0px,100px 0px,100px 20px,0px 20px)')
 expect(scrolled.doc.nodes[root.id].height).toBe(800)
 expect(doc.nodes[child.id].transform[5]).toBe(700)
})
