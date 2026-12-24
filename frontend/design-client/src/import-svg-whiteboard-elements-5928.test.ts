import { expect, test } from 'vitest'
import { importSvg } from './import-svg'
import { validateDocument } from './model'

test('imports a representative 49,992-element whiteboard SVG with depth <= 4 and ~20,000 logical layers', () => {
  const shapes = Array.from({ length: 10_000 }, (_, i) =>
    `<rect x="${i % 200}" y="${Math.floor(i / 200)}" width="4" height="4" fill="#123456"/>`,
  ).join('')
  const texts = Array.from({ length: 10_000 }, (_, i) => {
    const spans = i < 9_990 ? '<tspan>A</tspan><tspan>B</tspan>' : '<tspan>A</tspan>'
    return `<text x="${i % 200}" y="${Math.floor(i / 200)}" font-size="12" fill="#112233">${spans}</text>`
  }).join('')
  // 1 svg + 1 g + 10,000 rect + 10,000 text + 19,990 tspan = 49,992 XML elements.
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><g>${shapes}${texts}</g></svg>`
  const result = importSvg(source, 'whiteboard-49992.svg')
  const doc = validateDocument(result.document)
  const nodes = Object.values(doc.nodes)
  expect(nodes.filter(node => node.kind === 'rectangle')).toHaveLength(10_000)
  expect(nodes.filter(node => node.kind === 'text')).toHaveLength(10_000)
  expect(nodes).toHaveLength(20_002)
})
