import { afterAll, beforeAll, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is the installed CPU XML test host.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { svgSource } from './export'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { validateDocument, type DesignDocument } from './model'

const host = new JSDOM('')
beforeAll(() => {
  vi.stubGlobal('DOMParser', host.window.DOMParser)
  vi.stubGlobal('document', host.window.document)
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})

const source = (geometry: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${geometry}</svg>`
const circle = '<circle cx="11" cy="11" r="8"/>'
const lines = '<line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>'
const read = (svg: string) => validateDocument(importSvg(svg).document)
function pixels(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width: 96, height: 96,
      view: { x: 0, y: 0, zoom: 4 },
      transparent: true, grid: false, rasterProfile: 'analytic',
    })).slice()
  } finally {
    engine.free()
  }
}

test.each([['circle only', circle], ['circle and open lines', circle + lines]])('retains cold software pixels: %s', (_, geometry) => {
  const original = read(source(geometry))
  const {source: exported} = svgSource(original, original.pages[0].id, {
    kind: 'slice', bounds: { x: 0, y: 0, width: 24, height: 24 },
  })
  const a = pixels(original), b = pixels(read(exported))
  let changed = 0
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i+1] !== b[i+1] || a[i+2] !== b[i+2] || a[i+3] !== b[i+3]) changed++
  expect(changed).toBe(0)
  expect(exported).toMatch(/<circle\b/)
})

test.each([
  ['dash phase', '<circle cx="11" cy="11" r="8" stroke-dasharray="2 3"/>'],
  ['non-circular ellipse', '<ellipse cx="11" cy="11" rx="8" ry="7"/>'],
  ['rotated circle', '<circle cx="11" cy="11" r="8" transform="rotate(15 11 11)"/>'],
  ['explicit arc path', '<path d="M19 11 A8 8 0 0 1 3 11"/>'],
])('keeps the established path route for %s', (_, geometry) => {
  const document = read(source(geometry))
  const {source: exported} = svgSource(document, document.pages[0].id)
  expect(exported).toMatch(/<path\b/)
  expect(exported).not.toMatch(/<circle\b/)
})

test.each([
  ['partial arc', Math.PI, 0],
  ['full donut', 2 * Math.PI, 0.5],
] as const)('does not flatten a %s to a circle', (_, sweepAngle, innerRadius) => {
  const document = read(source(circle))
  const ellipse = Object.values(document.nodes).find(n => n.kind === 'ellipse')!
  ellipse.arc = { startAngle: 0, sweepAngle, innerRadius }
  const { source: exported } = svgSource(document, document.pages[0].id)
  expect(exported).toMatch(/<path\b/)
  expect(exported).not.toMatch(/<circle\b/)
})
