import { afterEach, expect, test } from 'vitest'
import { blank, node, type DesignNode } from './model'
import { emptySystem } from './design-system'
import type { PrototypeState } from './prototype'
import {
  applyRuntimeVariantVariableBindings, clearPrototypeModeHandoff, clearVariantBoundInstanceStates,
  consumePrototypeModeHandoff, propagateCrossFrameInstanceStates, savePrototypeModeHandoff,
} from './prototype-state-sync'

afterEach(clearPrototypeModeHandoff)

function state(current: string, instanceStates: Record<string, string>): PrototypeState {
  return { current, history: [], overlays: [], values: {}, transitionMs: 0, instanceStates }
}

function fixture() {
  const doc = blank(), system = emptySystem()
  doc.designSystem = system
  system.collections.theme = { name: 'Theme', modes: ['day'], defaultMode: 'day' }
  system.variables.toggle = { name: 'Active', kind: 'string', collection: 'theme', values: { day: 'On' } }
  const add = (...nodes: DesignNode[]) => { for (const n of nodes) doc.nodes[n.id] = n }
  const pair = () => {
    const set = node('frame'), off = node('frame'), on = node('frame')
    set.componentSet = true
    off.component = { variants: { State: 'Off' }, properties: {} }
    on.component = { variants: { State: 'On' }, properties: {} }
    set.children = [off.id, on.id]
    doc.pages[0].children.push(set.id)
    add(set, off, on)
    return { off, on }
  }
  const instance = (componentId: string) => {
    const n = node('frame')
    n.name = 'Check'
    n.instance = { componentId, overrides: {}, propertyValues: {} }
    n.bindings = { 'componentVariants.State': 'toggle' }
    return n
  }
  return { doc, system, pair, instance, add }
}

test.each([true, false])('nested and outer variable-driven swaps preserve each other in either record order (%s)', nestedFirst => {
  const { doc, system, pair, instance, add } = fixture()
  const outer = pair(), inner = pair()
  const card = instance(outer.off.id), check = instance(inner.off.id)
  check.instanceOrigin = { owner: card.id, key: 'box', source: inner.off.id }
  card.children = [check.id]
  if (card.instance) card.instance.overrides.box = { width: 77, height: 44 }
  doc.pages[0].children.push(card.id)
  add(...(nestedFirst ? [check, card] : [card, check]))
  const result = applyRuntimeVariantVariableBindings(doc, doc.nodes, system, undefined,
    (_doc, spec, componentId) => ({ ...spec, componentId }))
  expect(result[card.id].instance?.componentId).toBe(outer.on.id)
  expect(result[card.id].instance?.overrides.box).toMatchObject({ swapComponent: inner.on.id, width: 77, height: 44 })
  expect(result[check.id]).toMatchObject({ width: 77, height: 44, instance: { componentId: inner.on.id } })
  expect(card.instance?.overrides.box.swapComponent).toBeUndefined()
})

test('clearing a variable also reaches slots materialized only by the active nested swap', () => {
  const { doc, pair, instance, add } = fixture()
  const outer = pair(), middle = pair(), inner = pair()
  const card = instance(outer.off.id), slot = instance(middle.off.id), check = instance(inner.off.id)
  delete card.bindings
  delete slot.bindings
  slot.componentKey = 'slot'
  check.componentKey = 'check'
  outer.on.children = [slot.id]
  middle.on.children = [check.id]
  add(card, slot, check)
  doc.pages[0].children.push(card.id)
  const prefix = card.id + '::slot'
  const runtime = state(card.id, { [card.id]: outer.on.id, [prefix]: middle.on.id, [prefix + '/check']: inner.off.id })
  clearVariantBoundInstanceStates(doc, runtime, 'toggle')
  expect(runtime.instanceStates).toEqual({ [card.id]: outer.on.id, [prefix]: middle.on.id })
})

test('a smaller renamed destination still receives the changed same-name sibling', () => {
  const { doc, pair, instance, add } = fixture()
  const { off, on } = pair(), from = node('frame'), to = node('frame')
  const list = node('frame'), a = instance(off.id), b = instance(on.id), target = instance(off.id)
  list.name = 'Source list'
  list.children = [a.id, b.id]
  from.children = [list.id]
  to.children = [target.id]
  add(from, to, list, a, b, target)
  doc.pages[0].children.push(from.id, to.id)
  const runtime = state(from.id, { [b.id]: on.id })
  propagateCrossFrameInstanceStates(doc, doc, runtime, from.id, to.id)
  expect(runtime.instanceStates?.[target.id]).toBe(on.id)
})

test('missing or mismatched pages cannot consume a scoped handoff', () => {
  savePrototypeModeHandoff({ docId: 'd', pageId: 'page-a', state: state('f', {}), nestedOffsets: {}, nestedHistory: {},
    scrollDesign: { left: 0, top: 0 }, scrollHistory: [], stageBackdrop: 'default', customStageColor: null,
    deviceOverride: null, figmaShortcutsEnabled: true })
  expect(consumePrototypeModeHandoff('d')).toBeNull()
  expect(consumePrototypeModeHandoff('d', 'page-b')).toBeNull()
  expect(consumePrototypeModeHandoff('d', 'page-a')?.state.current).toBe('f')
  expect(consumePrototypeModeHandoff('d', 'page-a')).toBeNull()
})
