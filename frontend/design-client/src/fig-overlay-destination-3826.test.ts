import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { decodeFig, importFig } from './import-fig'
import { figOverlayFrameSettings, readFigOverlayFields, resolveFigOverlayPosition } from './fig-overlay-settings'
import { blank, node, type DesignDocument } from './model'
import { initialPrototype, overlayBackdropPaint, prototypeEvent } from './prototype'
import { writeOverlayBackdropConfig } from './prototype-presentation'
import { export_fig_json, export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'

const fixture = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig',
  import.meta.url,
)))

function play(doc: DesignDocument, name: string) {
  const nodes = Object.values(doc.nodes)
  const source = nodes.find(n => n.name === name)!
  const start = nodes.find(n => n.kind === 'frame' && n.children.includes(source.id))!
  const state = prototypeEvent(doc, initialPrototype(doc, start.id), source.id, 'click')
  return { state, target: doc.nodes[state.overlays[0]]!, position: state.overlayPositions?.[0] }
}
const cases = [
  ['top left', 'top-left'], ['top center', 'top-center'], ['top right', 'top-right'],
  ['bottom left', 'bottom-left'], ['bottom center', 'bottom-center'], ['bottom right', 'bottom-right'],
  ['in section', 'top-center'],
] as const

describe('authored destination settings from real FIG', () => {
  test.each(cases)('restores Open %s, not the centered fallback', (button, expectedOrigin) => {
    const doc = importFig(fixture).document
    const { position, target } = play(doc, `Open ${button}`)
    expect(target.name).toMatch(/^Overlay /)
    expect(position).toMatchObject({ origin: expectedOrigin, padding: 0, closeOnOutsideClick: true })
    expect(overlayBackdropPaint(position)).toBe('transparent')
  })

  test('keeps manual per-connection offsets and a centered no-tint control', () => {
    const doc = importFig(fixture).document
    expect(play(doc, 'Open centered').position?.origin ?? 'center').toBe('center')
    expect(overlayBackdropPaint(play(doc, 'Open centered').position)).toBe('transparent')
    expect(play(doc, 'Open manual above').position).toMatchObject({ origin: 'manual', x: -80, y: -100 })
    expect(play(doc, 'Open manual below').position).toMatchObject({ origin: 'manual', x: 0, y: 40 })
  })

  test('renders real 40% scrim and keeps it through FIG and Sketch cold reads', () => {
    const doc = importFig(fixture).document
    const check = (file: DesignDocument) => {
      expect(play(file, 'Open bottom right').position?.origin).toBe('bottom-right')
      const opened = play(file, 'Open dismissable')
      expect(opened.position).toMatchObject({ origin: 'center', backgroundColor: '#000000', closeOnOutsideClick: true })
      expect(overlayBackdropPaint(opened.position)).toBe('rgba(0, 0, 0, 0.4)')
      expect(play(file, 'Open manual below').position).toMatchObject({ origin: 'manual', x: 0, y: 40 })
    }
    check(doc)
    const fig = export_fig_json(JSON.stringify(doc))
    const raw = decodeFig(fig).data.nodeChanges.find((n: { name?: string }) => n.name === 'Overlay bottom right')
    expect(raw?.overlayPositionType).toBe('BOTTOM_RIGHT')
    expect(raw?.overlayBackgroundInteraction).toBe('CLOSE_ON_CLICK_OUTSIDE')
    check(importFig(fig).document)
    check(parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document)
  })
})

test('swap retains the active overlay settings; explicit manual overrides destination preset', () => {
  const doc = blank()
  const base = node('frame', 0, 0, 393, 852)
  const first = node('frame', 410, 0, 160, 100)
  const second = node('frame', 650, 0, 160, 100)
  const button = node('rectangle', 415, 5, 20, 20)
  first.children = [button.id]
  for (const n of [base, first, second, button]) doc.nodes[n.id] = n
  doc.pages[0].children = [base.id, first.id, second.id]
  first.bindings = { [figOverlayFrameSettings]: JSON.stringify({
    overlayPositionType: 'BOTTOM_RIGHT', overlayBackgroundInteraction: 'NONE',
    overlayBackgroundAppearance: { backgroundType: 'SOLID_COLOR', backgroundColor: { r: 0.2, g: 0.4, b: 0.6, a: 0.25 } },
  }) }
  second.bindings = { [figOverlayFrameSettings]: JSON.stringify({ overlayPositionType: 'TOP_LEFT', overlayBackgroundInteraction: 'CLOSE_ON_CLICK_OUTSIDE' }) }
  const authored = { origin: 'manual', x: -8, y: 11, padding: 0, background: true, backgroundColor: '#aabbcc',
    backgroundOpacity: 0.75, closeOnOutsideClick: true } as const
  expect(resolveFigOverlayPosition(doc, first.id, authored)).toEqual(authored)
  const opened = prototypeEvent(doc, initialPrototype(doc, base.id), base.id, 'click',
    { trigger: 'click', actions: [{ kind: 'overlay', target: first.id }] })
  const swapped = prototypeEvent(doc, opened, button.id, 'click',
    { trigger: 'click', actions: [{ kind: 'swap-overlay', target: second.id }] })
  expect(swapped.overlays).toEqual([second.id])
  expect(swapped.overlayPositions?.[0]).toMatchObject({ origin: 'bottom-right', backgroundColor: '#336699', backgroundOpacity: 0.25, closeOnOutsideClick: false })
  expect(swapped.history).toEqual(opened.history)
  writeOverlayBackdropConfig(doc, first, { color: '#00ff00', opacity: 0.5, closeOnOutsideClick: true })
  expect(resolveFigOverlayPosition(doc, first.id, undefined)).toMatchObject({
    origin: 'bottom-right', backgroundColor: '#00ff00', backgroundOpacity: 0.5, closeOnOutsideClick: true,
  })
})

test('unknown settings or malformed backdrops do not change prior defaults', () => {
  expect(readFigOverlayFields({
    overlayPositionType: 'toString', overlayBackgroundInteraction: 'UNKNOWN',
    overlayBackgroundAppearance: { backgroundType: 'SOLID_COLOR', backgroundColor: { r: 0, g: 0, b: 0, a: 2 } },
  })).toBeUndefined()
})
