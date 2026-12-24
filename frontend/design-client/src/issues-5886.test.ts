import { expect, test } from 'vitest'
import { assembleFigPrototype } from './fig-prototype'
import { blank, node } from './model'
import { readPrototypeDevicePreset } from './prototype-presentation'

test('#5886 canvas device preset recurses through sections and groups into child frames', () => {
  const doc = blank('Device section')
  const section = node('section', 0, 0, 500, 900)
  const group = node('group', 20, 20, 393, 852)
  const frame = node('frame', 0, 0, 393, 852)
  const other = node('frame', 450, 0, 393, 852)
  frame.name = 'Nested device'
  group.children = [frame.id]
  section.children = [group.id, other.id]
  doc.nodes = { [section.id]: section, [group.id]: group, [frame.id]: frame, [other.id]: other }
  doc.pages[0].children = [section.id]
  const records = new Map<string, unknown>([
    ['0:1', {
      type: 'CANVAS',
      prototypeDevice: { type: 'PRESET', size: { x: 393, y: 852 }, presetIdentifier: 'APPLE_IPHONE_16_PRO', rotation: 'NONE' },
    }],
  ])
  assembleFigPrototype(doc, records, new Map([['0:1', doc.pages[0].id]]))
  expect(readPrototypeDevicePreset(doc, frame)).toBe('iphone-16-pro')
  expect(readPrototypeDevicePreset(doc, other)).toBe('iphone-16-pro')
  expect(readPrototypeDevicePreset(doc, section)).toBe('none')
  expect(readPrototypeDevicePreset(doc, group)).toBe('none')
})

test.each(['SWAP_WITH', 'SWAP_SCREEN', 'REPLACE'] as const)('#5886 %s navigation maps to swap-with', navigation => {
  const doc = blank(`Swap ${navigation}`)
  const start = node('frame', 0, 0, 120, 80)
  const target = node('frame', 200, 0, 120, 80)
  doc.nodes = { [start.id]: start, [target.id]: target }
  doc.pages[0].children = [start.id, target.id]
  const action = {
    connectionType: 'INTERNAL_NODE',
    navigationType: navigation,
    transitionNodeID: { sessionID: 1, localID: 3 },
    transitionType: 'DISSOLVE',
    transitionDuration: 0.25,
  }
  const records = new Map<string, unknown>([['1:2', {
    prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [action] }],
  }]])
  const imported = assembleFigPrototype(doc, records, new Map([['1:2', start.id], ['1:3', target.id]]))
  expect(imported.status).toBe('playable')
  expect(doc.prototype?.interactions[start.id]).toEqual([{
    trigger: 'click',
    actions: [{ kind: 'swap-with', target: target.id, transitionStyle: 'dissolve', durationMs: 250 }],
  }])
  expect(imported.schemaFloor).toBeGreaterThanOrEqual(38)
})
