// @vitest-environment jsdom
// Regression contract for #3686: an already displayed picture is not a red
// render failure when a later decoded-image budget refusal arrives.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'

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

let root: Root | undefined
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve() }
const decodedMessage = 'Decoded image budget exceeded: 4096x2731 source pixels cannot fit without loss; automatic downsampling is disabled'

function result(options: Job['options']) {
  return {
    backend: 'cpu' as const,
    bytes: new Uint8Array(options.width * options.height * 4),
    milliseconds: 12,
    renderMs: 12,
    compileMs: 0,
    drawCalls: 0,
    triangles: 0,
    stats: { nodes: 0 },
    reason: '',
  }
}
function resolveJob(job: Job) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.resolve(result(job.options))
}
function rejectJob(job: Job, message = decodedMessage) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.reject(new Error(message))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  state.jobs.length = 0
  interfacePreference.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function setup(locale: 'zh-CN' | 'en') {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray
    constructor(data: Uint8ClampedArray, public width: number, public height: number) { this.data = data }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    putImageData: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  await act(async () => { interfacePreference.set({ locale }) })
  const doc = blank('Hero')
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const base = { document: doc, pageId: doc.pages[0].id, width: 120, height: 80, grid: false, backend: 'cpu' as const }
  const props = { ...base, view: { x: 0, y: 0, zoom: 1 } }
  const onRenderFailure = vi.fn()
  const render = (next = props, extra: Record<string, unknown> = {}) => act(async () => {
    root!.render(<ReferenceSurface {...next} onRenderFailure={onRenderFailure} {...extra} />)
    await flush()
  })
  return { base, props, onRenderFailure, render, host }
}

test.each([
  ['zh-CN', '图片解码超出像素预算，当前画面已保留'],
  ['en', 'Decoded image budget exceeded. The current picture is retained.'],
] as const)('a displayed reference frame retains a non-error localized status after decoded budget refusal (%s)', async (locale, retained) => {
  const h = await setup(locale)
  await h.render()
  expect(state.jobs).toHaveLength(1)
  await act(async () => { resolveJob(state.jobs[0]); await flush() })
  expect(h.host.querySelector('.kernel-status.error')).toBeNull()
  expect(h.host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')

  await h.render({ ...h.props, view: { x: 0, y: 0, zoom: 2 } })
  expect(state.jobs).toHaveLength(2)
  await act(async () => { rejectJob(state.jobs[1]); await flush() })
  expect(state.jobs).toHaveLength(3)
  await act(async () => { rejectJob(state.jobs[2]); await flush() })

  const status = h.host.querySelector('.kernel-status')!
  expect(status.className).not.toContain('error')
  expect(status.textContent).toBe(retained)
  expect(status.textContent).not.toContain(decodedMessage)
  expect(h.onRenderFailure).not.toHaveBeenCalled()
  expect(h.host.querySelector<HTMLCanvasElement>('canvas.kernel-surface')?.dataset.frameVisible).toBe('true')
})

test.each([
  ['zh-CN', '图片解码超出像素预算，当前画面已保留'],
  ['en', 'Decoded image budget exceeded. The current picture is retained.'],
] as const)('without a usable frame a decoded budget refusal stays an explicit localized error (%s)', async (locale, localized) => {
  const h = await setup(locale)
  await h.render()
  expect(state.jobs).toHaveLength(1)
  await act(async () => { rejectJob(state.jobs[0]); await flush() })
  expect(state.jobs).toHaveLength(2)
  await act(async () => { rejectJob(state.jobs[1]); await flush() })

  const status = h.host.querySelector('.kernel-status.error')!
  expect(status).toBeTruthy()
  expect(status.textContent).toBe(localized)
  expect(status.textContent).not.toContain(decodedMessage)
  expect(h.onRenderFailure).toHaveBeenCalledOnce()
})
