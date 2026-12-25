import { expect, test } from 'vitest'
import { defaultColorSettings } from './color'
import { emptySystem } from './design-system'
import { assembleFigPrototype } from './fig-prototype'
import { setupFigRetention } from './import-fig-retention'
import { importFigTextLists, importFigTextRuns } from './import-fig-text'
import { blank, defaultTextStyle, effect, node, validateDocument } from './model'

test('#6622 TS importFigTextLists preserves list metadata when paragraph style overrides exist', () => {
  const textNode = node('text', 0, 0, 240, 140)
  textNode.text = 'Bullet\nOrdered\nPlain'
  textNode.fontSize = 16
  textNode.textStyle = { ...defaultTextStyle(), align: 'start' }
  const record = {
    textData: {
      characters: textNode.text,
      characterStyleIDs: [
        1, 1, 1, 1, 1, 1, 1, // "Bullet\n"
        2, 2, 2, 2, 2, 2, 2, 2, // "Ordered\n"
        2, 2, 2, 2, 2, // "Plain" (intentionally shares styleID 2 with Ordered to test tail split!)
      ],
      styleOverrideTable: [
        { styleID: 1, paragraphSpacing: 6, paragraphIndent: 10, textAlignHorizontal: 'CENTER' },
        { styleID: 2, paragraphSpacing: 8, textAlignHorizontal: 'RIGHT' },
      ],
      lines: [
        { lineType: 'UNORDERED_LIST', indentationLevel: 1 },
        { lineType: 'ORDERED_LIST', indentationLevel: 1, listStartOffset: 5, isFirstLineOfList: true },
        { lineType: 'PLAIN', indentationLevel: 0 },
      ],
    },
  }
  const warnings = { add() {} }
  importFigTextRuns(textNode, record, warnings)
  importFigTextLists(textNode, record, warnings)
  expect(textNode.textRuns).toHaveLength(3)
  expect(textNode.textRuns?.[0].paragraph).toMatchObject({
    spacing: 6,
    indent: 10,
    align: 'center',
    list: 'bullet',
    listLevel: 1,
  })
  expect(textNode.textRuns?.[1].paragraph).toMatchObject({
    spacing: 8,
    align: 'end',
    list: 'ordered',
    listLevel: 1,
    listStartOffset: 5,
    isFirstLineOfList: true,
  })
  expect(textNode.textRuns?.[2].paragraph).toMatchObject({
    spacing: 8,
    align: 'end',
  })
  expect(textNode.textRuns?.[2].paragraph?.list).toBeUndefined()
})

test('#6622 TS retention restores glass material and tintColor from futureox_node_properties', () => {
  const { applyFigRetention } = setupFigRetention({
    futureox_node_properties: {
      '1:2': {
        glassEffects: {
          '0': { material: 'tinted', tintColor: '#88ccff' },
          '1': { material: 'clear' },
        },
      },
    },
  }, true)
  const frame = node('frame', 0, 0, 120, 80)
  frame.effects = [
    { ...effect('glass'), glass: { depth: 10, refraction: 0.5, dispersion: 0.2, lightAngle: 45, lightIntensity: 0.6 } },
    { ...effect('glass'), glass: { depth: 8, refraction: 0.3, dispersion: 0.1, lightAngle: 30, lightIntensity: 0.5 } },
  ]
  applyFigRetention(frame, { guid: { sessionID: 1, localID: 2 } })
  expect(frame.effects[0].glass?.material).toBe('tinted')
  expect(frame.effects[0].glass?.tintColor).toBe('#88ccff')
  expect(frame.effects[1].glass?.material).toBe('clear')
  expect(frame.effects[1].glass?.tintColor).toBeUndefined()
})

test('#6622 #6667 #6847 TS assembleFigPrototype preserves flow description, overlay dissolve/backdrop, springs, variables, mediaHitTimeMs, and Display P3 color', () => {
  const doc = blank('Proto TS')
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
  doc.designSystem = {
    ...emptySystem(),
    collections: { col: { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' } },
    variables: {
      'v-color': { name: 'Brand', collection: 'col', kind: 'color', values: { Default: 'color(display-p3 1 0 0 / 1)' } },
      'v-timing': { name: 'Dur', collection: 'col', kind: 'timing', values: { Default: 300 } },
      'v-easing': { name: 'Ease', collection: 'col', kind: 'easing', values: { Default: 'ease-out' } },
    },
  }
  const start = node('frame', 0, 0, 320, 240); start.name = 'Start'
  const overlay = node('frame', 400, 0, 160, 100); overlay.name = 'Overlay'
  doc.nodes = { [start.id]: start, [overlay.id]: overlay }
  doc.pages[0].children = [start.id, overlay.id]

  const records = new Map<string, unknown>([
    ['1:2', {
      type: 'FRAME',
      prototypeStartingPoint: { name: 'Checkout', description: 'Step-by-step checkout flow', position: '!' },
      prototypeInteractions: [
        {
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'INTERNAL_NODE',
              navigationType: 'OVERLAY',
              transitionNodeID: { sessionID: 1, localID: 3 },
              transitionType: 'DISSOLVE',
              transitionDuration: 0.3,
              easingType: 'CUSTOM_SPRING',
              easingFunction: [2.5, 450, 14, 0],
              overlayRelativePosition: { x: 24, y: 48 },
              transitionDurationVar: { dataType: 'ALIAS', value: { alias: 'v-timing' } },
              transitionEasingVar: { dataType: 'ALIAS', value: { alias: 'v-easing' } },
            },
            {
              connectionType: 'SET_VARIABLE',
              targetVariable: 'v-color',
              targetVariableData: { dataType: 'COLOR', value: { colorValue: { r: 0, g: 1, b: 0, a: 0.8 } } },
            },
            {
              connectionType: 'SET_VARIABLE',
              targetVariable: 'v-timing',
              targetVariableData: { dataType: 'TIMING', value: { floatValue: 0.45 } },
            },
            {
              connectionType: 'SET_VARIABLE',
              targetVariable: 'v-easing',
              targetVariableData: { dataType: 'EASING', value: { easingValue: { easingType: 'INOUT_CUBIC' } } },
            },
            {
              connectionType: 'CONDITIONAL',
              conditionalActions: [{
                condition: {
                  dataType: 'EXPRESSION',
                  value: {
                    expressionValue: {
                      expressionFunction: 'EQUALS',
                      expressionArguments: [
                        { dataType: 'ALIAS', value: { alias: 'v-color' } },
                        { dataType: 'STRING', value: { textValue: 'color(display-p3 1 0 0 / 1)' } },
                      ],
                    },
                  },
                },
                actions: [{ connectionType: 'BACK' }],
              }],
            },
          ],
        },
        {
          event: { interactionType: 'ON_MEDIA_HIT', mediaHitTime: 4.25 },
          actions: [{ connectionType: 'BACK' }],
        },
      ],
    }],
    ['1:3', {
      type: 'FRAME',
      overlayPositionType: 'MANUAL',
      overlayBackgroundInteraction: 'CLOSE_ON_CLICK_OUTSIDE',
      overlayBackgroundAppearance: { backgroundType: 'NONE' },
    }],
  ])

  const ids = new Map([['1:2', start.id], ['1:3', overlay.id]])
  const imported = assembleFigPrototype(doc, records, ids)
  expect(imported.status).toBe('playable')
  expect(imported.receipts).toEqual([])
  expect(imported.schemaFloor).toBeGreaterThanOrEqual(39)
  doc.schemaVersion = imported.schemaFloor as typeof doc.schemaVersion
  validateDocument(doc)

  expect(doc.prototype?.flows?.[0]).toMatchObject({
    name: 'Checkout',
    startNode: start.id,
    description: 'Step-by-step checkout flow',
  })
  const clickActions = doc.prototype!.interactions[start.id][0].actions
  expect(clickActions[0]).toMatchObject({
    kind: 'overlay',
    target: overlay.id,
    transitionStyle: 'dissolve',
    durationMs: 300,
    easingCurve: 'custom-spring',
    springPreset: 'custom',
    springParams: { mass: 2.5, stiffness: 450, damping: 14 },
    transitionDurationVar: 'v-timing',
    transitionEasingVar: 'v-easing',
    overlayPosition: {
      origin: 'manual',
      x: 24,
      y: 48,
      padding: 0,
      background: false,
      closeOnOutsideClick: true,
    },
  })
  expect(clickActions[1].value).toBe('color(display-p3 0 1 0 / 0.8)')
  expect(clickActions[2].value).toBe(450)
  expect(clickActions[3].value).toBe('ease-in-out')
  expect(clickActions[4].kind).toBe('if')

  const mediaHit = doc.prototype!.interactions[start.id][1]
  expect(mediaHit.trigger).toBe('on-media-hit')
  expect(mediaHit.mediaHitTimeMs).toBe(4250)
})
