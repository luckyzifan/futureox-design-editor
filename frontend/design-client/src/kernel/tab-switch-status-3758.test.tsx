// @vitest-environment jsdom
// Regression contract for #3758: switching documents must replace the old
// document's render stats with a loading state immediately, and strict CPU
// presentation must expose its active canvas to the idle startup-preview
// capture path instead of silently failing to capture anywhere.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { presentKernelStatus } from '../canvas-status-label'
import { blank, node } from '../model'
import { previewContentCanvas } from './content-plane'

type Job = {
  document: unknown
  options: { width: number; height: number; pageId: string; view: { x: number; y: number; zoom: number } }
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
  settled: boolean
}
const state = vi.hoisted(() => ({ jobs: [] as Job[] }))

vi.mock('./client', () => ({
  RETAINED_DOCUMENT_RELEASE_MS: 1500,
  backendPreference: () => 'cpu',
  gpuColdStartReference: false,
  renderExecutionPolicy: {
    desktopDisplay: true, desktopFullMath: true, cpuOnly: true,
    hdrCompositing: false, imageMips: false, imageAtlas: false,
  },
  KernelClient: class {
    render(document: unknown, options: Job['options']) {
      return new Promise((resolve, reject) => {
        state.jobs.push({ document, options, resolve, reject, settled: false })
      })
    }
    cancelPreview() {
      for (const job of state.jobs) if (!job.settled) {
        job.settled = true
        job.reject(new Error('PREVIEW_CANCELLED'))
      }
    }
    dispose() {}
  },
}))
vi.mock('./ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: false, suspended: false, panEnabled: true,
    zoomingIn: false, zoomingOut: false, panAfterZoomOut: false, sample: undefined,
  }),
}))
vi.mock('./presentation', async original => ({
  ...(await original<typeof import('./presentation')>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))

import { ReferenceSurface } from './Surface'

let root: Root | undefined
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function result(milliseconds: number, options: Job['options']) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(options.width * options.height * 4),
    milliseconds,
    renderMs: milliseconds,
    compileMs: 0,
    drawCalls: 0,
    triangles: 0,
    stats: { nodes: 0 },
    reason: '',
  }
}
function resolveJob(job: Job, milliseconds: number) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.resolve(result(milliseconds, job.options))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  state.jobs.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test.each([false, true])('#3758 clear stale tab stats and distinguish full-size pressure previews (reduced %s)', async reduced => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray
    constructor(data: Uint8ClampedArray, public width: number, public height: number) { this.data = data }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    putImageData: vi.fn(), drawImage: vi.fn(),
  })) as unknown as HTMLCanvasElement['getContext'])

  const first = blank('Glass')
  const firstA = node('rectangle', 0, 0, 20, 20)
  const firstB = node('ellipse', 30, 0, 20, 20)
  first.nodes[firstA.id] = firstA
  first.nodes[firstB.id] = firstB
  first.pages[0].children = [firstA.id, firstB.id]
  const second = blank('Open Peeps')
  const secondNode = node('rectangle', 0, 0, 30, 30)
  second.nodes[secondNode.id] = secondNode
  second.pages[0].children = [secondNode.id]

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const base = { pageId: first.pages[0].id, width: 300, height: 200, grid: false, backend: 'cpu' as const }
  const firstProps = { ...base, document: first, view: { x: 0, y: 0, zoom: 1 } }
  await act(async () => { root!.render(<ReferenceSurface {...firstProps} />); await flush() })
  expect(state.jobs).toHaveLength(1)
  state.jobs[0].settled = true
  state.jobs[0].resolve({ ...result(361, state.jobs[0].options), degradedDisplay: reduced })
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-status')?.textContent).toBe('CPU · 361 ms · 2 图层' + (reduced ? ' · 受限预览' : ''))
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe(String(!reduced))
  expect(host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')

  // Switch to the already-open second tab while its first frame is pending.
  const secondProps = {
    ...base, document: second, pageId: second.pages[0].id,
    view: { x: 20, y: 30, zoom: 1 }, presentationEpoch: 1,
  }
  await act(async () => { root!.render(<ReferenceSurface {...secondProps} />); await flush() })
  const pending = host.querySelector('.kernel-status')!
  expect(pending.textContent).toBe('正在绘制画布…')
  expect(pending.textContent).not.toContain('361 ms')
  expect(pending.textContent).not.toContain('2 图层')
  expect(pending.className).not.toContain('error')
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
  expect(host.querySelectorAll('canvas[data-frame-visible="true"]')).toHaveLength(0)
  expect(state.jobs).toHaveLength(2)
  resolveJob(state.jobs[1], 47)
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-status')?.textContent).toBe('CPU · 47 ms · 1 图层')
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  expect(host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')
})

test('a strict CPU surface exposes only its visible frame canvas to preview capture', () => {
  const rootElement = document.createElement('div')
  const buffer = document.createElement('canvas')
  buffer.className = 'kernel-surface-buffer'
  const hidden = document.createElement('canvas')
  hidden.className = 'kernel-surface'
  hidden.dataset.frameVisible = 'false'
  rootElement.append(buffer, hidden)
  expect(previewContentCanvas(rootElement)).toBeUndefined()
  const compositor = document.createElement('canvas')
  compositor.className = 'kernel-compositor'
  rootElement.append(compositor)
  expect(previewContentCanvas(rootElement)).toBe(compositor)
  const active = document.createElement('canvas')
  active.className = 'kernel-surface'
  active.dataset.frameVisible = 'true'
  rootElement.append(active)
  expect(previewContentCanvas(rootElement)).toBe(active)
})

test('#3758 the switching status is localized in English', () => {
  expect(presentKernelStatus('正在绘制画布…', 'en')).toBe('Drawing the canvas…')
})
