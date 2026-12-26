// @vitest-environment jsdom
// Regression contracts for #5152: Convert to Hotspot preserving flows & clean
// rectangle geometry + Layers filter; while-hovering/while-pressing Sketch overlay
// hold release; setSketchNavigation keeping ordinary/start frames non-overlay;
// Rust .sketch export of MSImmutableHotspotLayer, hover/press flows, and back
// smart-animate; PrototypePlayer/PrototypeWindow R replay, RTL stepping, reduced
// motion sync, inline hotspot hints, and SketchInteractionPanel locked/back-spring fixes.
// Note: Mounted React/jsdom, real Editor, and real Rust WASM .sketch export; no real-GPU Electron acceptance claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import initKernel, { export_sketch_report_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { blank, effect, node, paint, stroke } from './model'
import { endPrototypeMaintainedTrigger, initialPrototype, prototypeEvent } from './prototype'
import { orderedPageFrames, orderedSteppablePreviewFrames } from './prototype-preview-layout'
import { PrototypePlayer } from './PrototypePlayer'
import { Preview } from './PrototypeWindow'
import { isSketchHotspot } from './sketch-hotspot'
import { setSketchOverlay, sketchOverlay } from './sketch-overlay'
import { convertSelectionToHotspot, setSketchNavigation, setSketchStart } from './sketch-prototype-actions'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let kernelReady: Promise<unknown> | undefined
async function ensureKernel() {
  if (!kernelReady) {
    const wasm = await readFile(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm'))
    kernelReady = initKernel({ module_or_path: wasm })
  }
  await kernelReady
}

function unzipJsonEntries(bytes: Uint8Array): Record<string, unknown> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: Record<string, unknown> = {}
  let offset = 0
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const compression = view.getUint16(offset + 8, true)
    const compressedSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen))
    const dataStart = offset + 30 + nameLen + extraLen
    const raw = bytes.subarray(dataStart, dataStart + compressedSize)
    offset = dataStart + compressedSize
    if (name.endsWith('.json')) {
      const payload = compression === 8 ? inflateRawSync(raw) : raw
      out[name] = JSON.parse(new TextDecoder().decode(payload))
    }
  }
  return out
}

function collectSketchLayers(nodeObj: Record<string, unknown>, out: Record<string, unknown>[] = []) {
  out.push(nodeObj)
  const layers = nodeObj.layers
  if (Array.isArray(layers)) {
    for (const child of layers) {
      if (child && typeof child === 'object') collectSketchLayers(child as Record<string, unknown>, out)
    }
  }
  return out
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
let originalMatchMedia: typeof window.matchMedia | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  originalMatchMedia = window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  }
})

test('#5152.1 Convert to Hotspot preserves existing flow, converts to clean rectangle, exports MSImmutableHotspotLayer, and matches Layers prototype filter', async () => {
  await ensureKernel()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Hotspot convert')
  doc.schemaVersion = 38
  const screenA = node('frame', 0, 0, 320, 480)
  screenA.name = 'ScreenA'
  const screenB = node('frame', 400, 0, 320, 480)
  screenB.name = 'ScreenB'
  const textBtn = node('text', 20, 20, 120, 40)
  textBtn.name = 'Next'
  textBtn.text = 'Next'
  textBtn.fills = [paint('#111111')]
  textBtn.strokes = [stroke('#222222', 2)]
  textBtn.effects = [effect('shadow')]
  screenA.children = [textBtn.id]
  doc.nodes = { [screenA.id]: screenA, [screenB.id]: screenB, [textBtn.id]: textBtn }
  doc.pages[0].children = [screenA.id, screenB.id]
  doc.prototype = {
    startNode: screenA.id,
    interactions: {
      [textBtn.id]: [{
        trigger: 'click',
        actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'slide-left', durationMs: 300 }],
      }],
    },
  }
  editor = new Editor(doc)
  editor.select([textBtn.id])
  expect(convertSelectionToHotspot(editor)).toBe(true)

  const converted = editor.state.doc.nodes[textBtn.id]
  expect(converted.kind).toBe('rectangle')
  expect(converted.text).toBe('')
  expect(converted.fills).toEqual([])
  expect(converted.strokes).toEqual([])
  expect(converted.effects).toEqual([])
  expect(isSketchHotspot(editor.state.doc, converted)).toBe(true)
  expect(editor.state.doc.prototype?.interactions[textBtn.id]).toEqual([{
    trigger: 'click',
    actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'slide-left', durationMs: 300 }],
  }])

  // Export via real Rust WASM and verify MSImmutableHotspotLayer
  const [exportedBytes] = export_sketch_report_json(JSON.stringify(editor.state.doc)) as [Uint8Array, string[]]
  const entries = unzipJsonEntries(new Uint8Array(exportedBytes))
  const pageKey = Object.keys(entries).find(k => k.startsWith('pages/'))!
  const layers = collectSketchLayers(entries[pageKey] as Record<string, unknown>)
  const hotspotLayer = layers.find(l => l._class === 'MSImmutableHotspotLayer')
  expect(hotspotLayer).toBeDefined()
  expect((hotspotLayer!.flow as Record<string, unknown>)?.animationType).toBe(1)

  // Layers panel prototyping filter detects hotspot even with empty interactions
  const hotspotOnlyDoc = blank('Hotspot filter')
  hotspotOnlyDoc.schemaVersion = 38
  const frame = node('frame', 0, 0, 320, 480)
  const hs = node('rectangle', 10, 10, 80, 40)
  frame.children = [hs.id]
  hotspotOnlyDoc.nodes = { [frame.id]: frame, [hs.id]: hs }
  hotspotOnlyDoc.pages[0].children = [frame.id]
  editor.load(hotspotOnlyDoc)
  editor.select([hs.id])
  expect(convertSelectionToHotspot(editor)).toBe(true)
  // Remove interactions while retaining hotspot metadata
  editor.change('Clear interactions', draft => { delete draft.prototype })
  await act(async () => root!.render(<Layers editor={editor!} />))
  const filterBtn = host!.querySelector<HTMLElement>('[aria-label="Filter layers"]')!
  expect(filterBtn).not.toBeNull()
  await act(async () => filterBtn.click())
  const protoOpt = [...document.querySelectorAll<HTMLElement>('button, label, input')]
    .find(el => el.textContent?.includes('Prototyping') || el.getAttribute('aria-label')?.includes('Prototyping'))!
  expect(protoOpt).not.toBeNull()
  await act(async () => protoOpt.click())
  expect(host!.querySelector(`[data-layer-id="${hs.id}"]`)).not.toBeNull()
})

test('#5152.2 Sketch overlay while-hovering and while-pressing close cleanly on leave / release', () => {
  const doc = blank('Sketch overlay hold')
  doc.schemaVersion = 38
  const home = node('frame', 0, 0, 320, 480)
  const hoverBtn = node('rectangle', 20, 20, 80, 40)
  const pressBtn = node('rectangle', 20, 80, 80, 40)
  const tooltip = node('frame', 400, 0, 160, 80)
  home.children = [hoverBtn.id, pressBtn.id]
  doc.nodes = { [home.id]: home, [hoverBtn.id]: hoverBtn, [pressBtn.id]: pressBtn, [tooltip.id]: tooltip }
  doc.pages[0].children = [home.id, tooltip.id]
  setSketchOverlay(doc, tooltip.id, 0)
  doc.prototype = {
    startNode: home.id,
    interactions: {
      [hoverBtn.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'overlay', target: tooltip.id }] }],
      [pressBtn.id]: [{ trigger: 'while-pressing', actions: [{ kind: 'overlay', target: tooltip.id }] }],
    },
  }

  let state = initialPrototype(doc, home.id, doc.pages[0].id, true)
  state = prototypeEvent(doc, state, hoverBtn.id, 'while-hovering')
  expect(state.overlays).toEqual([tooltip.id])
  expect(state.overlayPositions?.[0]?.sketchHold).toBe('while-hovering')
  // Closing via direct leave dispatch
  const afterLeave = prototypeEvent(doc, state, hoverBtn.id, 'leave')
  expect(afterLeave.overlays).toEqual([])
  // Closing via endPrototypeMaintainedTrigger
  const afterEndHover = endPrototypeMaintainedTrigger(doc, state, hoverBtn.id, 'while-hovering')
  expect(afterEndHover.overlays).toEqual([])

  // while-pressing release
  let pressState = prototypeEvent(doc, initialPrototype(doc, home.id, doc.pages[0].id, true), pressBtn.id, 'while-pressing')
  expect(pressState.overlays).toEqual([tooltip.id])
  expect(pressState.overlayPositions?.[0]?.sketchHold).toBe('while-pressing')
  expect(prototypeEvent(doc, pressState, pressBtn.id, 'mouse-up').overlays).toEqual([])
  expect(endPrototypeMaintainedTrigger(doc, pressState, pressBtn.id, 'while-pressing').overlays).toEqual([])
})

test('#5152.3 setSketchNavigation targeting ordinary/start frame never silently converts it to overlay', () => {
  const doc = blank('Overlay retarget')
  doc.schemaVersion = 38
  const frameA = node('frame', 0, 0, 320, 480)
  const triggerBtn = node('rectangle', 20, 20, 80, 40)
  const overlayB = node('frame', 400, 0, 200, 200)
  const startFrameC = node('frame', 700, 0, 320, 480)
  frameA.children = [triggerBtn.id]
  doc.nodes = { [frameA.id]: frameA, [triggerBtn.id]: triggerBtn, [overlayB.id]: overlayB, [startFrameC.id]: startFrameC }
  doc.pages[0].children = [frameA.id, overlayB.id, startFrameC.id]
  setSketchOverlay(doc, overlayB.id, 0)
  setSketchStart(doc, doc.pages[0].id, startFrameC.id, true)
  doc.prototype = {
    ...doc.prototype,
    interactions: {
      [triggerBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlayB.id }] }],
    },
  }

  setSketchNavigation(doc, [triggerBtn.id], startFrameC.id)
  expect(doc.prototype.interactions[triggerBtn.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: startFrameC.id })
  expect(sketchOverlay(doc, doc.nodes[startFrameC.id])).toBeUndefined()
  expect(doc.prototype.startNode).toBe(startFrameC.id)

  // Linking back to an actual overlay frame chooses kind: 'overlay'
  setSketchNavigation(doc, [triggerBtn.id], overlayB.id)
  expect(doc.prototype.interactions[triggerBtn.id][0].actions[0]).toMatchObject({ kind: 'overlay', target: overlayB.id })
})

test('#5152.4 Rust .sketch export preserves while-hovering/while-pressing flows and back smart-animate animationType 5', async () => {
  await ensureKernel()
  const doc = blank('Export flows 5152')
  doc.schemaVersion = 38
  const screen1 = node('frame', 0, 0, 320, 480)
  const screen2 = node('frame', 400, 0, 320, 480)
  const hoverBtn = node('rectangle', 20, 20, 80, 40)
  hoverBtn.name = 'HoverBtn'
  const pressBtn = node('rectangle', 20, 80, 80, 40)
  pressBtn.name = 'PressBtn'
  const backBtn = node('rectangle', 20, 20, 80, 40)
  backBtn.name = 'BackBtn'
  screen1.children = [hoverBtn.id, pressBtn.id]
  screen2.children = [backBtn.id]
  doc.nodes = {
    [screen1.id]: screen1,
    [screen2.id]: screen2,
    [hoverBtn.id]: hoverBtn,
    [pressBtn.id]: pressBtn,
    [backBtn.id]: backBtn,
  }
  doc.pages[0].children = [screen1.id, screen2.id]
  doc.prototype = {
    startNode: screen1.id,
    interactions: {
      [hoverBtn.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'navigate', target: screen2.id, transitionStyle: 'dissolve', durationMs: 250 }] }],
      [pressBtn.id]: [{ trigger: 'while-pressing', actions: [{ kind: 'navigate', target: screen2.id, transitionStyle: 'none' }] }],
      [backBtn.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionShouldSmartAnimate: true, durationMs: 300 }] }],
    },
  }
  const [exportedBytes] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
  const entries = unzipJsonEntries(new Uint8Array(exportedBytes))
  const pageKey = Object.keys(entries).find(k => k.startsWith('pages/'))!
  const layers = collectSketchLayers(entries[pageKey] as Record<string, unknown>)

  const exportedHover = layers.find(l => l.name === 'HoverBtn')!
  expect(exportedHover.flow).toMatchObject({ interactionTrigger: 2, animationType: 4 })
  const exportedPress = layers.find(l => l.name === 'PressBtn')!
  expect(exportedPress.flow).toMatchObject({ interactionTrigger: 4, animationType: -1 })
  const exportedBack = layers.find(l => l.name === 'BackBtn')!
  expect(exportedBack.flow).toMatchObject({ destinationArtboardID: 'back', animationType: 5 })
})

test('#5152.5 RTL stepping, Sketch inline hotspot hints, R replay of chosen frame, PrototypeWindow pageId & reducedMotion sync, and SketchInteractionPanel lock/back-spring', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchFrameOrder: 'rtl' })
  const doc = blank('Preview 5152')
  doc.schemaVersion = 38
  const leftFrame = node('frame', 0, 0, 320, 480)
  leftFrame.name = 'LeftFrame'
  const rightFrame = node('frame', 400, 0, 320, 480)
  rightFrame.name = 'RightFrame'
  const lockedBtn = node('rectangle', 20, 20, 80, 40)
  lockedBtn.locked = true
  const unlockedBack = node('rectangle', 20, 80, 80, 40)
  leftFrame.children = [lockedBtn.id, unlockedBack.id]
  doc.nodes = { [leftFrame.id]: leftFrame, [rightFrame.id]: rightFrame, [lockedBtn.id]: lockedBtn, [unlockedBack.id]: unlockedBack }
  doc.pages[0].children = [leftFrame.id, rightFrame.id]
  doc.prototype = {
    startNode: leftFrame.id,
    interactions: {
      [lockedBtn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: rightFrame.id, transitionStyle: 'dissolve' }] }],
      [unlockedBack.id]: [{ trigger: 'click', actions: [{ kind: 'back', easingCurve: 'spring', springParams: { mass: 1, stiffness: 170, damping: 18 } }] }],
    },
  }

  // RTL frame ordering
  expect(orderedPageFrames(doc, doc.pages[0].id, true, 'ltr').map(f => f.name)).toEqual(['LeftFrame', 'RightFrame'])
  expect(orderedPageFrames(doc, doc.pages[0].id, true, 'rtl').map(f => f.name)).toEqual(['RightFrame', 'LeftFrame'])
  expect(orderedSteppablePreviewFrames(doc, doc.pages[0].id, rightFrame.id, true, 'rtl').map(f => f.name)).toEqual(['RightFrame', 'LeftFrame'])

  // SketchInteractionPanel disables controls on locked layer and shows Spring editor for back action
  editor = new Editor(doc)
  editor.select([lockedBtn.id])
  await act(async () => root!.render(
    <SketchInteractionPanel editor={editor!} doc={editor!.state.doc} selection={[lockedBtn.id]} armed={false} />,
  ))
  expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Link to"]')?.disabled).toBe(true)
  expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Trigger On"]')?.disabled).toBe(true)
  expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Animation Type"]')?.disabled).toBe(true)

  editor.select([unlockedBack.id])
  await act(async () => root!.render(
    <SketchInteractionPanel editor={editor!} doc={editor!.state.doc} selection={[unlockedBack.id]} armed={false} />,
  ))
  expect(host!.querySelector('[data-testid="sketch-spring-editor"]')).not.toBeNull()

  // Inline Sketch PrototypePlayer (non-native >64 MiB fallback) flashes hotspot hints on click
  await act(async () => root!.render(
    <PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={leftFrame.id} onClose={() => {}} />,
  ))
  const viewport = document.querySelector<HTMLElement>('[data-testid="prototype-viewport"]')!
  expect(viewport.hasAttribute('data-sketch-hints')).toBe(false)
  await act(async () => { viewport.click() })
  expect(viewport.getAttribute('data-sketch-hints')).toBe('true')

  // PrototypeWindow syncs reducedMotion into interfacePreference
  const statePayload: PrototypeWindowState = {
    locale: 'en',
    frameOrder: 'rtl',
    sketchAppearance: 'dark',
    reducedMotion: true,
    revision: 1,
    start: leftFrame.id,
    page: doc.pages[0].id,
    selection: leftFrame.id,
    follow: true,
    floating: false,
    playbackRequest: 1,
    snapshot: JSON.stringify(doc),
  }
  const bridge: PrototypeWindowBridge = {
    close: vi.fn(async () => {}),
    read: vi.fn(async () => statePayload),
    onChange: () => () => {},
    follow: vi.fn(async () => {}),
    floating: vi.fn(async () => {}),
    flag: vi.fn(async () => {}),
    reveal: vi.fn(async () => {}),
  }
  interfacePreference.set({ reducedMotion: false })
  await act(async () => {
    root!.render(<Preview host={bridge} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(interfacePreference.getSnapshot().reducedMotion).toBe(true)
})
