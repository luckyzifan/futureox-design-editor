import { expect, test } from 'vitest'
import { blank, node } from './model'
import { emptySystem } from './design-system'
import { initialPrototype, prototypeDocument, prototypeEase, prototypeEvent } from './prototype'

function fixture() {
  const d = blank(), a = node('frame', 0, 0, 100, 100), b = node('frame', 120, 0, 100, 100)
  d.schemaVersion = 12; d.nodes = { [a.id]: a, [b.id]: b }; d.pages[0].children = [a.id, b.id]
  d.designSystem = { ...emptySystem(), collections: { c: { name: 'Playback', modes: ['base', 'other'], defaultMode: 'base' } },
    variables: { duration: { name: 'Duration', kind: 'number', collection: 'c', values: { base: 400, other: 800 } },
      easing: { name: 'Easing', kind: 'string', collection: 'c', values: { base: 'ease-out-cubic', other: 'linear' } } } }
  return { d, a, b }
}
test('variables resolve at execution time; smart false avoids planning and reset wins over preserve', () => {
  const { d, a, b } = fixture()
  const initial = initialPrototype(d)
  const next = prototypeEvent(d, initial, a.id, 'click', { trigger: 'click', actions: [
    { kind: 'set-variable', target: 'duration', value: 650 },
    { kind: 'navigate', target: b.id, transitionDurationVar: 'duration', transitionEasingVar: 'easing',
      transitionShouldSmartAnimate: false, transitionPreserveScroll: true, transitionResetScrollPosition: true },
  ] })
  expect(next.transitionMs).toBe(650); expect(next.transitionEasing).toBe('ease-out-cubic')
  expect(next.transition).toBeUndefined(); expect(next.navigation?.preserveScroll).toBe(false)
  expect(prototypeEase(next.transitionEasing, .5)).toBeCloseTo(.875)
  expect(initial.current).toBe(a.id); expect(d.designSystem!.variables.duration.values.base).toBe(400)
})
test('explicit variable modes and overlay placement persist only in the playback state', () => {
  const { d, a, b } = fixture()
  const next = prototypeEvent(d, initialPrototype(d), a.id, 'click', { trigger: 'click', actions: [
    { kind: 'set-variable', target: 'duration', targetVariableModeId: 'other', value: 950 },
    { kind: 'overlay', target: b.id, overlayPosition: { origin: 'manual', x: 10, y: 20, padding: 0, background: false } },
  ] })
  expect(next.overlayPositions?.[0]?.x).toBe(10)
  expect(prototypeDocument(d, next).designSystem!.variables.duration.values).toEqual({ base: 400, other: 950 })
  expect(d.designSystem!.variables.duration.values.other).toBe(800)
})
test('drag, key, and mouse down or up navigate independently of hover end', () => {
  const { d, a, b } = fixture()
  d.schemaVersion = 37
  d.prototype = { interactions: { [a.id]: [
    { trigger: 'drag', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] },
    { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] },
    { trigger: 'mouse-down', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] },
    { trigger: 'mouse-up', actions: [{ kind: 'overlay', target: b.id }] },
    { trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] },
    { trigger: 'hover', actions: [{ kind: 'scroll-to', target: b.id }] },
    { trigger: 'leave', actions: [{ kind: 'close-overlay' }] },
    { trigger: 'while-hovering', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }], endActions: [{ kind: 'back' }] },
    { trigger: 'while-pressing', actions: [{ kind: 'overlay', target: b.id }], endActions: [{ kind: 'close-overlay' }] },
    { trigger: 'after-delay', delayMs: 40, actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] },
  ] } }
  const state = initialPrototype(d)
  expect(prototypeEvent(d, state, a.id, 'drag').current).toBe(b.id)
  expect(prototypeEvent(d, state, a.id, 'key', undefined, { key: 'Enter' }).current).toBe(b.id)
  expect(prototypeEvent(d, state, a.id, 'key', undefined, { key: 'a' })).toBe(state)
  expect(prototypeEvent(d, state, a.id, 'mouse-down').current).toBe(b.id)
  expect(prototypeEvent(d, state, a.id, 'mouse-up').overlays).toEqual([b.id])
  expect(prototypeEvent(d, state, a.id, 'click').current).toBe(b.id)
  expect(prototypeEvent(d, state, a.id, 'hover').scrollTarget).toBe(b.id)
  expect(prototypeEvent(d, state, a.id, 'leave').overlays).toEqual([])
  const hovered = prototypeEvent(d, state, a.id, 'while-hovering')
  expect(hovered.current).toBe(b.id)
  const ended = prototypeEvent(d, hovered, a.id, 'while-hovering', { trigger: 'while-hovering', actions: [{ kind: 'back' }] })
  expect(ended.current).toBe(a.id)
  const pressed = prototypeEvent(d, state, a.id, 'while-pressing')
  expect(pressed.overlays).toEqual([b.id])
  const released = prototypeEvent(d, pressed, a.id, 'while-pressing', { trigger: 'while-pressing', actions: [{ kind: 'close-overlay' }] })
  expect(released.overlays).toEqual([])
  expect(prototypeEvent(d, state, a.id, 'after-delay').current).toBe(b.id)
})
test('Without page history, Back peels the top overlay before leaving the current page', () => {
  const { d, a, b } = fixture()
  const initial = initialPrototype(d)
  const opened = prototypeEvent(d, initial, a.id, 'click', { trigger: 'click', actions: [{ kind: 'overlay', target: b.id }] })
  expect(opened.current).toBe(a.id)
  expect(opened.overlays).toEqual([b.id])
  const closed = prototypeEvent(d, opened, a.id, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })
  expect(closed.current).toBe(a.id)
  expect(closed.overlays).toEqual([])
  expect(closed.history).toEqual([])
})

test('unbound hover events do not restart a transition or dirty the render document', () => {
  const { d, a } = fixture(), state = initialPrototype(d)
  expect(prototypeEvent(d, state, a.id, 'hover')).toBe(state)
  const next = prototypeEvent(d, state, a.id, 'click', { trigger: 'click', actions: [{ kind: 'set-variable', target: 'duration', value: 700 }] })
  expect(next.values.duration).toBe(700)
  expect(next.transition).toBeUndefined()
})

test('variable writes stay scoped to the mode that was active and are not frozen by it', () => {
  const { d, a } = fixture()
  d.designSystem!.collections.c = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  d.designSystem!.variables.duration = { name: 'Duration', kind: 'number', collection: 'c', values: { Light: 10, Dark: 24 } }
  const setMode = (mode: string) => ({ trigger: 'click' as const, actions: [{ kind: 'set-variable' as const, targetVariableSetId: 'c', targetVariableModeId: mode }] })
  const setValue = (value: number) => ({ trigger: 'click' as const, actions: [{ kind: 'set-variable' as const, target: 'duration', value }] })
  let state = initialPrototype(d)
  state = prototypeEvent(d, state, a.id, 'click', setValue(11))
  expect(prototypeDocument(d, state).designSystem!.variables.duration.values).toEqual({ Light: 11, Dark: 24 })
  state = prototypeEvent(d, state, a.id, 'click', setMode('Dark'))
  // Switching modes shows Dark's own value; the Light write must not leak.
  expect(prototypeDocument(d, state).designSystem!.variables.duration.values).toEqual({ Light: 11, Dark: 24 })
  state = prototypeEvent(d, state, a.id, 'click', setValue(12))
  expect(prototypeDocument(d, state).designSystem!.variables.duration.values).toEqual({ Light: 11, Dark: 12 })
  state = prototypeEvent(d, state, a.id, 'click', setMode('Light'))
  expect(prototypeDocument(d, state).designSystem!.variables.duration.values).toEqual({ Light: 11, Dark: 12 })
  // A second unscoped write in Light replaces the earlier one instead of being
  // clobbered by the mode-specific table.
  state = prototypeEvent(d, state, a.id, 'click', setValue(13))
  expect(prototypeDocument(d, state).designSystem!.variables.duration.values).toEqual({ Light: 13, Dark: 12 })
})
