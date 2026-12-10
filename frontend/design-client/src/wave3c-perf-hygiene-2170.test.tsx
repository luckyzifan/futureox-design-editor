import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { blank } from './model'
import { Editor } from './engine'
import { computeSuffixRequired } from './kernel/gpu/renderer'
import type { GpuNode, GpuScene } from './kernel/gpu/types'
import { sameLocalPeers, useLocalWindows } from './LocalWindows'
import { figStrokeCap } from './import-fig'
import * as exportMetadata from './export-metadata'
import { ExportPanel } from './ExportPanel'

function makeGpuNode(id: string, children: string[] = [], overrides: Partial<GpuNode> = {}): GpuNode {
  return {
    id,
    kind: 'frame',
    rect: { x: 0, y: 0, w: 100, h: 100 },
    matrix: [1, 0, 0, 1, 0, 0],
    opacity: 1,
    blend: 'normal',
    clip: false,
    mask: false,
    passthrough: false,
    effects: [],
    fills: [],
    strokes: [],
    children,
    ...overrides,
  } as unknown as GpuNode
}

describe('issue #2170: computeSuffixRequired O(depth) parent map exactness', () => {
  it('resolves multi-level ancestor chains identically and rejects following siblings or ancestor effects', () => {
    const leafA = makeGpuNode('leaf-a', [], { rect: { x: 0, y: 0, w: 30, h: 30 } })
    const leafB = makeGpuNode('leaf-b', [], { rect: { x: 200, y: 200, w: 30, h: 30 } })
    const scope = makeGpuNode('scope', ['leaf-a', 'leaf-b'])
    const mid = makeGpuNode('mid', ['scope'])
    const rootNode = makeGpuNode('root', ['mid'])
    const scene = {
      roots: ['root'],
      nodes: { root: rootNode, mid, scope, 'leaf-a': leafA, 'leaf-b': leafB },
      interactionWindow: { x: 0, y: 0, w: 40, h: 40 },
    } as unknown as GpuScene

    const first = computeSuffixRequired(scene, scope, scope.children, 0)
    const second = computeSuffixRequired(scene, scope, scope.children, 0)
    expect(Array.from(first!)).toEqual([1, 0])
    expect(Array.from(second!)).toEqual([1, 0])

    // Adding a following sibling after `scope` must reject suffix culling.
    const trailing = makeGpuNode('trailing')
    const midWithSibling = makeGpuNode('mid', ['scope', 'trailing'])
    const blockedScene = {
      ...scene,
      nodes: { ...scene.nodes, mid: midWithSibling, trailing },
    } as unknown as GpuScene
    expect(computeSuffixRequired(blockedScene, scope, scope.children, 0)).toBeUndefined()

    // Adding a visible effect on an ancestor must reject suffix culling.
    const midWithEffect = makeGpuNode('mid', ['scope'], {
      effects: [{ kind: 'blur', visible: true, radius: 8 } as any],
    })
    const effectScene = {
      ...scene,
      nodes: { ...scene.nodes, mid: midWithEffect },
    } as unknown as GpuScene
    expect(computeSuffixRequired(effectScene, scope, scope.children, 0)).toBeUndefined()
  })
})

describe('issue #2170: LocalWindows idle polling re-render hygiene', () => {
  let dom: JSDOM
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
    vi.stubGlobal('window', dom.window)
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
    vi.stubGlobal('Element', dom.window.Element)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mount = dom.window.document.getElementById('root') as HTMLDivElement
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sameLocalPeers compares deep peer values and avoids re-rendering on identical idle polls', async () => {
    expect(sameLocalPeers([], [])).toBe(true)
    const p1 = { id: 'w1', name: 'Win 1', documentId: 'd1', pageId: 'p1', view: [0, 0, 1] as [number, number, number], cursor: [10, 20] as [number, number], selection: ['n1'] }
    expect(sameLocalPeers([p1], [{ ...p1, view: [0, 0, 1], cursor: [10, 20], selection: ['n1'] }])).toBe(true)
    expect(sameLocalPeers([p1], [{ ...p1, cursor: [11, 20] }])).toBe(false)

    let pollCount = 0
    let peerList: any[] = []
    const observe = vi.fn(async () => {
      pollCount += 1
      return { status: 'ok' as const, viewHash: 'h1', peers: peerList.map(p => ({ ...p })) }
    })
    Object.defineProperty(dom.window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, live: { observe } },
    })

    const editor = new Editor(blank('Idle Test'))
    const session = { refreshLocalHead: vi.fn(async () => false) } as any
    let renders = 0
    function Harness() {
      renders += 1
      const live = useLocalWindows(editor, session, true)
      return <div data-count={live.peers.length} />
    }

    await act(async () => root.render(<Harness />))
    await act(async () => { await Promise.resolve() })
    const baselineRenders = renders

    // Advance across 3 idle polls with identical empty `[]` peers -> ZERO extra renders!
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(pollCount).toBeGreaterThanOrEqual(3)
    expect(renders).toBe(baselineRenders)

    // When a real peer joins, exactly one re-render occurs.
    peerList = [p1]
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500) })
    expect(renders).toBe(baselineRenders + 1)
    expect(mount.querySelector('[data-count]')?.getAttribute('data-count')).toBe('1')
  })
})

describe('issue #2170: ExportPanel fail-closed vectorIssues & extended fig strokeCap mapping', () => {
  let dom: JSDOM
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
    vi.stubGlobal('window', dom.window)
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
    vi.stubGlobal('Node', dom.window.Node)
    vi.stubGlobal('Element', dom.window.Element)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mount = dom.window.document.getElementById('root') as HTMLDivElement
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('disables pdf-vector and surfaces explicit alert when pdfVectorIssues throws', async () => {
    vi.spyOn(exportMetadata, 'pdfVectorIssues').mockImplementation(() => {
      throw new Error('corrupt-path-bounds')
    })
    const editor = new Editor(blank('Export Fail Closed'))
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))

    const vectorOpt = mount.querySelector<HTMLOptionElement>('option[value="pdf-vector"]')!
    expect(vectorOpt.disabled).toBe(true)
    const alert = mount.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('corrupt-path-bounds')
  })

  it('maps extended Figma arrow/marker strokeCaps without butt fallback warnings', () => {
    const warnings = new Set<string>()
    expect(figStrokeCap('LINE_ARROW', warnings)).toEqual({ cap: 'butt', endMarker: 'arrow' })
    expect(figStrokeCap('TRIANGLE_ARROW', warnings)).toEqual({ cap: 'butt', endMarker: 'triangle' })
    expect(figStrokeCap('TRIANGLE_OPEN', warnings)).toEqual({ cap: 'butt', endMarker: 'triangle' })
    expect(figStrokeCap('REVERSED_TRIANGLE', warnings)).toEqual({ cap: 'butt', endMarker: 'triangle' })
    expect(figStrokeCap('DIAMOND_OPEN', warnings)).toEqual({ cap: 'butt', endMarker: 'diamond' })
    expect(figStrokeCap('CIRCLE_OPEN', warnings)).toEqual({ cap: 'butt', endMarker: 'circle' })
    expect(figStrokeCap('SQUARE_FILLED', warnings)).toEqual({ cap: 'butt', endMarker: 'square' })
    expect(figStrokeCap('BAR', warnings)).toEqual({ cap: 'butt', endMarker: 'bar' })
    expect(warnings.size).toBe(0)

    expect(figStrokeCap('WASHI_TAPE_1', warnings)).toEqual({ cap: 'butt' })
    expect(warnings.size).toBe(1)
  })
})
