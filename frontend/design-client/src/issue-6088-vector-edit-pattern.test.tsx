// Focused regression checks for #6088 through real Editor/WASM and mounted controls.
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, defaultPatternTile, node, paint, stroke, validateDocument, type Paint } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { AlignmentControls } from './AlignmentControls'
import { alignmentAvailability, alignSelection } from './alignment-availability'
import { FigmaVectorOperationToolbar } from './FigmaVectorOperationToolbar'
import { PaintEditor } from './PaintEditor'
import {
  applyFigmaVectorOperation,
  figmaVectorOperationTarget,
  previewFigmaVectorOperation,
  requestFigmaVectorOperation,
} from './figma-vector-menu'
import { kernelPrepareVectorOffset } from './kernel/picking'
import {
  completePatternSourcePick,
  patternSourceCandidates,
  requestPatternSourcePick,
} from './pattern-source-picker'
import { VectorEngine } from './generated/design-kernel/design_kernel'

let dom: any, root: Root | undefined
const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6088')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'localStorage', 'SVGElement',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 }, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(async () => {
  for (const mountedRoot of roots.splice(0)) await act(async () => mountedRoot.unmount())
  root = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom?.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  roots.push(root)
  return { host, render: (next: React.ReactNode = element) => act(async () => { root!.render(next) }) }
}
function click(element: Element) {
  element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
}

test('vector start/end caps edit the visible non-first stroke independently and restore canvas focus', async () => {
  const shape = node('vector', 0, 0, 100, 20)
  shape.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 10 }, { id: 'b', x: 100, y: 10 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  const hidden = { ...stroke('#ff0000', 4), id: 'hidden', visible: false, cap: 'butt' as const }
  const visible = { ...stroke('#111111', 4), id: 'visible', visible: true, cap: 'butt' as const }
  shape.strokes = [hidden, visible]
  const doc = blank('Vector caps')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b'] })
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = -1
  document.body.append(canvas)
  function LiveVector() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <PendingEditContext.Provider value={editor}><FigmaVectorPointControls editor={editor}
      node={state.doc.nodes[shape.id]} styleScale={1} /></PendingEditContext.Provider>
  }
  const { host, render } = mount(<LiveVector />)
  await render()
  const cap = (role: 'start' | 'end', value: string) =>
    host.querySelector<HTMLButtonElement>(`[data-testid="vector-point-cap-${role}-${value}"]`)!
  await act(async () => click(cap('start', 'round')))
  let strokes = editor.state.doc.nodes[shape.id].strokes
  expect(strokes[0]).toMatchObject({ cap: 'butt' })
  expect(strokes[0].startCap).toBeUndefined()
  expect(strokes[0].endCap).toBeUndefined()
  expect(strokes[1]).toMatchObject({ cap: 'butt', startCap: 'round' })
  expect(strokes[1].endCap).toBeUndefined()
  expect(document.activeElement).toBe(canvas)
  await render()
  expect(cap('start', 'round').getAttribute('aria-pressed')).toBe('true')
  expect(cap('end', 'round').getAttribute('aria-pressed')).toBe('false')

  await act(async () => click(cap('end', 'square')))
  strokes = editor.state.doc.nodes[shape.id].strokes
  expect(strokes[0].startCap).toBeUndefined()
  expect(strokes[0].endCap).toBeUndefined()
  expect(strokes[1]).toMatchObject({ startCap: 'round', endCap: 'square' })
  expect(document.activeElement).toBe(canvas)
  await render()
  expect(cap('end', 'square').getAttribute('aria-pressed')).toBe('true')
  expect(cap('start', 'round').getAttribute('aria-pressed')).toBe('true')

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="vector-point-marker-start"]')!.click()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="arrow"]')!.click()
  })
  strokes = editor.state.doc.nodes[shape.id].strokes
  expect(strokes[0].startMarker).toBeUndefined()
  expect(strokes[1].startMarker).toBe('arrow')
  expect(document.activeElement).toBe(canvas)
  validateDocument(structuredClone(editor.state.doc))
})

function renderCaps(startCap: 'butt' | 'round' | 'square', endCap: 'butt' | 'round' | 'square', baseCap: 'butt' | 'round' | 'square' = 'butt') {
  const doc = blank('Cap rendering')
  const shape = node('vector', 20, 20, 60, 10)
  shape.fills = []
  shape.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 5 }, { id: 'b', x: 60, y: 5 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  shape.strokes = [{ ...stroke('#000000', 12), cap: baseCap, startCap, endCap, align: 'center' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width: 100, height: 50, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'analytic',
    }))
  } finally { engine.free() }
}
const alphaAt = (pixels: Uint8Array, x: number, y: number) => pixels[(y * 100 + x) * 4 + 3]

test('WASM rendering applies startCap and endCap independently on open vectors', () => {
  const roundStart = renderCaps('round', 'butt')
  expect(alphaAt(roundStart, 16, 25)).toBeGreaterThan(0)
  expect(alphaAt(roundStart, 84, 25)).toBe(0)
  const roundEnd = renderCaps('butt', 'round')
  expect(alphaAt(roundEnd, 16, 25)).toBe(0)
  expect(alphaAt(roundEnd, 84, 25)).toBeGreaterThan(0)
  const squareStart = renderCaps('square', 'butt')
  expect(alphaAt(squareStart, 16, 25)).toBeGreaterThan(0)
  expect(alphaAt(squareStart, 15, 20)).toBeGreaterThan(0)
  expect(alphaAt(squareStart, 84, 25)).toBe(0)
  const squareEnd = renderCaps('butt', 'square')
  expect(alphaAt(squareEnd, 16, 25)).toBe(0)
  expect(alphaAt(squareEnd, 84, 25)).toBeGreaterThan(0)
  expect(alphaAt(squareEnd, 84, 20)).toBeGreaterThan(0)
  expect(Array.from(roundStart)).not.toEqual(Array.from(squareStart))
  expect(Array.from(roundEnd)).not.toEqual(Array.from(squareEnd))
})

test('mounted vector alignment controls enable and execute anchor align/distribute with handle offsets', async () => {
  const shape = node('vector', 0, 0, 100, 40)
  shape.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 10, y: 0 }, { id: 'b', x: 50, y: 30 }, { id: 'c', x: 100, y: 10 }],
    edges: [
      { id: 'ab', from: 'a', to: 'b', c1: { x: 20, y: 10 }, c2: { x: 35, y: 20 } },
      { id: 'bc', from: 'b', to: 'c', c1: { x: 65, y: 20 }, c2: { x: 85, y: 15 } },
    ],
  }
  const doc = blank('Anchor align')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b'] })
  expect(alignmentAvailability(editor)).toEqual({ align: true, distribute: false })
  editor.set({ editingVertices: ['a', 'b', 'c'] })
  expect(alignmentAvailability(editor)).toEqual({ align: true, distribute: true })
  const controls = () => <PendingEditContext.Provider value={editor}><AlignmentControls editor={editor} /></PendingEditContext.Provider>
  const { host, render } = mount(controls())
  await render()
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  for (const label of ['左对齐', '水平居中', '右对齐', '顶对齐', '垂直居中', '底对齐', '水平等距分布', '垂直等距分布'])
    expect(button(label).disabled, label).toBe(false)
  await act(async () => click(button('左对齐')))
  let network = editor.state.doc.nodes[shape.id].network!
  const points = Object.fromEntries(network.vertices.map(vertex => [vertex.id, vertex]))
  expect([points.a.x, points.b.x, points.c.x]).toEqual([10, 10, 10])
  expect([points.a.y, points.b.y, points.c.y]).toEqual([0, 30, 10])
  expect(network.edges[0].c1).toMatchObject({ x: 20, y: 10 })
  expect(network.edges[0].c2).toMatchObject({ x: -5, y: 20 })
  expect(network.edges[1].c1).toMatchObject({ x: 25, y: 20 })
  expect(network.edges[1].c2).toMatchObject({ x: -5, y: 15 })
  editor.undo()

  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b', 'c'] })
  await act(async () => alignSelection(editor, 'x', 'distribute'))
  network = editor.state.doc.nodes[shape.id].network!
  expect(network.vertices.find(vertex => vertex.id === 'b')?.x).toBe(55)
  expect(network.edges[0].c2).toMatchObject({ x: 40 })
  expect(network.edges[1].c1).toMatchObject({ x: 70 })
  editor.undo()

  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b'] })
  await render(controls())
  expect(button('左对齐').disabled).toBe(false)
  expect(button('水平等距分布').disabled).toBe(true)
})

test('Offset vector uses AppSelect with miter/bevel joins and WASM produces distinct joins', async () => {
  const shape = node('rectangle', 20, 20, 100, 80)
  shape.fills = [paint('#d9d9d9')]
  const doc = blank('Offset joins')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  const target = figmaVectorOperationTarget(editor, 'offset')!
  const round = kernelPrepareVectorOffset(shape, 12, 'round')
  const miter = kernelPrepareVectorOffset(shape, 12, 'miter')
  const bevel = kernelPrepareVectorOffset(shape, 12, 'bevel')
  expect(miter.geometry.fill.length).toBeGreaterThan(0)
  expect(miter.geometry.fill).not.toEqual(bevel.geometry.fill)
  expect(miter.geometry.fill).not.toEqual(round.geometry.fill)
  expect(previewFigmaVectorOperation(target, 12, 'bevel')!.vectorGeometry).toEqual(bevel.geometry)
  expect(applyFigmaVectorOperation(editor, target, 12, 'bevel')?.status).toBe('committed')
  expect(editor.state.doc.nodes[shape.id].vectorGeometry).toEqual(bevel.geometry)
  editor.undo()

  editor.select([shape.id])
  const { host, render } = mount(<FigmaVectorOperationToolbar editor={editor} view={{ x: 0, y: 0, zoom: 1 } as never}
    locale="zh-CN" focusCanvas={() => {}} />)
  await render()
  await act(async () => { requestFigmaVectorOperation(editor, 'offset') })
  await render(<FigmaVectorOperationToolbar editor={editor} view={{ x: 0, y: 0, zoom: 1 } as never}
    locale="zh-CN" focusCanvas={() => {}} />)
  expect(host.querySelector('select')).toBeNull()
  expect(host.querySelector('input[type=number],input[type=range]')).toBeNull()
  const slider = host.querySelector<HTMLElement>('[role=slider]')!
  const amount = host.querySelector<HTMLInputElement>('[role=spinbutton]')!
  const old = Number(amount.value)
  await act(async () => {
    slider.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))
    amount.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true}))
  })
  expect(amount.isConnected).toBe(true)
  expect(Number(amount.value)).toBe(old + 0.5)
  for (const options of [{isComposing:true},{keyCode:229},{metaKey:true}]) {
    const submit = new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options})
    await act(async () => { amount.dispatchEvent(submit) })
    expect(submit.defaultPrevented).toBe(true)
  }
  await act(async () => { amount.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',shiftKey:true,bubbles:true})) })
  expect(amount.isConnected).toBe(true)
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="figma-vector-operation-join"]')!
  expect(trigger).toBeTruthy()
  await act(async () => click(trigger))
  const values = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(option => option.getAttribute('data-value'))
  expect(values).toEqual(['round', 'square', 'miter', 'bevel'])
  const bevelOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="bevel"]')!
  await act(async () => click(bevelOption))
  expect(host.querySelector<HTMLButtonElement>('[data-testid="figma-vector-operation-join"]')?.textContent).toContain('斜角')
  const active = () => host.querySelector('[data-testid="figma-vector-operation"]')
  expect(active()).toBeTruthy()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(active()).toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(active()).toBeNull()
  await act(async () => { requestFigmaVectorOperation(editor, 'offset') })
  expect(active()).toBeTruthy()
  await act(async () => editor.setMutationRestriction('Read only'))
  expect(active()).toBeNull()
  await act(async () => editor.setMutationRestriction())
  expect(active()).toBeNull()
})

test('pattern source candidates and mounted PaintEditor exclude descendants, cross-page layers and reference cycles', async () => {
  const doc = blank('Pattern sources')
  const secondPage = { id: 'page-2', name: 'Other', background: '#ffffff', children: [] as string[] }
  doc.pages.push(secondPage)
  const owner = node('frame', 0, 0, 120, 120)
  owner.name = 'Owner'
  const descendant = node('rectangle', 10, 10, 30, 30)
  descendant.name = 'Descendant'
  owner.children = [descendant.id]
  const visible = node('rectangle', 140, 0, 40, 40)
  visible.name = 'Visible sibling'
  const hidden = node('rectangle', 140, 60, 40, 40)
  hidden.name = 'Hidden sibling'
  hidden.visible = false
  const cycle = node('rectangle', 200, 0, 40, 40)
  cycle.name = 'Cycle source'
  cycle.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: owner.id }]
  const crossPage = node('rectangle', 0, 0, 40, 40)
  crossPage.name = 'Cross page'
  doc.nodes = { [owner.id]: owner, [descendant.id]: descendant, [visible.id]: visible,
    [hidden.id]: hidden, [cycle.id]: cycle, [crossPage.id]: crossPage }
  doc.pages[0].children = [owner.id, visible.id, hidden.id, cycle.id]
  secondPage.children = [crossPage.id]
  const editor = makeEditor(doc)
  const candidates = patternSourceCandidates(editor, owner.id)
  expect(candidates.map(candidate => candidate.node.id)).toEqual([visible.id, hidden.id])
  expect(candidates.map(candidate => candidate.visible)).toEqual([true, false])

  const picked: string[] = []
  requestPatternSourcePick({ editor, ownerNodeId: owner.id, paintId: 'p', onPick: id => picked.push(id) })
  expect(completePatternSourcePick(descendant.id)).toBe(false)
  expect(completePatternSourcePick(cycle.id)).toBe(false)
  expect(completePatternSourcePick(crossPage.id)).toBe(false)
  expect(completePatternSourcePick(owner.id)).toBe(false)
  expect(picked).toEqual([])
  expect(completePatternSourcePick(visible.id)).toBe(true)
  expect(picked).toEqual([visible.id])

  interfacePreference.set({ locale: 'en' })
  const patternPaint: Paint = { ...paint('#ffffff', 'pattern'), sourceNodeId: undefined, tile: defaultPatternTile() }
  const { host, render } = mount(<PendingEditContext.Provider value={editor}><PaintEditor editor={editor}
    nodeId={owner.id} value={patternPaint} maxImagePixels={1024 * 1024} onChange={() => {}} /></PendingEditContext.Provider>)
  await render()
  await act(async () => click(host.querySelector<HTMLButtonElement>('button[aria-label="Pattern source"]')!))
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(option => option.getAttribute('data-value'))
  expect(options).toEqual(['', visible.id, hidden.id])
  expect(options).not.toContain(descendant.id)
  expect(options).not.toContain(cycle.id)
  expect(options).not.toContain(crossPage.id)
})
