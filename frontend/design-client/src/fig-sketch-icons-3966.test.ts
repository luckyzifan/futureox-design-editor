import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { VectorEngine, import_sketch_json, export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { paint, type DesignDocument } from './model'

test('FIG keeps Sketch-only master backgrounds out of icon instances, including resized symbols, and reports nonzero compound Booleans as union', () => {
  const file = new URL('../../../testing/fixtures/sketch-public-20261105/ui-design-kit/WFP Favicons.sketch', import.meta.url)
  const doc: DesignDocument = parseDocumentJson(import_sketch_json(readFileSync(file))).document
  const font = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
  const boards = ['192x192', 'apple-touch-icon-57-precomposed', 'apple-touch-icon-76-info-precomposed', 'apple-touch-icon-144-precomposed']
    .map(name => Object.values(doc.nodes).find(n => n.name === name)!)
  const page = doc.pages.find(p => p.children.includes(boards[0].id))!
  function pixels(input: DesignDocument) {
    const engine = new VectorEngine()
    try {
      engine.load_font(font)
      engine.load_document(JSON.stringify(input))
      const current = input.pages.find(p => p.name === page.name)!
      return boards.map(n => engine.render_rgba(JSON.stringify({
        pageId: current.id, width: n.width, height: n.height, rasterProfile: 'analytic', transparent: true,
        view: {x: -n.transform[4], y: -n.transform[5], zoom: 1},
      })))
    } finally { engine.free() }
  }
  const [fig,,notes] = export_fig_report_json(JSON.stringify(doc), page.id)
  expect(notes).toContain('compound-nonzero-exported-as-union-in-fig')
  const before = pixels(doc), after = pixels(importFig(fig).document)
  for (let i = 1; i < boards.length; i++) expect(after[i]).toEqual(before[i])
  const sample = (34 * 192 + 114) * 4
  expect(Array.from(after[0].slice(sample, sample + 4))).toEqual([10,110,180,255])
  const antialiasedEdgeResidualBudget = 3
  const residual = after[0].reduce((sum,b,i) => sum + Math.abs(b - before[0][i]), 0)
  expect(residual).toBeLessThanOrEqual(antialiasedEdgeResidualBudget)
}, 30000)


test('FIG reports dropped Sketch instance tint fills when the master background is excluded', () => {
  const file = new URL('../../../testing/fixtures/sketch-public-20261105/ui-design-kit/WFP Favicons.sketch', import.meta.url)
  const doc: DesignDocument = JSON.parse(import_sketch_json(readFileSync(file))).document
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance) continue
    const tint = paint()
    tint.id = 'sketch-instance-tint'
    tint.kind = 'solid'
    tint.color = '#00aa88'
    tint.opacity = 0.35
    tint.visible = true
    node.fills = [tint]
  }
  const board = Object.values(doc.nodes).find(n => n.name === '192x192')!
  const page = doc.pages.find(p => p.children.includes(board.id))!
  const [fig,,notes] = export_fig_report_json(JSON.stringify(doc), page.id)
  expect(notes).toContain('sketch-instance-tint-omitted-in-fig')
  expect(importFig(fig).document.pages.length).toBeGreaterThan(0)
}, 30000)
