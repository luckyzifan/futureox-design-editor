// @vitest-environment jsdom
// Regression tests for Issue #7372:
// [Figma 自动布局] 无修饰键拖向相邻嵌套轨道时，主线改父层而原版在当前轨内重排
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { autoLayoutDropPreview } from './auto-layout-drop'
import { canvasDropFrame, insideParentFrame, retainedFigmaAutoLayoutTrack } from './canvas-drop'
import { ignoreAutoLayoutDragChord } from './figma-basic-ops'
import { allParents, apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { blank, defaultLayout, defaultSizing, node, paint, validateDocument, type DesignDocument, type DesignNode } from './model'
import { binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'cpu',
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return createElement('div', { 'data-testid': 'surface-boundary' })
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => {
  const el = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!el) throw new Error('canvas host missing')
  return el
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]
    frames.clear()
    for (const fn of batch) fn(performance.now())
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}

async function renderCanvas(doc: DesignDocument, select: string[] = []) {
  await act(async () => {
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false })
    if (select.length) editor.select(select)
    root.render(createElement(Canvas, { editor }))
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}

function centerOf(doc: DesignDocument, id: string) {
  const n = doc.nodes[id]
  return apply(worldMatrix(doc, id), { x: n.width / 2, y: n.height / 2 })
}

/** Build the exact QA Nested Visible synthetic fixture from Issue #7372:
 * Outer horizontal auto layout containing fixed-size vertical Left rail
 * (Teal, hidden Orange, Purple) and Right rail (Green, Blue), plus an external
 * Pink rectangle (100x42) either on the page or already placed in Left rail. */
function nestedRailsFixture(pinkInLeftRail = true) {
  const doc = blank('QA Nested Visible')
  doc.schemaVersion = 4
  const outer = node('frame', 20, 20, 420, 260)
  outer.name = 'Outer'
  outer.fills = [paint('#faf8ef')]
  outer.layout = { ...defaultLayout(), mode: 'horizontal', gap: 32, padding: [20, 20, 20, 20] }
  outer.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

  const leftRail = node('frame', 0, 0, 174, 220)
  leftRail.name = 'Left rail'
  leftRail.fills = [paint('#dbeafe')]
  leftRail.layout = { ...defaultLayout(), mode: 'vertical', gap: 15, padding: [14, 14, 14, 14] }
  leftRail.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

  const rightRail = node('frame', 0, 0, 174, 220)
  rightRail.name = 'Right rail'
  rightRail.fills = [paint('#e9d5ff')]
  rightRail.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [14, 14, 14, 14] }
  rightRail.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

  const teal = node('rectangle', 0, 0, 100, 42)
  teal.name = 'Teal'
  teal.fills = [paint('#2c6e73')]

  const orange = node('rectangle', 0, 0, 100, 42)
  orange.name = 'Orange'
  orange.fills = [paint('#f97316')]
  orange.visible = false

  const purple = node('rectangle', 0, 0, 100, 42)
  purple.name = 'Purple'
  purple.fills = [paint('#7c3aed')]

  const green = node('rectangle', 0, 0, 100, 42)
  green.name = 'Green'
  green.fills = [paint('#4d8b6b')]

  const blue = node('rectangle', 0, 0, 100, 42)
  blue.name = 'Blue'
  blue.fills = [paint('#3b5b8c')]

  const pink = node('rectangle', 520, 160, 100, 42)
  pink.name = 'Pink'
  pink.fills = [paint('#be4470')]

  leftRail.children = pinkInLeftRail ? [teal.id, orange.id, purple.id, pink.id] : [teal.id, orange.id, purple.id]
  rightRail.children = [green.id, blue.id]
  outer.children = [leftRail.id, rightRail.id]
  const all: DesignNode[] = [outer, leftRail, rightRail, teal, orange, purple, green, blue, pink]
  doc.nodes = Object.fromEntries(all.map(item => [item.id, item]))
  doc.pages[0].children = pinkInLeftRail ? [outer.id] : [outer.id, pink.id]
  return { doc, outer, leftRail, rightRail, teal, orange, purple, green, blue, pink }
}

function assertValid(doc: DesignDocument) {
  expect(() => validateDocument(doc)).not.toThrow()
}

test('#7372 pure drop contract: Figma retains current nested auto-layout track without modifier, honors force/escape/Sketch', () => {
  const { doc, outer, leftRail, rightRail, pink } = nestedRailsFixture(true)
  editor.load(doc)
  const laidOut = editor.state.doc
  const page = editor.state.page
  const parents = allParents(laidOut)

  // Left rail world box: x=[40, 214], y=[40, 260]; Right rail world box: x=[246, 420], y=[40, 260].
  // Point (345, 86) sits inside Right rail between Green and Blue, still inside Outer.
  const rightRailBetween = { x: 345, y: 86 }
  const outerGap = { x: 230, y: 120 }
  const outsideOuter = { x: 560, y: 86 }

  // Figma plain drag toward adjacent nested Right rail or Outer gap stays in Left rail.
  expect(retainedFigmaAutoLayoutTrack(laidOut, page, [pink.id], rightRailBetween, parents, { uiMode: 'figma' })).toBe(leftRail.id)
  expect(retainedFigmaAutoLayoutTrack(laidOut, page, [pink.id], outerGap, parents, { uiMode: 'figma' })).toBe(leftRail.id)
  expect(canvasDropFrame(laidOut, page, [pink.id], rightRailBetween, false, undefined, { allowOversize: true, retainMembership: true })).toBe(leftRail.id)
  expect(insideParentFrame(laidOut, [pink.id], rightRailBetween, parents, { page, uiMode: 'figma', event: { metaKey: false, ctrlKey: false } })).toBe(true)

  // Explicit deep-nest/reparent modifier (force=true: Cmd on macOS / Ctrl on Win/Linux) targets Right rail.
  expect(retainedFigmaAutoLayoutTrack(laidOut, page, [pink.id], rightRailBetween, parents, { force: true, uiMode: 'figma' })).toBeUndefined()
  expect(canvasDropFrame(laidOut, page, [pink.id], rightRailBetween, true, undefined, { allowOversize: true, retainMembership: true })).toBe(rightRail.id)
  expect(insideParentFrame(laidOut, [pink.id], rightRailBetween, parents, { page, uiMode: 'figma', event: { metaKey: true, ctrlKey: false } })).toBe(false)

  // Crossing completely outside enclosing Outer detaches to page root.
  expect(retainedFigmaAutoLayoutTrack(laidOut, page, [pink.id], outsideOuter, parents, { uiMode: 'figma' })).toBeUndefined()
  expect(canvasDropFrame(laidOut, page, [pink.id], outsideOuter, false, undefined, { allowOversize: true, retainMembership: true })).toBeUndefined()

  // Sketch mode permits plain cross-track drag into Right rail.
  interfacePreference.set({ uiMode: 'sketch' })
  expect(retainedFigmaAutoLayoutTrack(laidOut, page, [pink.id], rightRailBetween, parents, { uiMode: 'sketch' })).toBeUndefined()
  expect(canvasDropFrame(laidOut, page, [pink.id], rightRailBetween, false, undefined, { allowOversize: false, retainMembership: true })).toBe(rightRail.id)
  expect(insideParentFrame(laidOut, [pink.id], rightRailBetween, parents, { page, uiMode: 'sketch', event: { metaKey: false, ctrlKey: false } })).toBe(false)

  // Non-auto-layout intermediate frame stops contiguous enclosing auto-layout walk.
  interfacePreference.set({ uiMode: 'figma' })
  const plainWrapDoc = blank('Plain intermediate')
  const grandAL = node('frame', 0, 0, 600, 400)
  grandAL.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
  const plainMiddle = node('frame', 0, 0, 500, 360)
  const track = node('frame', 20, 20, 150, 200)
  track.layout = { ...defaultLayout(), mode: 'vertical', padding: [10, 10, 10, 10] }
  const item = node('rectangle', 0, 0, 80, 30)
  track.children = [item.id]
  plainMiddle.children = [track.id]
  grandAL.children = [plainMiddle.id]
  plainWrapDoc.nodes = Object.fromEntries([grandAL, plainMiddle, track, item].map(n => [n.id, n]))
  plainWrapDoc.pages[0].children = [grandAL.id]
  editor.load(plainWrapDoc)
  const plainParents = allParents(editor.state.doc)
  expect(retainedFigmaAutoLayoutTrack(editor.state.doc, editor.state.page, [item.id], { x: 350, y: 120 }, plainParents, { uiMode: 'figma' })).toBeUndefined()
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [item.id], { x: 350, y: 120 }, false, undefined, { allowOversize: true, retainMembership: true })).toBe(plainMiddle.id)

  // Clipped outer ancestor excluding pointer does not retain track.
  const clippedDoc = structuredClone(laidOut)
  clippedDoc.nodes[outer.id].clip = true
  const grandClip = node('frame', 0, 0, 230, 300)
  grandClip.clip = true
  grandClip.children = [outer.id]
  clippedDoc.nodes[grandClip.id] = grandClip
  clippedDoc.pages[0].children = [grandClip.id]
  expect(retainedFigmaAutoLayoutTrack(clippedDoc, clippedDoc.pages[0].id, [pink.id], rightRailBetween, allParents(clippedDoc), { uiMode: 'figma' })).toBeUndefined()

  // Absolute-positioned child is not held in track reorder mode.
  const absDoc = structuredClone(laidOut)
  absDoc.nodes[pink.id].sizing = { ...defaultSizing(), absolute: true }
  expect(retainedFigmaAutoLayoutTrack(absDoc, page, [pink.id], rightRailBetween, allParents(absDoc), { uiMode: 'figma' })).toBeUndefined()
  expect(canvasDropFrame(absDoc, page, [pink.id], rightRailBetween, false, undefined, { allowOversize: true, retainMembership: true })).toBe(rightRail.id)
})

test('#7372 mounted Figma Canvas: external drop enters Left rail, then plain drag toward Right rail reorders inside Left rail and persists across save/reopen', async () => {
  const { doc, leftRail, rightRail, teal, orange, purple, green, blue, pink } = nestedRailsFixture(false)
  await renderCanvas(doc, [pink.id])

  // Step 2: drag external Pink rectangle from page root into bottom of Left rail (no modifier).
  const pinkStart = centerOf(editor.state.doc, pink.id)
  await act(async () => pointer('pointerdown', pinkStart.x, pinkStart.y))
  await act(async () => { pointer('pointermove', 110, 220); await flushFrames() })
  await act(async () => { pointer('pointerup', 110, 220); await flushFrames() })

  const afterExternalDrop = editor.state.doc
  expect(allParents(afterExternalDrop).get(pink.id)).toBe(leftRail.id)
  expect(afterExternalDrop.nodes[leftRail.id].children).toEqual([teal.id, orange.id, purple.id, pink.id])
  expect(afterExternalDrop.nodes[orange.id].visible).toBe(false)
  expect(afterExternalDrop.nodes[pink.id].sizing?.absolute).not.toBe(true)
  expect(afterExternalDrop.nodes[pink.id].transform[4]).toBeCloseTo(14, 4)
  expect(afterExternalDrop.nodes[pink.id].transform[5]).toBeCloseTo(128, 4)

  // Step 3: click/drag Pink center without any modifier to (345, 70) inside Right rail (near top slot).
  const beforeCrossDrag = editor.state.doc
  const pinkInLeft = centerOf(beforeCrossDrag, pink.id)
  const targetInsideRightRail = { x: 345, y: 70 }
  await act(async () => pointer('pointerdown', pinkInLeft.x, pinkInLeft.y))
  await act(async () => { pointer('pointermove', targetInsideRightRail.x, targetInsideRightRail.y); await flushFrames() })

  // During drag preview: Pink stays in Left rail, reordered ahead of Teal, with blue line inside Left rail.
  expect(allParents(editor.state.doc).get(pink.id)).toBe(leftRail.id)
  expect(editor.state.doc.nodes[leftRail.id].children).toEqual([pink.id, teal.id, orange.id, purple.id])
  expect(editor.state.doc.nodes[rightRail.id].children).toEqual([green.id, blue.id])

  const line = mount.querySelector<SVGLineElement>('[data-testid*="insert"][data-testid*="drop"]')
  expect(line).not.toBeNull()
  expect(line?.getAttribute('data-flow-mode')).toBe('vertical')
  expect(line?.getAttribute('data-orientation')).toBe('horizontal')
  expect(Number(line?.getAttribute('x1'))).toBeGreaterThanOrEqual(40)
  expect(Number(line?.getAttribute('x2'))).toBeLessThanOrEqual(214)
  const stackIndicator = mount.querySelector('[data-testid="stack-insertion-indicator"]')
  if (stackIndicator) expect(stackIndicator.getAttribute('data-frame-id')).toBe(leftRail.id)

  // Release without modifiers: commits Pink in Left rail, Right rail remains untouched.
  await act(async () => { pointer('pointerup', targetInsideRightRail.x, targetInsideRightRail.y); await flushFrames() })
  const committed = editor.state.doc
  assertValid(committed)
  expect(allParents(committed).get(pink.id)).toBe(leftRail.id)
  expect(committed.nodes[leftRail.id].children).toEqual([pink.id, teal.id, orange.id, purple.id])
  expect(committed.nodes[rightRail.id].children).toEqual([green.id, blue.id])
  expect(committed.nodes[pink.id].sizing?.absolute).not.toBe(true)
  expect(committed.nodes[orange.id].visible).toBe(false)

  // Also test middle slot inside Left rail when dragged to y=140 inside Right rail (past Teal center 132, before Purple center 189).
  const pinkTopCenter = centerOf(committed, pink.id)
  await act(async () => pointer('pointerdown', pinkTopCenter.x, pinkTopCenter.y))
  await act(async () => { pointer('pointermove', 345, 140); await flushFrames() })
  await act(async () => { pointer('pointerup', 345, 140); await flushFrames() })
  const afterMid = editor.state.doc
  expect(allParents(afterMid).get(pink.id)).toBe(leftRail.id)
  expect(afterMid.nodes[leftRail.id].children).toEqual([teal.id, orange.id, pink.id, purple.id])
  expect(afterMid.nodes[rightRail.id].children).toEqual([green.id, blue.id])

  // Save & reopen roundtrip preserves Left rail membership and order.
  const encoded = binfmt_encode(JSON.stringify(editor.authoredDocument))
  const reopened = JSON.parse(binfmt_decode(encoded)) as DesignDocument
  expect(allParents(reopened).get(pink.id)).toBe(leftRail.id)
  expect(reopened.nodes[leftRail.id].children).toEqual([teal.id, orange.id, pink.id, purple.id])
  expect(reopened.nodes[rightRail.id].children).toEqual([green.id, blue.id])

  // Undo walks back cleanly one edit at a time.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(committed)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(beforeCrossDrag)
})

test.each([
  { platform: 'MacIntel', modifier: { metaKey: true, ctrlKey: false }, label: 'macOS Cmd' },
  { platform: 'Win32', modifier: { metaKey: false, ctrlKey: true }, label: 'Windows Ctrl' },
] as const)('#7372 mounted Figma Canvas: holding $label while dragging across nested tracks inserts Pink into Right rail flow between Green and Blue', async ({ platform, modifier }) => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
  const { doc, leftRail, rightRail, teal, orange, purple, green, blue, pink } = nestedRailsFixture(true)
  const before = await renderCanvas(doc, [pink.id])
  const start = centerOf(before, pink.id)
  // Green is y=[54, 96] (center 75), Blue is y=[108, 150] (center 129); (345, 96) sits between Green and Blue.
  const betweenGreenAndBlue = { x: 345, y: 96 }

  await act(async () => pointer('pointerdown', start.x, start.y, modifier))
  await act(async () => { pointer('pointermove', betweenGreenAndBlue.x, betweenGreenAndBlue.y, modifier); await flushFrames() })

  // Preview reparents to Right rail and shows horizontal insertion line inside Right rail.
  expect(allParents(editor.state.doc).get(pink.id)).toBe(rightRail.id)
  const drop = autoLayoutDropPreview(editor.state.doc, pink.id, betweenGreenAndBlue)
  expect(drop).toMatchObject({ containerId: rightRail.id, mode: 'vertical', insertionIndex: 1, order: [green.id, pink.id, blue.id] })
  const line = mount.querySelector<SVGLineElement>('[data-testid*="insert"][data-testid*="drop"]')
  expect(line).not.toBeNull()
  expect(Number(line?.getAttribute('x1'))).toBeGreaterThanOrEqual(246)
  expect(Number(line?.getAttribute('x2'))).toBeLessThanOrEqual(420)

  // Release with modifier inserts Pink in-flow (NOT absolute) between Green and Blue at local (14, 68).
  await act(async () => { pointer('pointerup', betweenGreenAndBlue.x, betweenGreenAndBlue.y, modifier); await flushFrames() })
  const after = editor.state.doc
  assertValid(after)
  expect(allParents(after).get(pink.id)).toBe(rightRail.id)
  expect(after.nodes[rightRail.id].children).toEqual([green.id, pink.id, blue.id])
  expect(after.nodes[leftRail.id].children).toEqual([teal.id, orange.id, purple.id])
  expect(after.nodes[pink.id].sizing?.absolute).not.toBe(true)
  expect(after.nodes[pink.id].transform[4]).toBeCloseTo(14, 4)
  expect(after.nodes[pink.id].transform[5]).toBeCloseTo(68, 4)

  // Single undo/redo roundtrip restores exact Left rail state.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(after)
})

test('#7372 mounted Figma Canvas: dragging completely outside Outer detaches to page root, and out-then-back restores Left rail cleanly', async () => {
  const { doc, leftRail, rightRail, teal, orange, purple, green, blue, pink } = nestedRailsFixture(true)
  const before = await renderCanvas(doc, [pink.id])
  const page = editor.state.page
  const start = centerOf(before, pink.id)

  // Out to page root and back into Right rail BEFORE releasing -> must cleanly return to Left rail flow.
  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => { pointer('pointermove', 560, 86); await flushFrames() })
  expect(allParents(editor.state.doc).get(pink.id)).toBe(page)
  await act(async () => { pointer('pointermove', 345, 70); await flushFrames() })
  expect(allParents(editor.state.doc).get(pink.id)).toBe(leftRail.id)
  await act(async () => { pointer('pointerup', 345, 70); await flushFrames() })
  expect(allParents(editor.state.doc).get(pink.id)).toBe(leftRail.id)
  expect(editor.state.doc.nodes[leftRail.id].children).toEqual([pink.id, teal.id, orange.id, purple.id])
  expect(editor.state.doc.nodes[rightRail.id].children).toEqual([green.id, blue.id])
  expect(editor.state.doc.nodes[pink.id].sizing?.absolute).not.toBe(true)

  // Dragging completely outside Outer onto the page root detaches cleanly to page root.
  const pinkNow = centerOf(editor.state.doc, pink.id)
  await act(async () => pointer('pointerdown', pinkNow.x, pinkNow.y))
  await act(async () => { pointer('pointermove', 580, 140); await flushFrames() })
  await act(async () => { pointer('pointerup', 580, 140); await flushFrames() })
  expect(allParents(editor.state.doc).get(pink.id)).toBe(page)
  expect(editor.state.doc.nodes[pink.id].sizing?.absolute).not.toBe(true)
  expect(editor.state.doc.nodes[leftRail.id].children).toEqual([teal.id, orange.id, purple.id])
})

test('#7372 mounted Sketch Canvas: plain drag without modifiers crosses from Left rail into Right rail', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  const { doc, leftRail, rightRail, teal, orange, purple, green, blue, pink } = nestedRailsFixture(true)
  const before = await renderCanvas(doc, [pink.id])
  const start = centerOf(before, pink.id)
  const betweenGreenAndBlue = { x: 345, y: 96 }

  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => { pointer('pointermove', betweenGreenAndBlue.x, betweenGreenAndBlue.y); await flushFrames() })
  await act(async () => { pointer('pointerup', betweenGreenAndBlue.x, betweenGreenAndBlue.y); await flushFrames() })

  const after = editor.state.doc
  assertValid(after)
  expect(allParents(after).get(pink.id)).toBe(rightRail.id)
  expect(after.nodes[rightRail.id].children).toEqual([green.id, pink.id, blue.id])
  expect(after.nodes[leftRail.id].children).toEqual([teal.id, orange.id, purple.id])
  expect(after.nodes[pink.id].sizing?.absolute).not.toBe(true)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#7372 Figma multi-selection inside Left rail stays in Left rail on plain drag and direct Outer child does not drop into Right rail on plain release', async () => {
  // Multi-selection from Left rail stays in Left rail on plain drag over Right rail.
  const multi = nestedRailsFixture(true)
  const beforeMulti = await renderCanvas(multi.doc, [multi.purple.id, multi.pink.id])
  const startMulti = centerOf(beforeMulti, multi.pink.id)
  await act(async () => pointer('pointerdown', startMulti.x, startMulti.y))
  await act(async () => { pointer('pointermove', 345, 70); await flushFrames() })
  await act(async () => { pointer('pointerup', 345, 70); await flushFrames() })
  expect(allParents(editor.state.doc).get(multi.purple.id)).toBe(multi.leftRail.id)
  expect(allParents(editor.state.doc).get(multi.pink.id)).toBe(multi.leftRail.id)
  expect(editor.state.doc.nodes[multi.rightRail.id].children).toEqual([multi.green.id, multi.blue.id])

  // Direct flow child of Outer dragged over sibling Right rail: plain release keeps Outer; Cmd release enters Right rail.
  const directDoc = blank('Direct outer flow child')
  directDoc.schemaVersion = 4
  const outer = node('frame', 20, 20, 520, 220)
  outer.layout = { ...defaultLayout(), mode: 'horizontal', gap: 20, padding: [20, 20, 20, 20] }
  const left = node('rectangle', 0, 0, 100, 42)
  const rail = node('frame', 0, 0, 180, 180)
  rail.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [14, 14, 14, 14] }
  const g = node('rectangle', 0, 0, 100, 42)
  rail.children = [g.id]
  outer.children = [left.id, rail.id]
  directDoc.nodes = Object.fromEntries([outer, left, rail, g].map(n => [n.id, n]))
  directDoc.pages[0].children = [outer.id]

  const initial = await renderCanvas(directDoc, [left.id])
  const leftCenter = centerOf(initial, left.id)
  const railCenter = centerOf(initial, rail.id)

  await act(async () => pointer('pointerdown', leftCenter.x, leftCenter.y))
  await act(async () => { pointer('pointermove', railCenter.x, railCenter.y); await flushFrames() })
  await act(async () => { pointer('pointerup', railCenter.x, railCenter.y); await flushFrames() })
  expect(allParents(editor.state.doc).get(left.id)).toBe(outer.id)
  expect(editor.state.doc.nodes[outer.id].children).toEqual([rail.id, left.id])
  expect(editor.state.doc.nodes[rail.id].children).toEqual([g.id])

  // Now hold Cmd on macOS to intentionally drop `left` into `rail`.
  const leftAfter = centerOf(editor.state.doc, left.id)
  const railAfter = centerOf(editor.state.doc, rail.id)
  await act(async () => pointer('pointerdown', leftAfter.x, leftAfter.y, { metaKey: true }))
  await act(async () => { pointer('pointermove', railAfter.x, railAfter.y, { metaKey: true }); await flushFrames() })
  await act(async () => { pointer('pointerup', railAfter.x, railAfter.y, { metaKey: true }); await flushFrames() })
  expect(allParents(editor.state.doc).get(left.id)).toBe(rail.id)
  expect(editor.state.doc.nodes[left.id].sizing?.absolute).not.toBe(true)
})

// ---------------------------------------------------------------------------
// Issue #7389: macOS Cmd cross-track flow insertion vs Control Ignore auto layout
// ---------------------------------------------------------------------------

function issue7389Fixture() {
  const doc = blank('Issue 7389 Nested Modifiers')
  doc.schemaVersion = 4
  const outer = node('frame', 0, 0, 504, 286)
  outer.name = 'Outer horizontal'
  outer.fills = [paint('#faf8ef')]
  outer.layout = { ...defaultLayout(), mode: 'horizontal', gap: 48, padding: [20, 20, 20, 20] }
  outer.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

  const leftRail = node('frame', 0, 0, 208, 246)
  leftRail.name = 'Left rail'
  leftRail.fills = [paint('#dbeafe')]
  leftRail.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [14, 14, 14, 14] }
  leftRail.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

  const rightRail = node('frame', 0, 0, 208, 246)
  rightRail.name = 'Right rail'
  rightRail.fills = [paint('#e9d5ff')]
  rightRail.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [14, 14, 14, 14] }
  rightRail.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

  const topRect = node('rectangle', 0, 0, 112, 42)
  topRect.name = 'Top'
  topRect.fills = [paint('#2c6e73')]

  const movingPink = node('rectangle', 0, 0, 100, 42)
  movingPink.name = 'Moving Pink'
  movingPink.fills = [paint('#be4470')]

  const green = node('rectangle', 0, 0, 112, 42)
  green.name = 'Green'
  green.fills = [paint('#4d8b6b')]

  const blue = node('rectangle', 0, 0, 112, 48)
  blue.name = 'Blue'
  blue.fills = [paint('#3b5b8c')]

  leftRail.children = [topRect.id, movingPink.id]
  rightRail.children = [green.id, blue.id]
  outer.children = [leftRail.id, rightRail.id]
  doc.nodes = Object.fromEntries([outer, leftRail, rightRail, topRect, movingPink, green, blue].map(item => [item.id, item]))
  doc.pages[0].children = [outer.id]
  return { doc, outer, leftRail, rightRail, topRect, movingPink, green, blue }
}

test('#7389 ignoreAutoLayoutDragChord isolates macOS Figma Control from Command, Sketch, and Windows/Linux Ctrl', () => {
  expect(ignoreAutoLayoutDragChord({ metaKey: false, ctrlKey: true }, 'mac', 'figma')).toBe(true)
  expect(ignoreAutoLayoutDragChord({ metaKey: true, ctrlKey: false }, 'mac', 'figma')).toBe(false)
  expect(ignoreAutoLayoutDragChord({ metaKey: true, ctrlKey: true }, 'mac', 'figma')).toBe(true)
  expect(ignoreAutoLayoutDragChord({ metaKey: false, ctrlKey: true }, 'mac', 'sketch')).toBe(false)
  expect(ignoreAutoLayoutDragChord({ metaKey: false, ctrlKey: true }, 'windows', 'figma')).toBe(false)
  expect(ignoreAutoLayoutDragChord({ metaKey: false, ctrlKey: true }, 'linux', 'figma')).toBe(false)
})

test('#7389 macOS Cmd held past mouse-up inserts Moving Pink into Right rail normal flow (Y=68, Blue Y=122) and survives rename/undo/redo/save-reopen', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const { doc, leftRail, rightRail, topRect, movingPink, green, blue } = issue7389Fixture()
  const before = await renderCanvas(doc, [movingPink.id])
  expect(before.nodes[movingPink.id].sizing?.absolute).not.toBe(true)
  expect(before.nodes[green.id].transform[5]).toBeCloseTo(14, 4)
  expect(before.nodes[blue.id].transform[5]).toBeCloseTo(68, 4)

  // Step 3: press center of Moving Pink, drag +10px to activate drag, then hold Cmd to (342, 92) and release mouse BEFORE releasing Cmd.
  const start = centerOf(before, movingPink.id)
  const dropPoint = { x: 342, y: 92 }
  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => { pointer('pointermove', start.x + 10, start.y, { buttons: 1 }); await flushFrames() })
  await act(async () => { pointer('pointermove', dropPoint.x, dropPoint.y, { buttons: 1, metaKey: true }); await flushFrames() })

  // Preview targets Right rail flow with horizontal blue insertion line between Green and Blue.
  expect(allParents(editor.state.doc).get(movingPink.id)).toBe(rightRail.id)
  const line = mount.querySelector<SVGLineElement>('[data-testid*="insert"][data-testid*="drop"]')
  expect(line).not.toBeNull()
  expect(line?.getAttribute('data-insertion-index')).toBe('1')

  // Release mouse while Cmd is STILL held.
  await act(async () => { pointer('pointerup', dropPoint.x, dropPoint.y, { metaKey: true }); await flushFrames() })

  const afterMove = editor.state.doc
  assertValid(afterMove)
  expect(allParents(afterMove).get(movingPink.id)).toBe(rightRail.id)
  expect(afterMove.nodes[leftRail.id].children).toEqual([topRect.id])
  expect(afterMove.nodes[rightRail.id].children).toEqual([green.id, movingPink.id, blue.id])
  expect(afterMove.nodes[movingPink.id].sizing?.absolute).not.toBe(true)
  expect(afterMove.nodes[movingPink.id].transform[4]).toBeCloseTo(14, 4)
  expect(afterMove.nodes[movingPink.id].transform[5]).toBeCloseTo(68, 4)
  expect(afterMove.nodes[blue.id].transform[5]).toBeCloseTo(122, 4)

  // Step 4: rename, undo rename, undo move, redo move, save & reopen.
  await act(async () => editor.update([movingPink.id], { name: 'Pink Moved Flow' }))
  expect(editor.state.doc.nodes[movingPink.id].name).toBe('Pink Moved Flow')
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(afterMove)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(allParents(editor.state.doc).get(movingPink.id)).toBe(leftRail.id)
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).not.toBe(true)
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(afterMove)

  const encoded = binfmt_encode(JSON.stringify(editor.authoredDocument))
  const reopened = JSON.parse(binfmt_decode(encoded)) as DesignDocument
  expect(allParents(reopened).get(movingPink.id)).toBe(rightRail.id)
  expect(reopened.nodes[rightRail.id].children).toEqual([green.id, movingPink.id, blue.id])
  expect(reopened.nodes[movingPink.id].sizing?.absolute).not.toBe(true)
  expect(reopened.nodes[movingPink.id].transform[5]).toBeCloseTo(68, 4)
  expect(reopened.nodes[blue.id].transform[5]).toBeCloseTo(122, 4)
})

test('#7389 macOS Control (⌃) Ignore auto layout is consistent between preview and commit across rails and within the same rail', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const { doc, leftRail, rightRail, topRect, movingPink, green, blue } = issue7389Fixture()
  const before = await renderCanvas(doc, [movingPink.id])

  // Drag +10px, then hold Control (⌃) to (342, 92) inside Right rail and release while Control is held.
  const start = centerOf(before, movingPink.id)
  const dropPoint = { x: 342, y: 92 }
  await act(async () => pointer('pointerdown', start.x, start.y))
  await act(async () => { pointer('pointermove', start.x + 10, start.y, { buttons: 1 }); await flushFrames() })
  await act(async () => { pointer('pointermove', dropPoint.x, dropPoint.y, { buttons: 1, ctrlKey: true }); await flushFrames() })

  // Preview shows absolute positioning in Right rail with NO flow insertion line and untouched Green/Blue flow positions.
  expect(allParents(editor.state.doc).get(movingPink.id)).toBe(rightRail.id)
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).toBe(true)
  expect(mount.querySelector('[data-testid*="insert"][data-testid*="drop"]')).toBeNull()
  expect(mount.querySelector('[data-testid="stack-insertion-indicator"]')).toBeNull()
  expect(editor.state.doc.nodes[green.id].transform[5]).toBeCloseTo(14, 4)
  expect(editor.state.doc.nodes[blue.id].transform[5]).toBeCloseTo(68, 4)

  const previewLocalX = editor.state.doc.nodes[movingPink.id].transform[4]
  const previewLocalY = editor.state.doc.nodes[movingPink.id].transform[5]

  // Release mouse while Control is STILL held -> commit matches preview (absolute=true, exact local pose, no reflow).
  await act(async () => { pointer('pointerup', dropPoint.x, dropPoint.y, { ctrlKey: true }); await flushFrames() })
  const committed = editor.state.doc
  assertValid(committed)
  expect(allParents(committed).get(movingPink.id)).toBe(rightRail.id)
  expect(committed.nodes[leftRail.id].children).toEqual([topRect.id])
  expect(committed.nodes[movingPink.id].sizing?.absolute).toBe(true)
  expect(committed.nodes[movingPink.id].transform[4]).toBeCloseTo(previewLocalX, 4)
  expect(committed.nodes[movingPink.id].transform[5]).toBeCloseTo(previewLocalY, 4)
  expect(committed.nodes[green.id].transform[5]).toBeCloseTo(14, 4)
  expect(committed.nodes[blue.id].transform[5]).toBeCloseTo(68, 4)

  // Save & reopen preserves Right rail + absolute positioning.
  const encoded = binfmt_encode(JSON.stringify(editor.authoredDocument))
  const reopened = JSON.parse(binfmt_decode(encoded)) as DesignDocument
  expect(allParents(reopened).get(movingPink.id)).toBe(rightRail.id)
  expect(reopened.nodes[movingPink.id].sizing?.absolute).toBe(true)

  // Undo restores Left rail normal flow; dragging within Left rail while holding Control also commits absolute=true.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  const startAgain = centerOf(editor.state.doc, movingPink.id)
  await act(async () => pointer('pointerdown', startAgain.x, startAgain.y))
  await act(async () => { pointer('pointermove', startAgain.x + 24, startAgain.y - 12, { buttons: 1, ctrlKey: true }); await flushFrames() })
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).toBe(true)
  expect(mount.querySelector('[data-testid*="insert"][data-testid*="drop"]')).toBeNull()
  await act(async () => { pointer('pointerup', startAgain.x + 24, startAgain.y - 12, { ctrlKey: true }); await flushFrames() })
  expect(allParents(editor.state.doc).get(movingPink.id)).toBe(leftRail.id)
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).toBe(true)

  // Releasing Control mid-drag before mouse-up reverts preview & commit cleanly back to normal flow.
  await act(async () => editor.undo())
  const startThird = centerOf(editor.state.doc, movingPink.id)
  await act(async () => pointer('pointerdown', startThird.x, startThird.y))
  await act(async () => { pointer('pointermove', startThird.x + 12, startThird.y - 30, { buttons: 1, ctrlKey: true }); await flushFrames() })
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).toBe(true)
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', code: 'ControlLeft', ctrlKey: false, bubbles: true, cancelable: true }))
    await flushFrames()
  })
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).not.toBe(true)
  await act(async () => { pointer('pointerup', startThird.x + 12, startThird.y - 30, { ctrlKey: false }); await flushFrames() })
  expect(allParents(editor.state.doc).get(movingPink.id)).toBe(leftRail.id)
  expect(editor.state.doc.nodes[movingPink.id].sizing?.absolute).not.toBe(true)
})
