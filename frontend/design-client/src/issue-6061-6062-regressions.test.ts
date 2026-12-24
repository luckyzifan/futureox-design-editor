import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint } from './model'
import { editableFrameCrop, frameCropPatches } from './selection-properties'
import { layoutGridSnapTargets } from './canvas-smart-guides'
import { createCanvasGuideIndex } from './canvas-guide-index'
import { scene } from './geometry'
import type { Drag } from './canvas-types'
import {
  applyTextFontSizeToRange, applyTextRunColorToRange, applyTextStyleToRange,
} from './text'
import {
  blurAspectRatio, gradientEndpoints, gradientHandleTransform, lockVectorAngle,
} from './canvas-material-handles'
import { dragFade } from './sketch-fade-geometry'
import { nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { smartAnimateMatchedLayers } from './prototype-presentation'
import { initialPrototype, prototypeDocument, prototypeEvent } from './prototype'
import { setSketchNavigation } from './sketch-prototype-actions'
import { setSketchVisibility } from './sketch-visibility'

test('#6061 frame crop supports Stack/instance/nested frame and rebases relative children', () => {
  const doc = blank('crop'); doc.schemaVersion = 42
  const stack = node('frame', 0, 0, 400, 300)
  stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 10, 0, 10] }
  const child = node('frame', 10, 0, 200, 100)
  child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 200 / 380, height: 'relative', heightRatio: 100 / 300 }
  child.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 400, referenceHeight: 300 }
  stack.children = [child.id]
  const master = node('frame', 0, 500, 100, 100)
  doc.nodes = { [stack.id]: stack, [child.id]: child, [master.id]: master }
  doc.pages[0].children = [stack.id, master.id]
  const editor = new Editor(doc)
  try {
    editor.select([stack.id])
    expect(editableFrameCrop(editor)).toBe(stack.id)
    editor.select([child.id])
    expect(editableFrameCrop(editor)).toBe(child.id)
    editor.select([master.id])
    const componentId = editor.createComponent()
    const instanceId = editor.insertComponent(componentId, { x: 0, y: 700 })
    editor.select([instanceId])
    expect(editableFrameCrop(editor)).toBe(instanceId)
    const patches = frameCropPatches(doc, stack.id, { width: 600, height: 300 })
    expect(patches[child.id].sizing?.widthRatio).toBeCloseTo(200 / 580, 8)
    expect(patches[child.id].constraints?.referenceWidth).toBe(600)
  } finally { editor.dispose() }
})

test('#6061 default page layout grid snaps and resize/scale use equal-spacing guides', () => {
  const doc = blank('grid')
  const page = doc.pages[0]
  const frame = node('frame', 0, 0, 320, 240)
  const child = node('rectangle', 20, 20, 40, 40)
  frame.children = [child.id]
  doc.nodes[frame.id] = frame; doc.nodes[child.id] = child
  page.children = [frame.id]
  const targets = layoutGridSnapTargets(doc, [page.id])
  expect(targets.length).toBeGreaterThan(10)
  expect(targets.some(target => target.width === 0)).toBe(true)
  const editor = new Editor(doc)
  try {
    const entries = scene(editor.state.doc, editor.state.page)
    for (const kind of ['resize', 'scale'] as const) {
      const drag = { kind, ids: [child.id], originalIds: [child.id] } as unknown as Drag
      const index = createCanvasGuideIndex(editor, entries, drag, 'sketch')
      expect(index.spacing).toBe(true)
      index.index?.free()
    }
  } finally { editor.dispose() }
})

test('#6061 text subrange edits preserve unstyled and differently styled runs', () => {
  const text = node('text', 0, 0, 200, 40)
  text.text = 'Hello World'
  text.textStyle = { ...defaultTextStyle(), weight: 400, letterSpacing: 1, align: 'start' }
  text.textRuns = [
    { start: 0, end: 5, color: '#ff0000', weight: 700 },
    { start: 5, end: 11, color: '#0000ff' },
  ]
  applyTextStyleToRange(text, 0, 5, { weight: 300, letterSpacing: 4, align: 'center' })
  expect(text.textRuns?.[0]).toMatchObject({ start: 0, end: 5, color: '#ff0000', weight: 300, letterSpacing: 4 })
  expect(text.textRuns?.[0].paragraph?.align).toBe('center')
  expect(text.textRuns?.[1]).toMatchObject({ start: 5, end: 11, color: '#0000ff' })
  applyTextFontSizeToRange(text, 6, 9, 28)
  expect(text.textRuns?.find(run => run.start === 6)?.fontSize).toBe(28)
  expect(text.textRuns?.find(run => run.start === 0)?.color).toBe('#ff0000')
  applyTextRunColorToRange(text, 6, 9, '#00ff00')
  expect(text.textRuns?.find(run => run.start === 6)?.color).toBe('#00ff00')
  expect(text.textRuns?.find(run => run.start === 0)?.color).toBe('#ff0000')
})

test('#6061 gradient start/end/center, blur aspect, fade angle lock and blur lock helpers', () => {
  const linear = { kind: 'linear', angle: 0, transform: undefined } as const
  const start = gradientEndpoints(200, 100, 0, 'linear')
  const moved = gradientHandleTransform({ ...linear, transform: undefined }, 200, 100, 'start', { x: 20, y: 10 })
  expect(moved).toBeDefined()
  const nextEnds = gradientEndpoints(200, 100, 0, 'linear', moved)
  expect(nextEnds.start.x).toBeCloseTo(start.start.x + 20, 6)
  expect(nextEnds.start.y).toBeCloseTo(start.start.y + 10, 6)
  expect(nextEnds.end).toEqual(start.end)
  const radialCenter = gradientHandleTransform({ kind: 'radial', angle: 0, transform: undefined }, 200, 100, 'center', { x: 30, y: -20 })
  expect(radialCenter).toBeDefined()
  expect(moved!.every(Number.isFinite)).toBe(true)
  expect(blurAspectRatio({ start: [50, 50], end: [150, 50] }, { x: 50, y: 100 })).toBeCloseTo(2, 6)
  expect(blurAspectRatio({ start: [50, 50], end: [150, 50] }, { x: 50, y: 75 })).toBeCloseTo(4, 6)
  expect(lockVectorAngle({ x: 0, y: 0 }, { x: 10, y: 1 }, 15).y).toBeCloseTo(0, 6)
  const fade = { from: [0, 0.5] as [number, number], to: [1, 0.5] as [number, number], radial: false, enabled: true, ellipse: 1,
    stops: [{ position: 0, alpha: 0 }, { position: 1, alpha: 1 }] }
  const snapped = dragFade(fade, { width: 100, height: 100 }, 'fade-to', 0, { x: 50, y: 3 }, true)
  expect(snapped.to[1]).toBeCloseTo(0.5, 8)
})

test('#6062 nested scroll ignores off-axis trackpad swipes and includes Stack trailing padding', () => {
  const doc = blank('nested'); doc.schemaVersion = 42
  const root = node('frame', 0, 0, 600, 300)
  const carousel = node('frame', 0, 0, 200, 100)
  carousel.prototypeOverflow = 'horizontal'
  const card = node('rectangle', 0, 0, 600, 100)
  carousel.children = [card.id]
  const stack = node('frame', 300, 0, 200, 100)
  stack.prototypeOverflow = 'vertical'
  stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 20, 0] }
  const item = node('rectangle', 0, 0, 200, 100)
  stack.children = [item.id]
  root.children = [carousel.id, stack.id]
  doc.nodes = { [root.id]: root, [carousel.id]: carousel, [card.id]: card, [stack.id]: stack, [item.id]: item }
  doc.pages[0].children = [root.id]
  const view = nestedPrototypeView(doc, root.id, {}, true)
  expect(view.ranges.get(carousel.id)?.max.x).toBe(400)
  const entries = scene(view.doc, view.doc.pages[0].id)
  expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 1, y: 20 }, {})).toBeUndefined()
  expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 20, y: 1 }, {})).toEqual({ id: carousel.id, x: 20, y: 0 })
  expect(view.ranges.get(stack.id)?.max.y).toBe(20)
})

test('#6062 Smart Animate sibling name pairing handles duplicate names in order', () => {
  const doc = blank('pair')
  const from = node('frame', 0, 0, 100, 100)
  const to = node('frame', 200, 0, 100, 100)
  const oldA = node('rectangle', 0, 0, 10, 10); oldA.name = 'Card'
  const oldB = node('rectangle', 20, 0, 10, 10); oldB.name = 'Card'
  const newA = node('rectangle', 0, 0, 10, 10); newA.name = 'Card'
  const newB = node('rectangle', 20, 0, 10, 10); newB.name = 'Card'
  from.children = [oldA.id, oldB.id]; to.children = [newA.id, newB.id]
  doc.nodes = { [from.id]: from, [to.id]: to, [oldA.id]: oldA, [oldB.id]: oldB, [newA.id]: newA, [newB.id]: newB }
  doc.pages[0].children = [from.id, to.id]
  const summary = smartAnimateMatchedLayers(doc, from.id, to.id)
  expect(summary.onlyInFrom).toEqual([])
  expect(summary.onlyInTo).toEqual([])
  expect(summary.matchedNames).toEqual(['Card', 'Card'])
})

test('#6062 explicit Smart Animate Back is not replaced by reverse slide and new back links stay unset', () => {
  const doc = blank('back'); doc.schemaVersion = 42
  const a = node('frame', 0, 0, 100, 100)
  const b = node('frame', 200, 0, 100, 100)
  const go = node('rectangle', 10, 10, 20, 20)
  const back = node('rectangle', 10, 10, 20, 20)
  a.children = [go.id]; b.children = [back.id]
  doc.nodes = { [a.id]: a, [b.id]: b, [go.id]: go, [back.id]: back }
  doc.pages[0].children = [a.id, b.id]
  doc.prototype = { startNode: a.id, interactions: {
    [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'slide-left', durationMs: 300 }] }],
    [back.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionShouldSmartAnimate: true, durationMs: 300 }] }],
  } }
  const linkDoc = structuredClone(doc)
  setSketchNavigation(linkDoc, [go.id], null)
  expect(linkDoc.prototype!.interactions[go.id][0].actions[0]).toEqual({ kind: 'back' })
  const afterGo = prototypeEvent(doc, initialPrototype(doc, a.id), go.id, 'click')
  expect(afterGo.current).toBe(b.id)
  expect(afterGo.transitionStyle).toBe('slide-left')
  const afterBack = prototypeEvent(doc, afterGo, back.id, 'click')
  expect(afterBack.current).toBe(a.id)
  expect(afterBack.transitionStyle).not.toBe('slide-right')
  expect(afterBack.transitionMs).toBe(300)
})

test('#6062 self-visibility hides layer for Stack reflow and ghost filtering', () => {
  const doc = blank('vis'); doc.schemaVersion = 42
  const stack = node('frame', 0, 0, 200, 200)
  stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 0, 0] }
  const header = node('rectangle', 0, 0, 200, 40)
  const banner = node('rectangle', 0, 40, 200, 60)
  const footer = node('rectangle', 0, 100, 200, 40)
  stack.children = [header.id, banner.id, footer.id]
  doc.nodes = { [stack.id]: stack, [header.id]: header, [banner.id]: banner, [footer.id]: footer }
  doc.pages[0].children = [stack.id]
  setSketchVisibility(doc, banner.id, { mode: 'hide', trigger: 'hover' })
  const state = initialPrototype(doc, stack.id, undefined, true)
  const hiddenState = prototypeEvent(doc, state, banner.id, 'while-hovering')
  const projected = prototypeDocument(doc, hiddenState)
  expect(projected.nodes[banner.id].visible).toBe(false)
  expect(projected.nodes[banner.id].opacity).toBe(0)
  expect(projected.nodes[footer.id].visible).toBe(true)
})
