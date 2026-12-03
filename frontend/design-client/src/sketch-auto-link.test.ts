import { expect, test } from 'vitest'
import { blank, node } from './model'
import { nextSketchFrame } from './sketch-auto-link'

// Observed by opening the same layout as a Sketch 2026.4.1 document and
// activating the source layer's Auto Link in the native preview.
test.each([
  ['in row', [[290, 207], [610, 0]], 0],
  ['in next row', [[290, 208], [610, 0]], 1],
  ['short in row', [[290, 239, 60], [610, 0]], 0],
  ['short in next row', [[290, 250, 60], [610, 0]], 1],
  ['overlapping row members', [[100, 0], [300, 0]], 0],
  ['intermediate frame joins the row', [[290, 215], [610, 110]], 0],
  ['first in next row', [[410, 280, 240], [0, 320, 240], [-340, 320, 240]], 2],
  ['same column', [[280, 55], [280, -95]], 1],
  ['same position', [[0, 0], [300, 0]], 0],
  ['last frame', [[0, -350], [-490, 0]], -1],
] as const)('Auto Link chooses the next frame for %s', (_, boxes, expected) => {
  const doc = blank(), page = doc.pages[0], anchor = node('frame', 0, 0, 260, 260)
  const candidates = boxes.map(([x, y, height = 260]) => node('frame', x, y, height, height))
  for (const frame of [anchor, ...candidates]) { doc.nodes[frame.id] = frame; page.children.push(frame.id) }
  expect(nextSketchFrame(doc, anchor.id)).toBe(candidates[expected]?.id)
})
