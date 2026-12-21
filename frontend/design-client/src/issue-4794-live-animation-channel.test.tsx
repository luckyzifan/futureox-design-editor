// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { createClip, type AnimationSample } from './animation'
import { Editor } from './engine'
import { blank, node } from './model'
import {
  isLiveAnimationActive,
  publishLiveAnimationSample,
  useLiveAnimationClipId,
  useLiveAnimationSample,
} from './live-animation-preview'

const surfaceState = vi.hoisted(() => ({ jobs: [] as Array<{ animation?: AnimationSample }>, cancels: 0 }))

vi.mock('./kernel/client', () => ({
  RETAINED_DOCUMENT_RELEASE_MS: 1500,
  backendPreference: () => 'cpu',
  gpuColdStartReference: false,
  renderExecutionPolicy: {
    desktopDisplay: true,
    desktopFullMath: true,
    cpuOnly: true,
    hdrCompositing: false,
    imageMips: false,
    imageAtlas: false,
  },
  KernelClient: class {
    render(_document: unknown, options: { animation?: AnimationSample }) {
      surfaceState.jobs.push(options)
      return Promise.reject(new Error('PREVIEW_CANCELLED'))
    }
    cancelPreview() { surfaceState.cancels++ }
    dispose() {}
  },
}))
vi.mock('./kernel/ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./kernel/use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: false, suspended: false, panEnabled: true, zoomingIn: false, zoomingOut: false,
    panAfterZoomOut: false, sample: undefined,
  }),
}))
vi.mock('./kernel/presentation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./kernel/presentation')>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))

import { ReferenceSurface } from './kernel/Surface'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const cleanups: Array<() => void> = []

function fixture() {
  const doc = blank('Live animation channel')
  const rect = node('rectangle', 20, 30, 100, 80)
  rect.name = 'Card'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id])
  doc.animations = [clip]
  const editor = new Editor(doc)
  return { doc, rect, clip, editor }
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  surfaceState.jobs.length = 0
  surfaceState.cancels = 0
})

test('live animation samples notify sample readers per frame while clip readers only re-render on clip changes', () => {
  const { editor, clip } = fixture()
  let sampleRenders = 0, clipRenders = 0
  function SampleProbe() {
    sampleRenders++
    return <div data-testid="sample">{useLiveAnimationSample(editor)?.timeMs ?? 'none'}</div>
  }
  function ClipProbe() {
    clipRenders++
    return <div data-testid="clip">{useLiveAnimationClipId(editor) ?? 'none'}</div>
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => { root.render(<><SampleProbe /><ClipProbe /></>) })
  cleanups.push(() => {
    act(() => { root.unmount() })
    host.remove()
  })
  const clipBaseline = clipRenders
  // Activating playback changes the clip identity once; later frame samples
  // only notify the per-frame sample reader.
  act(() => { publishLiveAnimationSample(editor, { clipId: clip.id, timeMs: 0 }) })
  expect(clipRenders).toBe(clipBaseline + 1)
  const sampleBaseline = sampleRenders
  const clipActiveRenders = clipRenders
  for (let frame = 1; frame < 30; frame++) {
    act(() => { publishLiveAnimationSample(editor, { clipId: clip.id, timeMs: frame * 16 }) })
  }
  expect(sampleRenders).toBeGreaterThanOrEqual(sampleBaseline + 29)
  expect(clipRenders).toBe(clipActiveRenders)
  expect(host.querySelector('[data-testid="sample"]')?.textContent).toBe(String(29 * 16))
  expect(host.querySelector('[data-testid="clip"]')?.textContent).toBe(clip.id)
  act(() => { publishLiveAnimationSample(editor, null) })
  expect(host.querySelector('[data-testid="sample"]')?.textContent).toBe('none')
  expect(host.querySelector('[data-testid="clip"]')?.textContent).toBe('none')
  expect(clipRenders).toBe(clipActiveRenders + 1)
  editor.dispose()
})

test('live animation channel rejects stale samples on revision edits while selection and camera write-through stay live', () => {
  const { editor, rect, clip } = fixture()
  const sample = { clipId: clip.id, timeMs: 400 }
  publishLiveAnimationSample(editor, sample)
  expect(isLiveAnimationActive(editor)).toBe(true)
  publishLiveAnimationSample(editor, { clipId: 'missing-clip', timeMs: 100 })
  expect(isLiveAnimationActive(editor)).toBe(false)
  publishLiveAnimationSample(editor, sample)
  editor.select([rect.id])
  editor.set({ view: { x: 50, y: 60, zoom: 2 }, hover: rect.id, hoverSource: 'canvas' })
  expect(isLiveAnimationActive(editor)).toBe(true)
  editor.update([rect.id], { opacity: 0.5 }, '修改透明度')
  expect(isLiveAnimationActive(editor)).toBe(false)
  editor.dispose()
})

test('ReferenceSurface consumes live playback samples from the external channel without a host prop', async () => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  const { editor, doc, clip } = fixture()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const props = {
    document: doc,
    pageId: doc.pages[0].id,
    width: 800,
    height: 600,
    view: { x: 0, y: 0, zoom: 1 },
    grid: false,
    backend: 'cpu' as const,
    animationSource: editor,
  }
  await act(async () => {
    root.render(<ReferenceSurface {...props} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  cleanups.push(() => {
    act(() => { root.unmount() })
    host.remove()
  })
  expect(surfaceState.jobs.at(-1)?.animation).toBeUndefined()
  for (const timeMs of [100, 250, 500, 900]) {
    await act(async () => {
      publishLiveAnimationSample(editor, { clipId: clip.id, timeMs })
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    expect(surfaceState.jobs.at(-1)?.animation).toEqual({ clipId: clip.id, timeMs })
  }
  await act(async () => {
    publishLiveAnimationSample(editor, null)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(surfaceState.jobs.at(-1)?.animation).toBeUndefined()
  editor.dispose()
})
