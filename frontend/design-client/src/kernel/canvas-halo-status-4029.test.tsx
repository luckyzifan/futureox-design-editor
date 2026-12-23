// @vitest-environment jsdom
// A retained picture and a refused first frame need distinct feedback.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'
import { presentKernelStatus } from '../canvas-status-label'

type Job = {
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
    render(_document: unknown, options: Job['options']) {
      return new Promise((resolve, reject) => {
        state.jobs.push({ options, resolve, reject, settled: false })
      })
    }
    cancelPreview() {}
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

const HALO = 'Combined filter dependency halo exceeds 2048 device pixels'
const RETAINED = '当前视口精修受限，已保留缓存画面'

let root: Root | undefined
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function resolveJob(job: Job, milliseconds = 21) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.resolve({
    backend: 'cpu' as const,
    bytes: new Uint8Array(job.options.width * job.options.height * 4),
    milliseconds,
    renderMs: milliseconds,
    compileMs: 0,
    drawCalls: 0,
    triangles: 0,
    stats: { nodes: 0 },
    reason: '',
  })
}
function rejectJob(job: Job, message: string) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.reject(new Error(message))
}

async function setup() {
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

  const doc = blank('117')
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const props = {
    document: doc,
    pageId: doc.pages[0].id,
    width: 800,
    height: 600,
    view: { x: 0, y: 0, zoom: 1 },
    grid: false,
    backend: 'cpu' as const,
  }
  return { doc, host, props }
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  state.jobs.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#4029 a first 3200% frame refused by halo pressure is localized, not a red raw error', async () => {
  const { host, props } = await setup()
  const onRenderFailure = vi.fn()
  await act(async () => {
    root!.render(<ReferenceSurface {...props} view={{ x: 0, y: 0, zoom: 32 }} onRenderFailure={onRenderFailure} />)
    await flush()
  })
  expect(state.jobs).toHaveLength(1)
  rejectJob(state.jobs[0], HALO)
  await act(async () => { await flush() })
  // Retry once before settling the opening request.
  expect(state.jobs).toHaveLength(2)
  rejectJob(state.jobs[1], HALO)
  await act(async () => { await flush() })
  expect(state.jobs).toHaveLength(2)

  const status = host.querySelector('.kernel-status')!
  expect(status.className).not.toContain('error')
  expect(status.textContent).toBe('当前视口超出渲染限制，暂时无法显示画面')
  expect(presentKernelStatus(status.textContent!, 'en')).toBe('Rendering limits prevent this viewport from being displayed.')
  expect(host.textContent).not.toContain('Combined filter dependency halo')
  expect(onRenderFailure).toHaveBeenCalledOnce()
  expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')
})

test('#4029 a 3200% halo refusal after a document refresh keeps the displayed frame and localizes', async () => {
  const { doc, host, props } = await setup()
  const onRenderFailure = vi.fn()
  await act(async () => {
    root!.render(<ReferenceSurface {...props} view={{ x: 0, y: 0, zoom: 32 }} onRenderFailure={onRenderFailure} />)
    await flush()
  })
  expect(state.jobs).toHaveLength(1)
  resolveJob(state.jobs[0])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-status')?.className).not.toContain('error')
  expect(host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')

  // An immutable refresh of the same document/page at 3200%: the previous
  // request's document identity differs, but its frame still covers the view.
  const refreshed = { ...doc }
  await act(async () => {
    root!.render(<ReferenceSurface {...props} document={refreshed} view={{ x: 0, y: 0, zoom: 32 }} onRenderFailure={onRenderFailure} />)
    await flush()
  })
  expect(state.jobs).toHaveLength(2)
  rejectJob(state.jobs[1], HALO)
  await act(async () => { await flush() })
  expect(state.jobs).toHaveLength(3)
  rejectJob(state.jobs[2], HALO)
  await act(async () => { await flush() })

  const status = host.querySelector('.kernel-status')!
  expect(status.className).not.toContain('error')
  expect(status.textContent).toBe(RETAINED)
  expect(host.textContent).not.toContain('Combined filter dependency halo')
  expect(onRenderFailure).not.toHaveBeenCalled()
  expect(host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')
})

test('#4029 a stale frame from a different epoch is not advertised as retained', async () => {
  const { host, props } = await setup()
  const onRenderFailure = vi.fn()
  await act(async () => { root!.render(<ReferenceSurface {...props} />) })
  await act(async () => { resolveJob(state.jobs[0]); await flush() })
  await act(async () => {
    root!.render(<ReferenceSurface {...props} presentationEpoch={1} onRenderFailure={onRenderFailure} />)
  })
  for (const job of [1, 2]) await act(async () => { rejectJob(state.jobs[job], HALO); await flush() })
  expect(host.querySelector('[data-frame-visible="true"]')).toBeNull()
  expect(host.querySelector('.kernel-status')?.textContent).toBe('当前视口超出渲染限制，暂时无法显示画面')
  expect(onRenderFailure).toHaveBeenCalledOnce()
})

test('#5500 a retired native-preparation transport retries once without surfacing raw IPC text', async () => {
  const { host, props } = await setup()
  const onRenderFailure = vi.fn()
  await act(async () => {
    root!.render(<ReferenceSurface {...props} onRenderFailure={onRenderFailure} />)
    await flush()
  })
  expect(state.jobs).toHaveLength(1)
  rejectJob(state.jobs[0], "Error invoking remote method 'native-preparation:request': Error: Native preparation closed")
  await act(async () => { await flush() })
  expect(state.jobs).toHaveLength(2)
  expect(host.querySelector('.kernel-status.error')).toBeNull()
  expect(host.textContent).not.toContain('Error invoking remote method')
  resolveJob(state.jobs[1])
  await act(async () => { await flush() })
  expect(host.querySelector('.kernel-status.error')).toBeNull()
  expect(host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')
  expect(onRenderFailure).not.toHaveBeenCalled()
})

test('#5500 a repeated preparation failure is sanitized and bounded', async () => {
  const { host, props } = await setup()
  await act(async () => { root!.render(<ReferenceSurface {...props} />) })
  for (const index of [0, 1]) {
    await act(async () => {
      rejectJob(state.jobs[index], "Error invoking remote method 'native-preparation:request': Error: Native preparation worker exited")
      await flush()
    })
  }
  await act(async () => { await flush() })
  expect(state.jobs).toHaveLength(2)
  const status = host.querySelector('.kernel-status.error')
  expect(status?.textContent).toBe('Native preparation worker exited')
  expect(host.textContent).not.toContain('Error invoking remote method')
})

test('#4029 a genuine 3200% render error is still shown as a red error', async () => {
  const { host, props } = await setup()
  const onRenderFailure = vi.fn()
  await act(async () => {
    root!.render(<ReferenceSurface {...props} view={{ x: 0, y: 0, zoom: 32 }} onRenderFailure={onRenderFailure} />)
    await flush()
  })
  expect(state.jobs).toHaveLength(1)
  rejectJob(state.jobs[0], 'GPU surface exploded')
  await act(async () => { await flush() })

  expect(state.jobs).toHaveLength(1)
  expect(host.querySelector('.kernel-status.error')?.textContent).toBe('GPU surface exploded')
  expect(onRenderFailure).toHaveBeenCalledOnce()
})
