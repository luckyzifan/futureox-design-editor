import { expect, test } from 'vitest'
import { blank, node } from './model'
import { endPrototypeMaintainedTrigger, initialPrototype, prototypeEvent } from './prototype'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { layoutSketchOverlay, overlayAlignment, setSketchOverlay } from './sketch-overlay'

function fixture() {
  const doc = blank(), home = node('frame', 0, 0, 400, 400), overlay = node('frame', 440, 0, 140, 70)
  for (const n of [home, overlay]) { doc.nodes[n.id] = n; doc.pages[0].children.push(n.id) }
  setSketchOverlay(doc, overlay.id, 0)
  const action = { kind: 'navigate', target: overlay.id } as const
  return { doc, home, overlay, action }
}

test.each([
  ['hover', 'while-hovering'], ['while-hovering', 'while-hovering'],
  ['mouse-down', 'while-pressing'], ['while-pressing', 'while-pressing'],
] as const)(
  'a Sketch %s overlay lasts for the gesture', (start, end) => {
    const { doc, home, overlay, action } = fixture()
    doc.prototype = { interactions: { [home.id]: [{ trigger: start, actions: [action] }] } }
    const shown = prototypeEvent(doc, initialPrototype(doc, home.id, undefined, true), home.id, start)
    expect(shown.overlays).toEqual([overlay.id])
    expect(endPrototypeMaintainedTrigger(doc, shown, home.id, end).overlays).toEqual([])
    expect(shown.overlays).toEqual([overlay.id])
    const other = prototypeEvent(doc, initialPrototype(doc, home.id), home.id, start)
    expect(endPrototypeMaintainedTrigger(doc, other, home.id, end)).toBe(other)
  })

test.each(['while-hovering', 'while-pressing'] as const)(
  'Sketch %s overlay actions close when the gesture ends', trigger => {
    const { doc, home, overlay } = fixture()
    doc.prototype = { interactions: { [home.id]: [{ trigger, actions: [{ kind: 'overlay', target: overlay.id }] }] } }
    const shown = prototypeEvent(doc, initialPrototype(doc, home.id, undefined, true), home.id, trigger)
    expect(shown.overlays).toEqual([overlay.id])
    expect(endPrototypeMaintainedTrigger(doc, shown, home.id, trigger).overlays).toEqual([])
  })

test('tap toggles the current Sketch overlay even with Close Existing Overlays enabled', () => {
  const { doc, home, action } = fixture()
  doc.prototype = { interactions: { [home.id]: [{ trigger: 'click', actions: [action] }] } }
  setSketchNodeBinding(doc, home, 'sketchFlowOverlay', JSON.stringify({ toggle: true, closeExisting: true }))
  const shown = prototypeEvent(doc, initialPrototype(doc, home.id, undefined, true), home.id, 'click')
  expect(prototypeEvent(doc, shown, home.id, 'click').overlays).toEqual([])
})

test('view alignment ignores the saved layer origin and rejects non-finite offsets', () => {
  const align = overlayAlignment({ overlayType: 0, overlayAnchor: '{0, 0}', sourceAnchor: '{1, 0.5}', offset: '{-8, 1e300}' })
  expect(layoutSketchOverlay(align, { width: 320, height: 460 }, { width: 80, height: 90 })).toEqual({ x: 0, y: 0 })
})
