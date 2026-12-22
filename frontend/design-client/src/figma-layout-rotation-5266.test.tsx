// @vitest-environment jsdom
// Mounted regression suite for #5266: on Linux CPU Electron in Figma layout, a
// committed inspector rotation of a nested or large top-level page frame must
// paint its paper-projected canvas preview and selection chrome immediately,
// then settle to the exact authored frame and preserve undo.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { selectionChromeLocalBounds } from './canvas-view'
import { apply, boxPoints, worldMatrix } from './geometry'
import { authoredPageDocument, paperDocument } from './sketch-appearance'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  presentedInitial: false,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        if (surface.presentedInitial) return
        surface.presentedInitial = true
        // A real CPU reference surface publishes the paper-projected document it
        // actually rendered; Canvas maps it back to the authored revision.
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary" />
    },
  }
})

let root: Root
let mount: HTMLDivElement
let editor: Editor
let restoreRaf: (() => void) | undefined
let observed: Array<{ document: object; pageId: string; epoch: number; preview?: boolean } | null>

beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  const animationFrame = globalThis.requestAnimationFrame
  const cancelFrame = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = (() => 1) as typeof globalThis.requestAnimationFrame
  globalThis.cancelAnimationFrame = (() => {}) as typeof globalThis.cancelAnimationFrame
  restoreRaf = () => {
    globalThis.requestAnimationFrame = animationFrame
    globalThis.cancelAnimationFrame = cancelFrame
  }
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  surface.props = null
  surface.presentedInitial = false
  interfacePreference.reset()
  // Linux resolves to dark appearance in the reported session; Figma dark
  // projects standard page backgrounds through the paper display document.
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'dark', sketchCanvas: 'light' })
  shortcutPreference.reset()
  editor = new Editor(blank())
  observed = []
  const observe = editor.observeCanvasPresentation.bind(editor)
  vi.spyOn(editor, 'observeCanvasPresentation').mockImplementation(frame => {
    observed.push(frame)
    observe(frame)
  })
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
  restoreRaf?.()
  vi.restoreAllMocks()
})

function fixture(mode: 'nested' | 'top-level') {
  const doc = blank('Figma inspector rotation 5266')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.pages[0].background = '#ffffff'
  const docs = node('frame', -1881, -2550, 1280, 9888.7)
  docs.name = 'Docs'
  docs.clip = true
  docs.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
  const holder = node('frame', 0, 0, 800, 600)
  holder.name = 'Holder'
  const frame = node('frame', 194, 0, 364, 112)
  frame.name = 'Frame 224'
  frame.layout = { ...defaultLayout(), mode: 'vertical', padding: [8, 8, 8, 8], gap: 8 }
  const label = node('text', 16, 16, 320, 32)
  label.name = 'Typography'
  label.text = 'Typography'
  label.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  frame.children = [label.id]
  if (mode === 'nested') {
    holder.children = [frame.id]
    docs.children = [holder.id]
    doc.nodes = { [docs.id]: docs, [holder.id]: holder, [frame.id]: frame, [label.id]: label }
  } else {
    docs.children = [frame.id]
    doc.nodes = { [docs.id]: docs, [frame.id]: frame, [label.id]: label }
  }
  doc.pages[0].children = [docs.id]
  const target = mode === 'nested' ? frame : docs
  return { doc, docs, frame, target }
}

const paperColor = '#1e1e1e'
const projected = (doc: DesignDocument) => paperDocument(doc, doc.pages[0].id, paperColor)
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
const previewHost = () => mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
const rotationInput = () => mount.querySelector<HTMLInputElement>('aside.inspector input[aria-label*="°"]')!

async function presentExact(document: object) {
  const props = surface.props
  if (!props) throw new Error('surface not mounted')
  await act(async () => {
    props.onPresentation?.({
      ...props,
      document: document as DesignDocument,
      epoch: props.presentationEpoch ?? 0,
      pixelRatio: 1,
      managed: false,
      preview: false,
    })
  })
}

async function waitForRefine() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
}

function outlineCorners(): [number, number][] {
  return outline().getAttribute('points')!.trim().split(/\s+/).map(pair => pair.split(',').map(Number) as [number, number])
}

async function expectRotatedCorners(targetId: string) {
  const corners = outlineCorners()
  const matrix = worldMatrix(editor.state.doc, targetId)
  const expected = boxPoints(selectionChromeLocalBounds(editor.state.doc, targetId))
    .map(point => apply(matrix, point))
  expect(corners).toHaveLength(4)
  for (let index = 0; index < 4; index++) {
    expect(corners[index][0]).toBeCloseTo(expected[index].x, 4)
    expect(corners[index][1]).toBeCloseTo(expected[index].y, 4)
  }
}

test.each([
  ['nested Frame 224', 'nested'] as const,
  ['large top-level Docs frame', 'top-level'] as const,
])('#5266 Figma inspector rotation of %s previews immediately and settles exact', async (_name, mode) => {
  const { doc, target } = fixture(mode)
  editor.load(doc)
  // 50% zoom centered on the Typography page frames.
  editor.set({ view: { x: 1000, y: 1400, zoom: 0.5 }, pixelGrid: false, snap: false, snapPixels: false })
  editor.select([target.id])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let index = 0; index < 8; index++) await Promise.resolve()
  })
  const initialProjected = projected(editor.state.doc)
  expect(surface.props?.document).toBe(initialProjected)
  expect(authoredPageDocument(initialProjected)).toBe(editor.state.doc)
  expect(observed.at(-1)?.document).toBe(editor.state.doc)
  const beforePoints = outline().getAttribute('points')
  expect(beforePoints).toBeTruthy()
  const input = rotationInput()
  expect(input.getAttribute('aria-valuenow')).toBe('0')

  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '30')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

  const committedVersion = editor.state.version
  const committed = editor.state.doc.nodes[target.id]
  expect(committed.transform[0]).toBeCloseTo(Math.cos(Math.PI / 6), 6)
  expect(committed.transform[1]).toBeCloseTo(-0.5, 6)
  expect(committed.transform[2]).toBeCloseTo(0.5, 6)
  expect(committed.transform[3]).toBeCloseTo(Math.cos(Math.PI / 6), 6)
  expect(rotationInput().getAttribute('aria-valuenow')).toBe('30')
  // The exact CPU frame has not presented this committed revision yet: the
  // paper-projected DOM preview must own both pixels and selection chrome now.
  const preview = previewHost()
  expect(preview.dataset.active).toBe('true')
  expect(preview.style.visibility).toBe('visible')
  expect(preview.style.background).toBe('rgb(30, 30, 30)')
  const afterPoints = outline().getAttribute('points')
  expect(afterPoints).not.toBe(beforePoints)
  await expectRotatedCorners(target.id)
  const previewNode = preview.querySelector<SVGGElement>(`[data-edit-node="${target.id}"]`)
  expect(previewNode).not.toBeNull()
  expect(previewNode!.getAttribute('transform')).toBe(`matrix(${committed.transform.join(' ')})`)

  // A stale exact frame for the previous revision cannot hide the preview or
  // roll selection chrome back while the current revision is still in flight.
  await presentExact(initialProjected)
  expect(previewHost().dataset.active).toBe('true')
  expect(outline().getAttribute('points')).toBe(afterPoints)

  // After the paint window the surface requests the current paper-projected
  // revision; its exact frame maps back to the authored document identity.
  await waitForRefine()
  expect(surface.props?.document).toBe(projected(editor.state.doc))
  expect(authoredPageDocument(surface.props!.document)).toBe(editor.state.doc)
  await presentExact(surface.props!.document)
  expect(previewHost().dataset.active).toBe('false')
  expect(previewHost().style.visibility).toBe('hidden')
  expect(outline().getAttribute('points')).toBe(afterPoints)
  const settled = observed.at(-1)
  expect(settled).toMatchObject({ pageId: editor.state.page, epoch: editor.sessionGeneration, preview: false })
  expect(settled?.document).toBe(editor.state.doc)
  expect(editor.state.version).toBe(committedVersion)

  const initialTransform = doc.nodes[target.id].transform
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[target.id].transform).toEqual(initialTransform)
  expect(outline().getAttribute('points')).toBe(beforePoints)
  expect(previewHost().dataset.active).toBe('true')
  expect(previewHost().style.background).toBe('rgb(30, 30, 30)')
  await waitForRefine()
  expect(surface.props?.document).toBe(projected(editor.state.doc))
  await presentExact(surface.props!.document)
  expect(previewHost().dataset.active).toBe('false')
  expect(outline().getAttribute('points')).toBe(beforePoints)
  expect(observed.at(-1)?.document).toBe(editor.state.doc)
  expect(editor.canUndo).toBe(false)
})
