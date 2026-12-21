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

test('Sketch keeps rulers below the toolbar while vertical ticks stay on the canvas y origin (#4739)', () => {
  // The canvas viewport starts under the 52px Sketch window toolbar, so a
  // ruler at the guide layer's top edge is entirely covered by tool buttons.
  const sketch = block(sketchCss, '.editor-shell[data-ui-mode="sketch"] {')
  expect(sketch).toContain('--sketch-ruler-inset: calc(52px * var(--workspace-ui-scale, 1) + var(--sketch-status-offset, 0px))')
  expect(sketch).toMatch(/\.canvas-guide-layer > \.canvas-ruler\.horizontal,\s*\n\s*\.canvas-guide-layer > \.ruler-origin\s*\{[^}]*top: var\(--sketch-ruler-inset\);/)
  // The vertical ruler keeps layer y=0 (so tick tops match canvas/guide y)
  // and clips the toolbar band instead of shifting the whole ruler down 52px.
  const vertical = block(sketch, '.canvas-ruler.vertical {')
  expect(vertical).toMatch(/top:\s*0;/)
  expect(vertical).toMatch(/clip-path:\s*inset\(var\(--sketch-ruler-inset\) 0 0 0\);/)
  expect(sketch).not.toMatch(/\.canvas-ruler\.vertical\s*\{[^}]*top:\s*var\(--sketch-ruler-inset\)/)
  expect(sketch).not.toMatch(/\.canvas-guide-layer > \.canvas-ruler\.vertical\s*\{[^}]*top:\s*var\(--sketch-ruler-inset\)/)
})

test('the ruler inset is a Sketch-only negative control', () => {
  expect(stylesCss).not.toContain('--sketch-ruler-inset')
  expect(stylesCss).toMatch(/\.canvas-ruler\.horizontal\{[^}]*top:0/)
  expect(stylesCss).toMatch(/\.ruler-origin\{[^}]*left:0;top:0/)
})