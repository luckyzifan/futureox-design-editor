import { expect, test } from 'vitest'
import { blank, defaultImageAdjust, defaultPatternTile, node, paint, stroke, type Paint } from './model'
import { pdfVectorIssues } from './export-metadata'
import { presentChrome } from './english-chrome'

function documentWithShape() {
  const doc = blank('PDF preflight materials')
  const rect = node('rectangle', 0, 0, 64, 48)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

const IMAGE_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

test('#4404 pdfVectorIssues flags pattern fills and strokes before vector PDF export', () => {
  const { doc, rect } = documentWithShape()
  rect.fills = [paint('#ff0000', 'pattern')]
  const issues = pdfVectorIssues(doc, doc.pages[0].id)
  expect(issues).toContain('图案填充')

  const strokeDoc = documentWithShape()
  const patternStroke = stroke('#000000')
  patternStroke.paint = paint('#ff0000', 'pattern')
  strokeDoc.rect.strokes = [patternStroke]
  expect(pdfVectorIssues(strokeDoc.doc, strokeDoc.doc.pages[0].id)).toContain('图案填充')
})

test('#4404 pdfVectorIssues flags image adjust and custom tiling on stroke paints', () => {
  const adjustedDoc = documentWithShape()
  const adjusted = stroke('#000000')
  adjusted.paint = { ...paint('#000000', 'image'), image: IMAGE_URI, adjust: { ...defaultImageAdjust(), exposure: 0.4 } }
  adjustedDoc.rect.strokes = [adjusted]
  expect(pdfVectorIssues(adjustedDoc.doc, adjustedDoc.doc.pages[0].id)).toContain('图片调色/平铺')

  const tiledDoc = documentWithShape()
  const tiled = stroke('#000000')
  tiled.paint = { ...paint('#000000', 'image'), image: IMAGE_URI, tile: defaultPatternTile() }
  tiledDoc.rect.strokes = [tiled]
  expect(pdfVectorIssues(tiledDoc.doc, tiledDoc.doc.pages[0].id)).toContain('图片调色/平铺')

  const untiledDoc = documentWithShape()
  const untiled = stroke('#000000')
  const noTile: Paint = { ...paint('#000000', 'image'), image: IMAGE_URI, tile: { ...defaultPatternTile(), mode: 'none' } }
  untiled.paint = noTile
  untiledDoc.rect.strokes = [untiled]
  expect(pdfVectorIssues(untiledDoc.doc, untiledDoc.doc.pages[0].id)).toEqual([])
})

test('#4404 new PDF preflight labels have English chrome translations', () => {
  expect(presentChrome('图案填充', 'en')).toBe('pattern fills')
  expect(presentChrome('图片调色/平铺', 'en')).toBe('image adjustments or tiling')
})
