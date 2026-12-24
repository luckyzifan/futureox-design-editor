import { expect, test } from 'vitest'
import { blank, node } from './model'
import { initialPrototype, prototypeDocument, prototypeEvent } from './prototype'

test('#6163 reset component state navigation resets the target while preserving departing-frame variant memory', () => {
  const doc = blank('Reset state return')
  doc.schemaVersion = 39
  const set = node('frame', 0, 400, 240, 80)
  set.name = 'Switch'
  set.componentSet = true
  const off = node('frame', 8, 8, 64, 32)
  off.name = 'State=Off'
  off.component = { variants: { State: 'Off' }, properties: {} }
  const on = node('frame', 80, 8, 64, 32)
  on.name = 'State=On'
  on.component = { variants: { State: 'On' }, properties: {} }
  set.children = [off.id, on.id]

  const home = node('frame', 0, 0, 360, 280)
  home.name = 'Switch Home'
  const target = node('frame', 420, 0, 360, 280)
  target.name = 'Switch Target'
  const left = node('frame', 24, 24, 64, 32)
  left.name = 'Left'
  left.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
  const right = node('frame', 120, 24, 64, 32)
  right.name = 'Right'
  right.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
  const blue = node('rectangle', 24, 140, 96, 32)
  blue.name = 'Navigate Blue'
  const purple = node('rectangle', 140, 140, 96, 32)
  purple.name = 'Navigate Reset'
  const targetInstance = node('frame', 24, 24, 64, 32)
  targetInstance.name = 'Target Instance'
  targetInstance.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
  const back = node('rectangle', 24, 140, 96, 32)
  back.name = 'Back'
  home.children = [left.id, right.id, blue.id, purple.id]
  target.children = [targetInstance.id, back.id]
  for (const item of [set, off, on, home, target, left, right, blue, purple, targetInstance, back]) {
    doc.nodes[item.id] = item
  }
  doc.pages[0].children = [home.id, target.id, set.id]
  doc.prototype = {
    startNode: home.id,
    flows: [{ id: 'flow-1', name: 'Flow 1', startNode: home.id }],
    interactions: {
      [left.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: on.id, transitionStyle: 'none' }] }],
      [targetInstance.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: on.id, transitionStyle: 'none' }] }],
      [blue.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
      [purple.id]: [{
        trigger: 'click',
        actions: [{
          kind: 'navigate',
          target: target.id,
          transitionStyle: 'none',
          transitionResetInteractiveComponents: true,
        }],
      }],
      [back.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionStyle: 'none' }] }],
    },
  }

  let state = initialPrototype(doc, home.id)
  state = prototypeEvent(doc, state, left.id, 'click')
  expect(state.instanceStates?.[left.id]).toBe(on.id)
  expect(state.instanceStates?.[right.id]).toBeUndefined()

  // Non-reset navigation + Back preserves Home's left On / right Off state.
  state = prototypeEvent(doc, state, blue.id, 'click')
  expect(state.current).toBe(target.id)
  state = prototypeEvent(doc, state, targetInstance.id, 'click')
  expect(state.instanceStates?.[targetInstance.id]).toBe(on.id)
  state = prototypeEvent(doc, state, back.id, 'click')
  expect(state.current).toBe(home.id)
  expect(state.instanceStates?.[left.id]).toBe(on.id)
  expect(state.instanceStates?.[right.id]).toBeUndefined()
  expect(state.instanceStates?.[targetInstance.id]).toBe(on.id)

  // Reset navigation clears the destination's saved state, not the departing frame.
  state = prototypeEvent(doc, state, purple.id, 'click')
  expect(state.current).toBe(target.id)
  expect(state.instanceStates?.[targetInstance.id]).toBeUndefined()
  expect(state.instanceStates?.[left.id]).toBe(on.id)
  expect(prototypeDocument(doc, state).nodes[targetInstance.id].instance?.componentId).toBe(off.id)
  expect(prototypeDocument(doc, state).nodes[left.id].instance?.componentId).toBe(on.id)

  state = prototypeEvent(doc, state, back.id, 'click')
  expect(state.current).toBe(home.id)
  expect(state.instanceStates?.[left.id]).toBe(on.id)
  expect(state.instanceStates?.[right.id]).toBeUndefined()
  expect(prototypeDocument(doc, state).nodes[left.id].instance?.componentId).toBe(on.id)
  expect(prototypeDocument(doc, state).nodes[right.id].instance?.componentId).toBe(off.id)
})
