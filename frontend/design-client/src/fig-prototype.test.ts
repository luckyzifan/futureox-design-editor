import { expect, test } from 'vitest'
import { assembleFigPrototype } from './fig-prototype'
import { blank, node, validateDocument } from './model'

test('two named starts and an instant click navigate are playable after save', () => {
  const doc = blank('FIG')
  const start = node('frame', 0, 0, 125, 100)
  const target = node('frame', 200, 0, 100, 80)
  start.name = 'Frame 2'
  target.name = 'Frame 3'
  doc.nodes = { [start.id]: start, [target.id]: target }
  doc.pages[0].children = [start.id, target.id]
  const records = new Map<string, unknown>([
    ['0:1', { type: 'CANVAS' }],
    ['1:2', {
      type: 'FRAME',
      prototypeStartingPoint: { name: 'Details QA', description: '', position: '!' },
      prototypeInteractions: [{
        event: { interactionType: 'ON_CLICK' },
        actions: [{
          transitionNodeID: { sessionID: 1, localID: 3 },
          connectionType: 'INTERNAL_NODE',
          navigationType: 'NAVIGATE',
          transitionType: 'INSTANT_TRANSITION',
          transitionDuration: 0,
        }],
      }],
    }],
    ['1:3', {
      type: 'FRAME',
      prototypeStartingPoint: { name: 'Flow 1', description: '', position: '"' },
    }],
  ])
  const ids = new Map([['1:2', start.id], ['1:3', target.id]])
  const imported = assembleFigPrototype(doc, records, ids)
  expect(imported.status).toBe('playable')
  expect(imported.receipts).toEqual([])
  doc.schemaVersion = 35
  const reopened = validateDocument(JSON.parse(JSON.stringify(doc)))
  expect(reopened.prototype?.flows?.map(flow => [flow.name, flow.startNode])).toEqual([
    ['Details QA', start.id],
    ['Flow 1', target.id],
  ])
  expect(reopened.prototype?.interactions[start.id]).toEqual([{
    trigger: 'click',
    actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none', durationMs: 0 }],
  }])
})

test('drag, key, and mouse down or up stay independent of hover and press ends', () => {
  const doc = blank('FIG')
  const start = node('frame', 0, 0, 40, 40)
  const target = node('frame', 80, 0, 40, 40)
  doc.nodes = { [start.id]: start, [target.id]: target }
  doc.pages[0].children = [start.id, target.id]
  const navigate = { navigationType: 'NAVIGATE', transitionType: 'INSTANT_TRANSITION', transitionNodeID: { sessionID: 1, localID: 3 } }
  const records = new Map<string, unknown>([[ '1:2', { prototypeInteractions: [
    { event: { interactionType: 'DRAG' }, actions: [navigate] },
    { event: { interactionType: 'ON_KEY_DOWN', keyTrigger: { keyCodes: [13], triggerDevice: 'KEYBOARD' } }, actions: [navigate] },
    { event: { interactionType: 'MOUSE_DOWN' }, actions: [{ connectionType: 'BACK' }] },
    { event: { interactionType: 'MOUSE_UP' }, actions: [{ connectionType: 'CLOSE' }] },
    { event: { interactionType: 'ON_HOVER', interactionMaintained: true }, actions: [navigate] },
    { event: { interactionType: 'MOUSE_ENTER' }, actions: [{ connectionType: 'BACK' }] },
    { event: { interactionType: 'MOUSE_LEAVE' }, actions: [{ connectionType: 'CLOSE' }] },
    { event: { interactionType: 'AFTER_TIMEOUT', transitionTimeout: 0.25 }, actions: [navigate] },
  ] }]])
  assembleFigPrototype(doc, records, new Map([['1:2', start.id], ['1:3', target.id]]))
  doc.schemaVersion = 37
  validateDocument(doc)
  const events = doc.prototype!.interactions[start.id]
  expect(events.map(event => event.trigger)).toEqual([
    'drag', 'key', 'mouse-down', 'mouse-up', 'while-hovering', 'hover', 'leave', 'after-delay',
  ])
  expect(events[1].key).toBe('Enter')
  expect(events[4].endActions).toEqual([{ kind: 'back' }])
  expect(events[5].endActions).toBeUndefined()
  expect(events[6].actions).toEqual([{ kind: 'close-overlay' }])
  expect(events[7].delayMs).toBe(250)
})

test('a click whose destination is missing stays a source receipt', () => {
  const doc = blank('FIG')
  const layer = node('rectangle')
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  const imported = assembleFigPrototype(doc, new Map([['1:2', {
    prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [{
      navigationType: 'NAVIGATE', transitionType: 'DISSOLVE', transitionDuration: 0.3,
      transitionNodeID: { sessionID: 9, localID: 9 },
    }] }],
  }]]), new Map([['1:2', layer.id]]))
  expect(imported.status).toBe('unplayable')
  expect(doc.prototype).toBeUndefined()
  expect(JSON.parse(imported.receipts[0].prototypeFlow)).toEqual([{
    trigger: 'ON_CLICK', destinationId: '9:9', navigation: 'NAVIGATE', transition: 'DISSOLVE', duration: 0.3,
  }])
})

test('animation bridge actions resolve against retained clips and stay receipts when the clip is absent', () => {
  const doc = blank('FIG motion')
  const box = node('rectangle', 0, 0, 40, 40)
  doc.nodes = { [box.id]: box }
  doc.pages[0].children = [box.id]
  doc.animations = [{
    id: 'intro', name: 'Intro', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0,
    repeat: 'once', tracks: [{
      nodeId: box.id, rotationTurns: 0, keyframes: [
        { timeMs: 0, value: {} as never, easing: { kind: 'linear' } },
        { timeMs: 1000, value: {} as never, easing: { kind: 'linear' } },
      ],
    }],
  }]
  const records = new Map<string, unknown>([['1:2', {
    type: 'RECTANGLE',
    prototypeInteractions: [{
      event: { interactionType: 'ON_CLICK' },
      actions: [
        { connectionType: 'OBJECT_ANIMATION', clipId: 'intro', state: 'PLAY' },
        { connectionType: 'OBJECT_ANIMATION', clipId: 'intro', state: 'PAUSE' },
        { connectionType: 'UPDATE_ANIMATION_TIMELINE_STATE', clipId: 'intro', timelineState: 'STOP' },
      ],
    }],
  }]])
  const imported = assembleFigPrototype(doc, records, new Map([['1:2', box.id]]))
  expect(imported.status).toBe('playable')
  expect(imported.receipts).toEqual([])
  expect(doc.prototype?.interactions[box.id][0].actions).toEqual([
    { kind: 'play-animation', clipId: 'intro' },
    { kind: 'pause-animation', clipId: 'intro' },
    { kind: 'stop-animation', clipId: 'intro' },
  ])
  doc.animations = []
  const missing = assembleFigPrototype(doc, new Map([['1:2', {
    type: 'RECTANGLE',
    prototypeInteractions: [{
      event: { interactionType: 'ON_CLICK' },
      actions: [{ connectionType: 'OBJECT_ANIMATION', clipId: 'intro', state: 'PLAY' }],
    }],
  }]]), new Map([['1:2', box.id]]))
  expect(missing.status).toBe('unplayable')
  expect(missing.receipts).toHaveLength(1)
})
