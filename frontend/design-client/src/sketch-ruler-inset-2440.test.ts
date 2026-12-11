import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const srcDir = import.meta.dirname
const sketchCss = readFileSync(join(srcDir, 'sketch-workspace.css'), 'utf8')
const stylesCss = readFileSync(join(srcDir, 'styles.css'), 'utf8')

function block(css: string, opening: string) {
  const start = css.indexOf(opening)
  expect(start, opening).toBeGreaterThanOrEqual(0)
  let depth = 1
  for (let index = css.indexOf('{', start) + 1; index < css.length; index++) {
    if (css[index] === '{') depth++
    else if (css[index] === '}') depth--
    if (depth === 0) return css.slice(start, index + 1)
  }
  throw new Error(`Unclosed block ${opening}`)
}

test('Sketch keeps the horizontal ruler and origin below the window toolbar', () => {
  // The canvas viewport starts under the 52px Sketch window toolbar, so a
  // ruler at the guide layer's top edge is entirely covered by tool buttons.
  const sketch = block(sketchCss, '.editor-shell[data-ui-mode="sketch"] {')
  expect(sketch).toContain('--sketch-ruler-inset: 52px')
  expect(sketch).toMatch(/\.canvas-guide-layer > \.canvas-ruler\.horizontal,\s*\n\s*\.canvas-guide-layer > \.ruler-origin\s*\{[^}]*top: var\(--sketch-ruler-inset\);/)
  // The vertical ruler is still reachable at the left edge.
  expect(sketch).not.toMatch(/\.canvas-guide-layer > \.canvas-ruler\.vertical\s*\{[^}]*top: var\(--sketch-ruler-inset\)/)
})

test('the ruler inset is a Sketch-only negative control', () => {
  expect(stylesCss).not.toContain('--sketch-ruler-inset')
  expect(stylesCss).toMatch(/\.canvas-ruler\.horizontal\{[^}]*top:0/)
  expect(stylesCss).toMatch(/\.ruler-origin\{[^}]*left:0;top:0/)
})