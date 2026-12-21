// @vitest-environment jsdom
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { createClip } from './animation'
import { Editor } from './engine'
import { node } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { isLiveAnimationActive, publishLiveAnimationSample } from './live-animation-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let root: Root, editor: Editor | undefined, errors: unknown[][], appCommits = 0

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} disconnect() {} },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 1 })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: () => {} })
  Object.defineProperty(window.HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return set.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  document.body.innerHTML = ''
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

test('120 live playback samples leave the root App and its Layers/Canvas subtree untouched', async () => {
  appCommits = 0
  await act(async () => {
    root.render(<Profiler id="app" onRender={() => { appCommits++ }}><App /></Profiler>)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes('继续编辑'))!
  await act(async () => {
    resume.click()
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  const current = editor
  expect(current).toBeDefined()
  const base = current!.state.doc
  const rect = node('rectangle', 20, 30, 100, 80)
  rect.name = 'Playback Layer'
  const animatedDoc = {
    ...base,
    nodes: { ...base.nodes, [rect.id]: rect },
    pages: base.pages.map((page, index) => index === 0 ? { ...page, children: [...page.children, rect.id] } : page),
  }
  const clip = createClip(animatedDoc, animatedDoc.pages[0].id, [rect.id])
  const clipId = clip.id
  await act(async () => {
    expect(current!.load({ ...animatedDoc, animations: [clip] })).toBe(true)
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  expect(current!.state.doc.animations?.[0]?.id).toBe(clipId)
  const baseline = appCommits
  await act(async () => {
    for (let frame = 0; frame < 120; frame++) {
      publishLiveAnimationSample(current!, { clipId, timeMs: frame * 16.666 })
    }
  })
  expect(isLiveAnimationActive(current!)).toBe(true)
  expect(appCommits).toBe(baseline)
  await act(async () => { publishLiveAnimationSample(current!, null) })
  expect(isLiveAnimationActive(current!)).toBe(false)
  expect(appCommits).toBe(baseline)
})
