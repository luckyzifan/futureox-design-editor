import { afterEach, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { CanvasScrollbars } from './CanvasScrollbars'
import { canvasScrollAxis } from './canvas-scrollbars'
import { Editor } from './engine'
import { blank } from './model'
import type { SceneEntry } from './geometry'

// #2993: the grey bar under the Figma bottom pill was the canvas horizontal
// scrollbar. The axis always reserves a half-viewport pan allowance, so it used
// to paint a thumb even when every layer fit inside the viewport. The bar is
// not a real overflow scrollbar in that state and must not be drawn.
const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
let cleanup = () => {}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function entry(width: number, height: number): SceneEntry {
  return {
    id: 'frame', parent: 'page', matrix: [1, 0, 0, 1, 0, 0],
    bounds: { x: 0, y: 0, width, height }, depth: 0, ancestors: [], locked: false,
  }
}

function render(width: number, height: number) {
  const dom = new JSDOM('<div id="root"></div>')
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true })) vi.stubGlobal(key, value)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const editor = new Editor(blank()), root = createRoot(document.getElementById('root')!)
  const view = editor.state.view
  act(() => root.render(<CanvasScrollbars editor={editor} entries={[entry(width, height)]} view={view} size={{ width: 959, height: 820 }} />))
  const horizontal = document.querySelector('.horizontal') as HTMLElement
  cleanup = () => { act(() => root.unmount()); editor.dispose(); dom.window.close() }
  return horizontal
}

test('a fitted document has no canvas scrollbar track to paint under the Figma pill', () => {
  // 1440×940 desktop window, 959px canvas, brand frame at 100%: the content is
  // fully visible and only the artificial pan margin is left in the axis range.
  const fitted = canvasScrollAxis(0, 512, 0, 1, 959)
  expect(fitted.scrollable).toBe(false)
  expect(render(512, 512).getAttribute('data-scrollable')).toBe('false')
})

test('content outside the viewport keeps a real canvas scrollbar', () => {
  const overflowing = canvasScrollAxis(0, 2000, 0, 1, 959)
  expect(overflowing.scrollable).toBe(true)
  const horizontal = render(2000, 512)
  expect(horizontal.getAttribute('data-scrollable')).toBe('true')
  expect(horizontal.style.display).not.toBe('none')
})

test('the hidden axis is a CSS contract, not a real scrollbar removal', () => {
  expect(styles).toMatch(/\.canvas-scrollbar\[data-scrollable="false"\]\s*\{\s*display:\s*none;?\s*\}/)
})
