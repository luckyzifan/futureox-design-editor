import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { decodeFig, importFig } from './import-fig'
import { export_fig_json } from './generated/design-kernel/design_kernel'
import { blank, node, validateDocument } from './model'
import { assembleFigPrototype } from './fig-prototype'
import { readPrototypeDevicePreset, writePrototypeDevicePreset } from './prototype-presentation'
import { emptySystem } from './design-system'
import { effectivePrototypeInteractions } from './prototype'

const TRANSITIONS = [
  ['none', 'INSTANT_TRANSITION'],
  ['dissolve', 'DISSOLVE'],
  ['slide-left', 'SLIDE_FROM_LEFT'],
  ['slide-right', 'SLIDE_FROM_RIGHT'],
  ['slide-top', 'SLIDE_FROM_TOP'],
  ['slide-bottom', 'SLIDE_FROM_BOTTOM'],
  ['slide-out-left', 'SLIDE_OUT_TO_LEFT'],
  ['slide-out-right', 'SLIDE_OUT_TO_RIGHT'],
  ['slide-out-top', 'SLIDE_OUT_TO_TOP'],
  ['slide-out-bottom', 'SLIDE_OUT_TO_BOTTOM'],
  ['move-in-left', 'MOVE_FROM_RIGHT'],
  ['move-in-right', 'MOVE_FROM_LEFT'],
  ['move-in-top', 'MOVE_FROM_BOTTOM'],
  ['move-in-bottom', 'MOVE_FROM_TOP'],
  ['move-out-left', 'MOVE_OUT_TO_LEFT'],
  ['move-out-right', 'MOVE_OUT_TO_RIGHT'],
  ['move-out-top', 'MOVE_OUT_TO_TOP'],
  ['move-out-bottom', 'MOVE_OUT_TO_BOTTOM'],
  ['push-left', 'PUSH_FROM_RIGHT'],
  ['push-right', 'PUSH_FROM_LEFT'],
  ['push-top', 'PUSH_FROM_BOTTOM'],
  ['push-bottom', 'PUSH_FROM_TOP'],
] as const

const EASINGS = [
  ['ease-in', 'IN_CUBIC'],
  ['ease-out', 'OUT_CUBIC'],
  ['ease-in-out', 'INOUT_CUBIC'],
  ['linear', 'LINEAR'],
  ['spring', 'SPRING'],
  ['gentle-spring', 'GENTLE_SPRING'],
  ['quick-spring', 'SPRING_PRESET_ONE'],
  ['bouncy-spring', 'SPRING_PRESET_TWO'],
  ['slow-spring', 'SPRING_PRESET_THREE'],
] as const

test('#4408 FIG export preserves all directional transition types, spring presets, start point and canvas device', () => {
  const doc = blank('Roundtrip 4408')
  doc.schemaVersion = 38
  const start = node('frame', 0, 0, 393, 852); start.name = 'Start'
  const target = node('frame', 500, 0, 393, 852); target.name = 'Target'
  const go = node('rectangle', 20, 780, 120, 44); go.name = 'Go'
  start.children = [go.id]
  doc.nodes = { [start.id]: start, [target.id]: target, [go.id]: go }
  doc.pages[0].children = [start.id, target.id]
  writePrototypeDevicePreset(doc, start, 'iphone-16-pro')
  let easingIndex = 0
  const actions = TRANSITIONS.map(([style]) => ({
    kind: 'navigate' as const,
    target: target.id,
    transitionStyle: style,
    durationMs: 300,
    ...(style === 'none' ? {} : { easingCurve: EASINGS[easingIndex++ % EASINGS.length][0] }),
  }))
  actions.push({ kind: 'navigate', target: target.id, transitionStyle: 'push-left', durationMs: 300, easingCurve: 'gentle-spring' })
  doc.prototype = {
    flows: [{ id: 'flow-1', name: 'Flow 1', startNode: start.id }],
    interactions: {
      [go.id]: [
        { trigger: 'after-delay', delayMs: 25000, actions: actions.slice(0, 12) },
        { trigger: 'click', actions: actions.slice(12) },
      ],
    },
  }
  validateDocument(doc)
  const bytes = export_fig_json(JSON.stringify(doc))
  const raw = decodeFig(bytes).data.nodeChanges as Array<Record<string, any>>
  const canvas = raw.find(change => change.type === 'CANVAS')!
  expect(canvas.flowStartingPoints).toBeUndefined()
  expect(canvas.prototypeStartNodeID).toBeUndefined()
  expect(canvas.prototypeDevice).toEqual({
    type: 'PRESET',
    size: { x: 402, y: 874 },
    presetIdentifier: 'APPLE_IPHONE_16_PRO',
    rotation: 'NONE',
  })
  const rawStart = raw.find(change => change.type === 'FRAME' && change.name === 'Start')!
  expect(rawStart.prototypeStartingPoint).toEqual({ name: 'Flow 1', description: '', position: '!' })
  const rawGo = raw.find(change => change.name === 'Go')!
  const rawActions = (rawGo.prototypeInteractions ?? [])
    .flatMap((interaction: Record<string, any>) => interaction.actions ?? [])
  expect(rawActions.map((action: Record<string, any>) => action.transitionType)).toEqual(
    actions.map(action => TRANSITIONS.find(([style]) => style === action.transitionStyle)?.[1] ?? 'SMART_ANIMATE'),
  )
  const expectedRawEasings = actions.map(action => EASINGS.find(([curve]) => curve === action.easingCurve)?.[1] ?? 'LINEAR')
  expect(rawActions.map((action: Record<string, any>) => action.easingType)).toEqual(expectedRawEasings)
  expect(new Set(expectedRawEasings)).toEqual(new Set(EASINGS.map(([, rawType]) => rawType)))
  const rawDelayed = (rawGo.prototypeInteractions ?? [])
    .find((interaction: Record<string, any>) => interaction.event?.interactionType === 'AFTER_TIMEOUT')!
  expect(rawDelayed.event.transitionTimeout).toBeCloseTo(25, 9)

  const reopened = importFig(bytes).document
  validateDocument(reopened)
  const reopenedStart = Object.values(reopened.nodes).find(item => item.name === 'Start')!
  const reopenedTarget = Object.values(reopened.nodes).find(item => item.name === 'Target')!
  const reopenedGo = Object.values(reopened.nodes).find(item => item.name === 'Go')!
  expect(reopened.prototype?.flows).toEqual([
    expect.objectContaining({ name: 'Flow 1', startNode: reopenedStart.id }),
  ])
  expect(readPrototypeDevicePreset(reopened, reopenedStart)).toBe('iphone-16-pro')
  const events = reopened.prototype!.interactions[reopenedGo.id]
  const delayed = events.find(event => event.trigger === 'after-delay')!
  expect(delayed.delayMs).toBe(25000)
  expect(delayed.actions.map(action => action.transitionStyle)).toEqual(TRANSITIONS.slice(0, 12).map(([style]) => style))
  expect(delayed.actions.map(action => action.easingCurve)).toEqual(actions.slice(0, 12).map(action => 'easingCurve' in action ? action.easingCurve : undefined))
  const clicked = events.find(event => event.trigger === 'click')!
  expect(clicked.actions.map(action => action.transitionStyle)).toEqual([
    ...TRANSITIONS.slice(12).map(([style]) => style),
    'push-left',
  ])
  expect(clicked.actions.map(action => action.easingCurve)).toEqual(actions.slice(12).map(action => action.easingCurve))
  expect(clicked.actions.every(action => action.target === reopenedTarget.id && action.durationMs === 300)).toBe(true)
})

test('#4408 import maps official directions, spring presets and large after-delay seconds', () => {
  const doc = blank('Import 4408')
  const start = node('frame', 0, 0, 100, 100)
  const target = node('frame', 200, 0, 100, 100)
  const button = node('rectangle', 10, 10, 20, 20)
  start.children = [button.id]
  doc.nodes = { [start.id]: start, [target.id]: target, [button.id]: button }
  doc.pages[0].children = [start.id, target.id]
  const rawTransitions = [
    ['SLIDE_FROM_LEFT', 'slide-left'], ['PUSH_FROM_RIGHT', 'push-left'], ['MOVE_FROM_TOP', 'move-in-bottom'],
    ['SLIDE_OUT_TO_LEFT', 'slide-out-left'], ['MOVE_OUT_TO_BOTTOM', 'move-out-bottom'],
  ]
  const rawEasings = [
    ['GENTLE', 'gentle-spring'], ['QUICK', 'quick-spring'], ['BOUNCY', 'bouncy-spring'], ['SLOW', 'slow-spring'],
    ['GENTLE_SPRING', 'gentle-spring'], ['SPRING_PRESET_ONE', 'quick-spring'], ['SPRING_PRESET_TWO', 'bouncy-spring'],
    ['SPRING_PRESET_THREE', 'slow-spring'],
  ]
  const records = new Map<string, unknown>([
    ['1:2', {
      prototypeInteractions: [
        {
          event: { interactionType: 'AFTER_TIMEOUT', transitionTimeout: 25 },
          actions: rawTransitions.map(([transitionType], index) => ({
            connectionType: 'INTERNAL_NODE',
            navigationType: 'NAVIGATE',
            transitionNodeID: { sessionID: 1, localID: 3 },
            transitionType,
            transitionDuration: 0.3,
            easingType: rawEasings[index % rawEasings.length][0],
          })),
        },
      ],
    }],
  ])
  const imported = assembleFigPrototype(doc, records, new Map([['1:2', start.id], ['1:3', target.id]]))
  expect(imported.status).toBe('playable')
  const event = doc.prototype!.interactions[start.id][0]
  expect(event.delayMs).toBe(25000)
  expect(event.actions.map(action => action.transitionStyle)).toEqual(rawTransitions.map(([, style]) => style))
  expect(event.actions.map(action => action.easingCurve)).toEqual(
    event.actions.map((_, index) => rawEasings[index % rawEasings.length][1]),
  )
})

test('#4408 instance prototypeInteractions overrides are preserved and playable', () => {
  const doc = blank('Instance override')
  doc.schemaVersion = 38
  const master = node('frame', 0, 0, 80, 40); master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  const image = node('rectangle', 0, 0, 40, 40); image.name = 'Card image'
  master.children = [image.id]
  const instance = node('frame', 200, 0, 80, 40); instance.name = 'Card Instance'
  instance.instance = {
    componentId: master.id,
    propertyValues: {},
    overrides: {
      $root: { prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [] }] },
      [image.id]: { prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [] }] },
    },
  }
  const overlay = node('frame', 400, 0, 120, 80); overlay.name = 'Overlay A'
  const page = node('rectangle', 0, 0, 20, 20)
  overlay.children = [page.id]
  doc.nodes = { [master.id]: master, [image.id]: image, [instance.id]: instance, [overlay.id]: overlay, [page.id]: page }
  doc.pages[0].children = [master.id, instance.id, overlay.id]
  const rawOverride = {
    guidPath: { guids: [{ sessionID: 14, localID: 9 }] },
    prototypeInteractions: [{
      event: { interactionType: 'ON_CLICK' },
      actions: [{
        connectionType: 'INTERNAL_NODE',
        navigationType: 'OVERLAY',
        transitionNodeID: { sessionID: 19, localID: 83 },
        transitionType: 'DISSOLVE',
        transitionDuration: 0.3,
      }],
    }],
  }
  // Import-fig-components preserves the raw override; fig-prototype normalizes it.
  doc.nodes[instance.id].instance!.overrides[image.id] = { prototypeInteractions: rawOverride.prototypeInteractions }
  doc.nodes[instance.id].instance!.overrides.$root = {
    prototypeInteractions: [{ isDeleted: true, event: { interactionType: 'ON_CLICK' }, actions: [] }],
  }
  const result = assembleFigPrototype(doc, new Map(), new Map([
    ['1:2', master.id], ['1:3', image.id], ['1:4', instance.id], ['1:5', overlay.id], ['19:83', overlay.id],
  ]))
  expect(result.notes).toEqual([])
  expect(doc.nodes[instance.id].instance!.overrides.$root.prototypeInteractions).toEqual([])
  expect(doc.nodes[instance.id].instance!.overrides[image.id].prototypeInteractions).toEqual([
    { trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id, transitionStyle: 'dissolve', durationMs: 300 }] },
  ])
  const materialized = {
    ...instance,
    id: 'materialized-image',
    instance: undefined,
    instanceOrigin: { owner: instance.id, key: image.id, source: image.id },
  }
  doc.nodes[materialized.id] = materialized as typeof image
  expect(effectivePrototypeInteractions(doc, materialized.id)).toEqual([
    { trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id, transitionStyle: 'dissolve', durationMs: 300 }] },
  ])
  expect(effectivePrototypeInteractions(doc, instance.id)).toEqual([])
})



test('#4408 official prototyping.fig imports canvas prototypeDevice onto its page frames', () => {
  const fixture = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig', import.meta.url)))
  const imported = importFig(fixture).document
  const page = imported.pages.find(item => item.name === 'Scrolling')!
  const frame = imported.nodes[page.children[0]]
  expect(readPrototypeDevicePreset(imported, frame)).toBe('iphone-16-pro')
  expect(imported.designSystem?.sketchContainers?.figCanvasPrototypeDevices).toMatchObject({
    [page.id]: {
      type: 'PRESET',
      size: { x: 393, y: 852 },
      presetIdentifier: 'APPLE_IPHONE_14_PRO_SPACEBLACK',
      rotation: 'NONE',
    },
  })
  expect(imported.prototype?.flows?.some(flow => flow.name === 'Flow 1')).toBe(true)
  const bytes = export_fig_json(JSON.stringify(imported))
  const raw = decodeFig(bytes).data.nodeChanges as Array<Record<string, any>>
  expect(raw.filter(change => change.type === 'CANVAS' && change.prototypeDevice).length).toBe(2)
  expect(raw.some(change => change.type === 'CANVAS' && change.flowStartingPoints)).toBe(false)
  expect(raw.some(change => change.type === 'FRAME' && change.prototypeStartingPoint?.name === 'Flow 1')).toBe(true)
  const reopened = importFig(bytes).document
  expect(reopened.prototype?.flows?.some(flow => flow.name === 'Flow 1')).toBe(true)
  const reopenedFrame = Object.values(reopened.nodes).find(item => item.name === 'Frame 1')!
  expect(readPrototypeDevicePreset(reopened, reopenedFrame)).toBe('iphone-16-pro')
})


test('#4408 real instance prototypeInteractions overrides survive import without losing the raw entry', () => {
  const fixture = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping_swaps_and_instances.fig', import.meta.url)))
  const imported = importFig(fixture)
  const instances = Object.values(imported.document.nodes).filter(node => node.name === 'Card' && node.instance && !node.instanceOrigin)
  expect(instances).toHaveLength(3)
  const deletedRoot = instances.find(node => node.instance!.overrides.$root)
  expect(deletedRoot?.instance!.overrides.$root.prototypeInteractions).toEqual([])
  const childOverride = instances.flatMap(node => Object.entries(node.instance!.overrides))
    .find(([path, fields]) => path !== '$root' && Array.isArray(fields.prototypeInteractions))
  expect(childOverride?.[1].prototypeInteractions).toEqual([
    expect.objectContaining({ trigger: 'click', actions: [expect.objectContaining({ kind: 'overlay' })] }),
  ])
  expect(imported.warnings.some(warning => warning.includes('prototypeInteractions'))).toBe(false)
})


test('#4408 preserved raw canvas prototypeDevice metadata is exported verbatim', () => {
  const doc = blank('Raw device')
  doc.schemaVersion = 12
  const frame = node('frame', 0, 0, 393, 852)
  doc.nodes = { [frame.id]: frame }
  doc.pages[0].children = [frame.id]
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = {
    figCanvasPrototypeDevices: {
      [doc.pages[0].id]: {
        type: 'PRESET',
        size: { x: 393, y: 852 },
        presetIdentifier: 'APPLE_IPHONE_14_PRO_SPACEBLACK',
        rotation: 'NONE',
      },
    },
  }
  const bytes = export_fig_json(JSON.stringify(doc))
  const raw = decodeFig(bytes).data.nodeChanges as Array<Record<string, any>>
  const canvas = raw.find(change => change.type === 'CANVAS')!
  expect(canvas.prototypeDevice).toEqual({
    type: 'PRESET',
    size: { x: 393, y: 852 },
    presetIdentifier: 'APPLE_IPHONE_14_PRO_SPACEBLACK',
    rotation: 'NONE',
  })
})
