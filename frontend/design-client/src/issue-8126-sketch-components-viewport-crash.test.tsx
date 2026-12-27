// @vitest-environment jsdom
// Regression for #8126: switching to Sketch Components View hides
// .canvas-workspace with display:none, which triggers ResizeObserver(0x0).
// Canvas must preserve its last positive viewport size, ProgressiveSurface must
// guard hidden/paused/0x0 viewports before calling canvasLodScale, and returning
// to Canvas must restore exact rendering without triggering root ErrorBoundary.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { ErrorBoundary } from './ErrorBoundary'
import { interfacePreference } from './interface-preference'
import { canvasLodScale } from './kernel/canvas-raster-plan'
import { budgetTileLimit, displayTileBudget } from './kernel/tile-cache'
import type { SurfaceProps } from './kernel/Surface'
import { blank, node } from './model'
import { shortcutPreference } from './shortcut-preference'
import { installTestGlobals } from './test-dom'

const captured = vi.hoisted(() => ({
  surfaceProps: [] as SurfaceProps[],
  resizeCallbacks: [] as ResizeObserverCallback[],
  observedTargets: [] as Element[],
}))

vi.mock('./kernel/client', async original => {
  const mod = await original<typeof import('./kernel/client')>()
  return {
    ...mod,
    renderExecutionPolicy: {
      ...mod.renderExecutionPolicy,
      desktopDisplay: true,
      desktopFullMath: true,
      cpuOnly: false,
      hdrCompositing: false,
    },
  }
})

vi.mock('./kernel/Surface', () => ({
  KernelSurface(props: SurfaceProps) {
    captured.surfaceProps.push(props)
    // Exercise the exact budget + LOD calculation path from ProgressiveSurface render.
    const budget = displayTileBudget(props.width, props.height, 2, false)
    const maxTiles = budgetTileLimit(budget, false)
    const lodScale = props.paused || !(props.width > 0 && props.height > 0)
      ? props.view.zoom * 2
      : canvasLodScale(props.view.zoom, 2, props.width, props.height, maxTiles)
    return (
      <div
        className="kernel-presentation"
        data-testid="surface-8126"
        data-width={String(props.width)}
        data-height={String(props.height)}
        data-paused={String(Boolean(props.paused))}
        data-lod-scale={String(lodScale)}
      />
    )
  },
}))

let root: Root
let mount: HTMLDivElement
let editor: Editor

class ControlledResizeObserver {
  private readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    captured.resizeCallbacks.push(callback)
  }
  observe(target: Element) {
    captured.observedTargets.push(target)
  }
  unobserve() {}
  disconnect() {}
}

function emitResize(width: number, height: number) {
  const target = captured.observedTargets.at(-1) ?? document.body
  const entry = {
    target,
    contentRect: {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      width,
      height,
      right: width,
      bottom: height,
      toJSON() {},
    },
  } as unknown as ResizeObserverEntry
  for (const callback of captured.resizeCallbacks) {
    callback([entry], {} as ResizeObserver)
  }
}

beforeEach(() => {
  captured.surfaceProps.length = 0
  captured.resizeCallbacks.length = 0
  captured.observedTargets.length = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: ControlledResizeObserver,
  })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  window.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch', sketchCanvas: 'light' })
  shortcutPreference.reset()

  const doc = blank('Issue 8126 Sketch Components')
  const rect = node('rectangle', 40, 40, 200, 120)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)

  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  mount.remove()
  interfacePreference.reset()
  shortcutPreference.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#8126 Sketch Components display:none 0x0 ResizeObserver does not crash Canvas into ErrorBoundary and recovers cleanly on return', async () => {
  const renderCanvas = (renderPaused: boolean) =>
    act(async () => {
      root.render(
        <ErrorBoundary variant="root">
          <div className="editor-shell" data-ui-mode="sketch" data-sketch-assets={renderPaused ? '' : undefined}>
            <div className="canvas-workspace">
              <Canvas editor={editor} renderPaused={renderPaused} />
            </div>
          </div>
        </ErrorBoundary>,
      )
    })

  // 1. Mount Canvas in Sketch mode and establish real desktop viewport dimensions.
  await renderCanvas(false)
  await act(async () => emitResize(1440, 900))
  expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  let surface = mount.querySelector<HTMLElement>('[data-testid="surface-8126"]')
  expect(surface).not.toBeNull()
  expect(surface?.dataset.width).toBe('1440')
  expect(surface?.dataset.height).toBe('900')
  expect(surface?.dataset.paused).toBe('false')
  expect(editor.viewportSize()).toEqual({ width: 1440, height: 900 })

  // 2. Enter Sketch Components View: renderPaused becomes true and styles.css hides
  // .canvas-workspace via display:none, triggering 0x0 (and degenerate) ResizeObserver events.
  await renderCanvas(true)
  await act(async () => emitResize(0, 0))
  await act(async () => emitResize(0, 900))
  await act(async () => emitResize(1440, 0))
  await act(async () => emitResize(-10, 900))
  await act(async () => emitResize(Number.NaN, 900))

  expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  surface = mount.querySelector<HTMLElement>('[data-testid="surface-8126"]')
  expect(surface).not.toBeNull()
  expect(surface?.dataset.width).toBe('1440')
  expect(surface?.dataset.height).toBe('900')
  expect(surface?.dataset.paused).toBe('true')
  expect(editor.viewportSize()).toEqual({ width: 1440, height: 900 })
  // Never passed a non-positive viewport to KernelSurface.
  expect(captured.surfaceProps.every(p => p.width > 0 && p.height > 0)).toBe(true)

  // 3. Return to Canvas without window resize: resumes paused=false smoothly at 1440x900.
  await renderCanvas(false)
  await act(async () => emitResize(1440, 900))
  expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  surface = mount.querySelector<HTMLElement>('[data-testid="surface-8126"]')
  expect(surface?.dataset.width).toBe('1440')
  expect(surface?.dataset.height).toBe('900')
  expect(surface?.dataset.paused).toBe('false')

  // 4. Unpaused narrow-window collapse (0x0 or empty ResizeObserver batch while renderPaused=false)
  // must also keep the last positive viewport without throwing into ErrorBoundary.
  await act(async () => {
    emitResize(0, 0)
    for (const callback of captured.resizeCallbacks) callback([], {} as ResizeObserver)
  })
  expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  surface = mount.querySelector<HTMLElement>('[data-testid="surface-8126"]')
  expect(surface?.dataset.width).toBe('1440')
  expect(surface?.dataset.height).toBe('900')

  // 5. Enter Sketch Components View again, resize window while hidden, and return to Canvas:
  // updates cleanly to the new positive viewport dimensions.
  await renderCanvas(true)
  await act(async () => emitResize(0, 0))
  await renderCanvas(false)
  await act(async () => emitResize(1280, 760))
  expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  surface = mount.querySelector<HTMLElement>('[data-testid="surface-8126"]')
  expect(surface?.dataset.width).toBe('1280')
  expect(surface?.dataset.height).toBe('760')
  expect(surface?.dataset.paused).toBe('false')
  expect(editor.viewportSize()).toEqual({ width: 1280, height: 760 })
})

test('#8126 styles.css keeps .canvas-workspace hidden under [data-sketch-assets] without leaking over Sketch Components View', () => {
  const stylesCss = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
  expect(stylesCss).toMatch(
    /\.editor-shell\[data-sketch-assets\]\s+:is\(\.adaptive-layers-shell,\s*\.workspace-rail,\s*\.canvas-workspace,\s*\.properties-workspace\)\s*\{\s*display:\s*none;\s*\}/,
  )
})
