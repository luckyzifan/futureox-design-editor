import { expect, test } from 'vitest'
import { export_fig_relaxed_report_json, export_fig_report_json } from './generated/design-kernel/design_kernel'
import { resolveFigOverlayPosition } from './fig-overlay-settings'
import { importFig } from './import-fig'
import { variableValue } from './design-system'
import { blank, defaultTextStyle, node, paint, stroke, validateDocument, type DesignDocument, type Paint } from './model'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function roundtrip(doc: DesignDocument) {
  const [bytes, , notes] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[]]
  expect(notes.filter(note => note !== 'text-fixed-width-without-wrap-not-expressible-in-fig')).toEqual([])
  const imported = importFig(bytes)
  validateDocument(imported.document)
  return imported.document
}

test('#4403/#4405 Rust WASM export roundtrips schema fields, variables, styles, page modes, emoji runs', () => {
  const doc = blank('Roundtrip')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 160, 100)
  frame.name = 'Ready'
  frame.devStatus = 'ready'
  frame.fills = [paint('#ffffff')]
  const dest = node('frame', 200, 0, 160, 100)
  dest.name = 'Dest'
  const blend = node('rectangle', 0, 120, 40, 40)
  blend.name = 'PlusLighter'
  blend.blend = 'plus-lighter'
  const plusDarker = node('rectangle', 50, 120, 40, 40)
  plusDarker.name = 'PlusDarker'
  plusDarker.blend = 'plus-darker'
  const filtered = node('rectangle', 100, 120, 40, 40)
  filtered.name = 'Filtered'
  filtered.fills = [{ ...paint('#ffffff', 'image'), image: PNG, fit: 'cover', adjust: {
    exposure: 0.1, contrast: 0.2, temperature: 0.05, tint: -0.05, highlights: 0.1, shadows: -0.1, color: 0.2,
    highlightShadowThreshold: 0.5, detail: 0.3, vignette: 0.4, brightness: -0.2,
  } }]
  const marker = node('vector', 150, 120, 80, 40)
  marker.name = 'Markers'
  marker.fills = []
  marker.network = { vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 80, y: 40 }], edges: [{ id: 'e', from: 'v0', to: 'v1' }], fillRule: 'nonzero' }
  marker.strokes = [{ ...stroke('#111111', 2), cap: 'butt', startMarker: 'square', endMarker: 'bar' }]
  const emoji = node('text', 0, 180, 120, 30)
  emoji.name = 'Emoji'
  emoji.text = '😀A'
  emoji.fontSize = 16
  emoji.textRuns = [{ start: 2, end: 3 }]
  const base = node('rectangle', 0, 220, 40, 40)
  base.name = 'Base width'
  const opNode = node('rectangle', 50, 220, 40, 40)
  opNode.name = 'Opacity alias'
  const styleRect = node('rectangle', 100, 220, 40, 40)
  styleRect.name = 'Style user'
  const heading = node('text', 0, 280, 120, 40)
  heading.name = 'Title'
  heading.text = 'Title'
  heading.fontSize = 16
  heading.styleRefs = { textStyle: 'heading-style' }
  doc.nodes = Object.fromEntries([frame, dest, blend, plusDarker, filtered, marker, emoji, base, opNode, styleRect, heading].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id, dest.id, blend.id, plusDarker.id, filtered.id, marker.id, emoji.id, base.id, opNode.id, styleRect.id, heading.id]
  doc.pages[0].variableModes = { theme: 'Dark' }
  doc.designSystem = {
    collections: { theme: { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' } },
    variables: {
      base: { name: 'Base', collection: 'theme', kind: 'number', values: { Light: 0.5, Dark: 0.8 } },
      opAlias: { name: 'Opacity alias', collection: 'theme', kind: 'number', values: { Light: { alias: 'base' }, Dark: { alias: 'base' } } },
      styleOp: { name: 'Style opacity', collection: 'theme', kind: 'number', values: { Light: 0.5, Dark: 0.2 } },
      accent: { name: 'Accent', collection: 'theme', kind: 'color', values: { Light: '#0000ff', Dark: '#ff0000' } },
      dur: { name: 'Duration', collection: 'theme', kind: 'timing', values: { Light: 300, Dark: 500 } },
      ease: { name: 'Curve', collection: 'theme', kind: 'easing', values: { Light: 'cubic-bezier(0.5, 0, 0.5, 1)', Dark: 'linear' } },
    },
    activeModes: { theme: 'Light' },
    styles: {
      fade: { name: 'Fade fill', kind: 'paint', value: [paint('#ff0000')], bindings: { 'fills.0.opacity': 'styleOp' } },
      'heading-style': { name: 'Heading 32', kind: 'text', value: { ...defaultTextStyle(), weight: 700, italic: true, fontSize: 32 }, bindings: { opacity: 'styleOp' } },
    },
    libraries: {},
  }
  base.bindings = { width: 'base' }
  opNode.bindings = { opacity: 'opAlias' }
  styleRect.styleRefs = { fills: 'fade' }
  emoji.bindings = { 'textRuns.0.color': 'accent' }
  doc.prototype = {
    startNode: frame.id,
    interactions: {
      [frame.id]: [{
        trigger: 'key', key: 'Enter', delayMs: 0,
        actions: [{ kind: 'navigate', target: dest.id, durationMs: 300, easingCurve: 'cubic-bezier(0.42, 0, 0.58, 1)' }],
      }],
    },
  }
  validateDocument(doc)
  const reopened = roundtrip(doc)
  const byName = (name: string) => Object.values(reopened.nodes).find(n => n.name === name)!
  expect(byName('Ready').devStatus).toBe('ready')
  expect(byName('PlusLighter').blend).toBe('plus-lighter')
  expect(byName('PlusDarker').blend).toBe('plus-darker')
  expect(byName('Markers').strokes[0]).toMatchObject({ startMarker: 'square', endMarker: 'bar' })
  expect(byName('Filtered').fills[0].adjust).toMatchObject({ detail: expect.closeTo(0.3, 5), vignette: expect.closeTo(0.4, 5), brightness: expect.closeTo(-0.2, 5) })
  const sys = reopened.designSystem!
  const varByName = (name: string) => Object.entries(sys.variables).find(([, v]) => v.name === name)!
  const [baseId, baseVar] = varByName('Base')
  expect(baseVar.values).toEqual({ Light: 0.5, Dark: expect.closeTo(0.8, 5) })
  const [, aliasVar] = varByName('Opacity alias')
  expect(aliasVar.values).toEqual({ Light: { alias: baseId }, Dark: { alias: baseId } })
  const [, styleOp] = varByName('Style opacity')
  expect(styleOp.values).toEqual({ Light: 0.5, Dark: expect.closeTo(0.2, 5) })
  expect(varByName('Duration')[1]).toMatchObject({ kind: 'timing', values: { Light: 300, Dark: 500 } })
  expect(varByName('Curve')[1]).toMatchObject({ kind: 'easing', values: { Light: 'cubic-bezier(0.5, 0, 0.5, 1)', Dark: 'linear' } })
  expect(Object.values(reopened.pages[0].variableModes || {})).toEqual(['Dark'])
  expect(byName('Base width').bindings?.width).toBe(baseId)
  const opacityBinding = byName('Opacity alias').bindings?.opacity
  expect(opacityBinding && sys.variables[opacityBinding]).toBeDefined()
  expect(variableValue(sys, opacityBinding!, { ...sys.activeModes, ...Object.fromEntries(Object.entries(reopened.pages[0].variableModes || {})) })).toBeCloseTo(0.8, 6)
  const styleOpacityBinding = Object.values(sys.styles).find(s => s.name === 'Fade fill')?.bindings?.['fills.0.opacity']
  expect(styleOpacityBinding).toBeDefined()
  expect(variableValue(sys, styleOpacityBinding!, { ...sys.activeModes })).toBeCloseTo(0.5, 6)
  const headingStyle = Object.values(sys.styles).find(s => s.name === 'Heading 32')!
  expect(headingStyle.value).toMatchObject({ fontSize: 32, italic: true, weight: 700 })
  expect(headingStyle.bindings?.opacity).toBeDefined()
  const emojiNode = byName('Emoji')
  expect(emojiNode.textRuns?.[0]).toMatchObject({ start: 2, end: 3 })
  expect(emojiNode.bindings?.['textRuns.0.color']).toBe(varByName('Accent')[0])
  const interactionKey = Object.keys(reopened.prototype?.interactions || {})[0]!
  const action = reopened.prototype!.interactions[interactionKey][0]
  expect(action.trigger).toBe('key')
  expect(action.key).toBe('Enter')
  expect(action.actions[0].easingCurve).toBe('cubic-bezier(0.42, 0, 0.58, 1)')
})

test('#4404 Rust WASM relaxed export downgrades imported features with notes', () => {
  const doc = blank('Relaxed')
  doc.schemaVersion = 39
  const text = node('text', 0, 0, 100, 30)
  text.name = 'Path text'
  text.text = 'Hello'
  text.textPath = { network: { vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }], edges: [{ id: 'e', from: 'a', to: 'b' }], fillRule: 'nonzero' }, offset: 0, normal: 0, reverse: false }
  const repeated = node('rectangle', 0, 50, 20, 20)
  repeated.name = 'Repeated'
  repeated.repeat = { count: 2, translation: { x: 10, y: 0 }, pivot: { x: 0, y: 0 }, rotation: 0, scale: { x: 1, y: 1 } }
  const sticky = node('frame', 0, 100, 80, 60)
  sticky.name = 'Sticky'
  sticky.text = 'Note'
  sticky.board = { kind: 'sticky' }
  const button = node('frame', 100, 100, 80, 40)
  button.name = 'Open'
  const dest = node('frame', 200, 100, 120, 80)
  dest.name = 'Overlay'
  doc.nodes = Object.fromEntries([text, repeated, sticky, button, dest].map(n => [n.id, n]))
  doc.pages[0].children = [text.id, repeated.id, sticky.id, button.id, dest.id]
  doc.prototype = {
    interactions: {
      [button.id]: [{ trigger: 'click', delayMs: 0, actions: [{
        kind: 'overlay', target: dest.id, durationMs: 200, easingCurve: 'gentle-spring',
        overlayPosition: { origin: 'center', padding: 24, background: true, closeOnOutsideClick: true },
      }] }],
    },
  }
  validateDocument(doc)
  expect(() => export_fig_report_json(JSON.stringify(doc), undefined, undefined)).toThrow(/path text|repeat|whiteboard|overlay|prototype/)
  const [bytes, , , discarded] = export_fig_relaxed_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[], string[]]
  expect(discarded).toEqual(expect.arrayContaining(['discarded-repeat', 'discarded-whiteboard']))
  expect(discarded).not.toContain('discarded-text-path')
  expect(discarded).not.toContain('discarded-vector-brush')
  expect(discarded).not.toContain('discarded-overlay-settings')
  const reopened = importFig(bytes)
  validateDocument(reopened.document)
  const byName = (name: string) => Object.values(reopened.document.nodes).find(n => n.name === name)!
  expect(byName('Path text').textPath).toBeDefined()
  expect(byName('Path text').textPath?.normal).toBe(0)
  expect(byName('Repeated').repeat).toBeUndefined()
  expect(Object.values(reopened.document.nodes).some(node => node.name === 'Sticky' || node.board)).toBe(false)
  const overlayAction = Object.values(reopened.document.prototype?.interactions || {}).flat()[0].actions[0]
  expect(overlayAction.kind).toBe('overlay')
  const resolvedOverlay = resolveFigOverlayPosition(reopened.document, overlayAction.target!, overlayAction.overlayPosition)
  expect(resolvedOverlay?.origin).toBe('center')
  expect(resolvedOverlay?.closeOnOutsideClick).toBe(true)
})
