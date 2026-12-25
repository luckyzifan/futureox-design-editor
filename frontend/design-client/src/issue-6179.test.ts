import { expect, test } from 'vitest'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { initialPrototype, prototypeEase, prototypeEvent, type PrototypeAction } from './prototype'
import { parseFigmaHyperlink } from './plugins/rich-host/text-segments'
import { validateTextLinkUrl } from './TextLinkDialog'
import { normalizeSafePrototypeUrl, validTextLinkUrl } from './safe-url'
import { animatePrototypeScroll } from './prototype-scroll'
import { sampleEasing } from './animation'
import { sampleEasingValue, samplePathTrim } from './motion-tracks'

function colorFixture(actions: PrototypeAction[]) {
  const doc = blank()
  const frame = node('frame')
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.schemaVersion = 15
  const system = emptySystem()
  doc.designSystem = system
  system.collections.c = { name: 'C', modes: ['m'], defaultMode: 'm' }
  system.variables.bg = { name: 'bg', collection: 'c', kind: 'color', values: { m: '#ff0000' } }
  system.variables.colorString = { name: 'colorString', collection: 'c', kind: 'string', values: { m: '#00ff00' } }
  doc.prototype = { startNode: frame.id, interactions: { [frame.id]: [{ trigger: 'click', actions }] } }
  return { doc, frame, system }
}

test('#6179 color variable string expression validates at admission and runtime without corrupting state', () => {
  const invalidLiteral = colorFixture([{
    kind: 'set-variable', target: 'bg', expression: { kind: 'literal', value: 'not-a-valid-color' },
  }])
  expect(() => validateDocument(invalidLiteral.doc)).toThrow()

  const invalidRuntime = colorFixture([{
    kind: 'set-variable', target: 'bg', expression: { kind: 'variable', id: 'colorString' },
  }])
  invalidRuntime.system.variables.colorString.values.m = 'not-a-valid-color'
  const state = initialPrototype(invalidRuntime.doc)
  expect(() => prototypeEvent(invalidRuntime.doc, state, invalidRuntime.frame.id, 'click')).toThrow('原型变量值类型不匹配')
  expect(state.values).toEqual({})

  const validRuntime = colorFixture([{
    kind: 'set-variable', target: 'bg', expression: { kind: 'variable', id: 'colorString' },
  }])
  expect(prototypeEvent(validRuntime.doc, initialPrototype(validRuntime.doc), validRuntime.frame.id, 'click').values.bg).toBe('#00ff00')
})

test('#6179 text link validation shares the safe normalized URL policy across UI, plugin and document model', () => {
  expect(validateTextLinkUrl('HTTPS://example.com/Case')).toEqual({ ok: true, url: 'https://example.com/Case' })
  expect(validateTextLinkUrl('mailto:team@example.com')).toEqual({ ok: true, url: 'mailto:team@example.com' })
  expect(validateTextLinkUrl('')).toEqual({ ok: true, url: undefined })
  expect(parseFigmaHyperlink({ type: 'URL', value: 'HTTPS://example.com/Case' })).toBe('https://example.com/Case')
  expect(parseFigmaHyperlink(null)).toBeUndefined()

  for (const bad of [
    'https://example.com\nfoo',
    'https://user:pass@evil.com',
    'https://example.com/\u202Efdp.exe',
    'https://127.1',
    'javascript:alert(1)',
    `https://example.com/${'a'.repeat(2049)}`,
  ]) {
    expect(validateTextLinkUrl(bad), bad).toEqual({ ok: false })
    expect(normalizeSafePrototypeUrl(bad), bad).toBeUndefined()
    expect(() => parseFigmaHyperlink({ type: 'URL', value: bad }), bad).toThrow()
  }

  expect(validTextLinkUrl('https://example.com/docs')).toBe(true)
  expect(validTextLinkUrl('HTTPS://example.com/docs')).toBe(false)
  expect(validTextLinkUrl('https://example.com/docs\n')).toBe(false)
  expect(validTextLinkUrl('https://user:pass@evil.com')).toBe(false)
  expect(validTextLinkUrl('https://example.com/\u202Efdp.exe')).toBe(false)

  const doc = blank()
  doc.schemaVersion = 40
  const text = node('text')
  text.text = 'Link'
  text.textRuns = [{ start: 0, end: 4, link: 'https://example.com/docs' }]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  expect(() => validateDocument(doc)).not.toThrow()
  for (const badLink of ['https://user:pass@evil.com', 'https://example.com/\u202Efdp.exe', 'https://example.com\nfoo', 'HTTPS://example.com']) {
    const invalid = structuredClone(doc) as DesignDocument
    invalid.nodes[text.id].textRuns = [{ start: 0, end: 4, link: badLink }]
    expect(() => validateDocument(invalid), badLink).toThrow()
  }
})

test('#6179 non-spring easing ignores stale spring params and NaN progress stays finite', () => {
  const stale = { mass: 1, stiffness: 600, damping: 15 }
  expect(prototypeEase('ease-out', 0.5, stale)).toBeCloseTo(prototypeEase('ease-out', 0.5), 10)
  expect(prototypeEase('ease-out', NaN)).toBe(0)
  expect(prototypeEase('spring', NaN)).toBe(0)
  expect(prototypeEase('ease-in-out', NaN)).toBe(0)
  expect(prototypeEase('custom-spring', 0.5, stale)).not.toBeCloseTo(prototypeEase('custom-spring', 0.5), 4)
})

test('#6179 scroll-to animation forwards custom spring params', () => {
  let next: FrameRequestCallback = () => {}
  const clock = { now: () => 100, request: (callback: FrameRequestCallback) => { next = callback; return 1 }, cancel: () => {} }
  const element = {
    scrollLeft: 0, scrollTop: 0, scrollWidth: 600, scrollHeight: 600, clientWidth: 100, clientHeight: 100,
    scrollTo(point: ScrollToOptions) { this.scrollLeft = point.left ?? 0; this.scrollTop = point.top ?? 0 },
  }
  const springParams = { mass: 1, stiffness: 600, damping: 15 }
  animatePrototypeScroll(element as never, { left: 200, top: 0 }, 1000, 'custom-spring', clock, springParams)
  next(600)
  expect(element.scrollLeft).toBeCloseTo(200 * prototypeEase('custom-spring', 0.5, springParams), 6)
  const direct = { ...element, scrollLeft: 0, scrollTop: 0 }
  animatePrototypeScroll(direct as never, { left: 200, top: 0 }, 1000, 'custom-spring', springParams, clock)
  next(600)
  expect(direct.scrollLeft).toBeCloseTo(element.scrollLeft, 6)
})

test('#6179 motion-track spring easing matches continuity and never leaks NaN', () => {
  const spring = { kind: 'spring' as const, mass: 1, stiffness: 80, damping: 20, velocity: 0 }
  const expected = sampleEasing(spring, 0.99, 500)
  expect(sampleEasingValue(spring, 0.99, 500)).toBeCloseTo(expected, 12)
  expect(expected).toBeCloseTo(0.99616, 4)
  expect(sampleEasingValue({ kind: 'linear' }, NaN, 100)).toBe(0)
  expect(sampleEasingValue(spring, NaN, 500)).toBe(0)
  expect(Number.isFinite(sampleEasing({ kind: 'spring', mass: NaN, stiffness: 100, damping: 10, velocity: 0 }, 0.5, 1000))).toBe(true)
  expect(Number.isFinite(sampleEasingValue({ kind: 'spring', mass: NaN, stiffness: 100, damping: 10, velocity: 0 }, 0.5, 1000))).toBe(true)

  const track = {
    nodeId: 'n',
    start: [{ timeMs: 0, value: 0.25, easing: { kind: 'spring' as const, mass: 1, stiffness: 80, damping: 20, velocity: 0 } }, { timeMs: 500, value: 0.75, easing: { kind: 'linear' as const } }],
    end: [{ timeMs: 0, value: 0.5, easing: { kind: 'linear' as const } }, { timeMs: 500, value: 1, easing: { kind: 'linear' as const } }],
  }
  const sampled = samplePathTrim(track, NaN)
  expect(sampled.every(Number.isFinite)).toBe(true)
  expect(sampled).toEqual(samplePathTrim(track, 0))
})
