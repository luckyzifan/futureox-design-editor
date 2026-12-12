// Mounted PrototypePlayer with the real prototype event, smart-animate plan and
// encode helper. Only the render worker and the desktop FFmpeg bridge are
// replaced: a transition video must not outlive the player that requested it.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { VideoEncodeResult } from './desktop'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { PrototypePlayer } from './PrototypePlayer'

const renderer = vi.hoisted(() => ({ gate: undefined as Promise<void> | undefined, renders: 0 }))
vi.mock('./kernel/client', async importOriginal => ({
  ...await importOriginal<typeof import('./kernel/client')>(),
  KernelClient: class {
    // encodeDesktopFrames accepts PNG frames only.
    async render() {
      renderer.renders += 1
      await renderer.gate
      return { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }
    }
    dispose() {}
  },
}))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: JSDOM
let root: Root
let doc: DesignDocument
// Object URLs the page still holds: created, and not revoked yet.
let liveUrls: Set<string>
let encodeRequests: number
let finishEncode: (() => void) | undefined

beforeEach(() => {
  renderer.gate = undefined
  renderer.renders = 0
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  const globals = [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage', 'sessionStorage',
  ] as const
  for (const key of globals) {
    const val = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, val)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  // The transition clock never ticks, so the transition stays exportable.
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  // The page's object URL registry: a URL is live from createObjectURL to revokeObjectURL.
  liveUrls = new Set()
  let sequence = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:transition-${++sequence}`
    liveUrls.add(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { liveUrls.delete(url) })
  // FFmpeg accepts a request and holds it until the test answers.
  encodeRequests = 0
  finishEncode = undefined
  Object.defineProperty(dom.window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      videoEncode: {
        status: async () => ({ status: 'ok', available: true, source: 'bundled' }),
        encode: () => {
          encodeRequests += 1
          return new Promise<VideoEncodeResult>(resolve => {
            finishEncode = () => resolve({ status: 'ok', bytes: new Uint8Array([1, 2, 3, 4]), mime: 'video/mp4', container: 'mp4' })
          })
        },
      },
    },
  })
  const home = node('frame', 0, 0, 240, 160), details = node('frame', 0, 0, 240, 160), open = node('rectangle', 20, 20, 80, 40)
  home.name = 'Home'
  details.name = 'Details'
  open.name = 'Open details'
  home.children = [open.id]
  doc = blank('Proto')
  doc.schemaVersion = 4
  for (const layer of [home, details, open]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [home.id, details.id]
  doc.prototype = { startNode: home.id, interactions: {
    [open.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: details.id }] }],
  } }
  interfacePreference.set({ locale: 'en' })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

/** Turns microtasks until `done`, inside one act scope. */
const settle = (done: () => boolean = () => true) =>
  act(async () => { for (let turns = 0; turns < 500 && !done(); turns += 1) await Promise.resolve() })
const mp4Button = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('button.prototype-chip-btn')).find(button => button.textContent === 'MP4')!
const downloadLink = () => document.querySelector<HTMLAnchorElement>('a[download="prototype-transition.mp4"]')

/** Navigates for real, which leaves a smart-animate transition, and starts its MP4 export. */
async function startTransitionExport() {
  await act(async () => { root.render(<PrototypePlayer document={doc} startNode={doc.prototype?.startNode} onClose={() => {}} />) })
  await act(async () => { document.querySelector<HTMLButtonElement>('.prototype-hotspot[aria-label="Open details"]')!.click() })
  await settle(() => !!mp4Button() && !mp4Button().disabled)
  await act(async () => { mp4Button().click() })
}

test('a transition video encoded for a mounted player is revoked once the player unmounts', async () => {
  await startTransitionExport()
  await settle(() => encodeRequests > 0)
  expect(encodeRequests).toBe(1)
  expect([...liveUrls]).toEqual([])
  await act(async () => { finishEncode!() })
  await settle(() => !!downloadLink())
  expect(downloadLink()?.getAttribute('href')).toBe('blob:transition-1')
  await act(async () => { root.render(null) })
  expect([...liveUrls]).toEqual([])
})

test('unmounting the player while the transition video encodes leaves no live object URL', async () => {
  await startTransitionExport()
  await settle(() => encodeRequests > 0)
  expect(encodeRequests).toBe(1)
  // The host unmounts the player (state updates from here on are dropped)…
  await act(async () => { root.render(null) })
  // …and FFmpeg answers afterwards.
  await act(async () => { finishEncode!() })
  await settle()
  expect([...liveUrls]).toEqual([])
})

test('unmounting the player while transition frames render never asks FFmpeg to encode', async () => {
  let releaseFrames!: () => void
  renderer.gate = new Promise<void>(resolve => { releaseFrames = resolve })
  await startTransitionExport()
  expect(renderer.renders).toBeGreaterThan(0)
  await act(async () => { root.render(null) })
  await act(async () => { releaseFrames() })
  await settle()
  expect(encodeRequests).toBe(0)
  expect([...liveUrls]).toEqual([])
})
