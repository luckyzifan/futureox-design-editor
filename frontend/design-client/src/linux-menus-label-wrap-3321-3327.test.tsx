// @vitest-environment jsdom
// #3321: the Sketch app menu's `.file-menu` was fixed at 220px, squeezing
// "Export design copy (.fd)…" into three lines and leaving "PDF" alone on the next
// line in "Import Sketch / FIG / SVG / PDF".
// #3327: the Sketch prototype inspector hint split a two-glyph CJK verb across
// two lines. The hint now offers a clause break after the comma,
// and both CJK regions keep words together instead of orphaning one glyph.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss, { type Rule } from 'postcss'
// @ts-expect-error jsdom is a test-only runtime dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'

const css = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
const sheet = postcss.parse(css)
const declarations = (selector: string, predicate: (rule: Rule) => boolean = () => true) => {
  const matches = (raw: string) => raw.split(',').map(part => part.trim()).includes(selector)
  const found: Record<string, string> = {}
  sheet.walkRules(rule => {
    if (!matches(rule.selector) || !predicate(rule)) return
    for (const node of rule.nodes) {
      if (node.type !== 'decl') continue
      const declaration = node as postcss.Declaration
      found[declaration.prop] = declaration.value
    }
  })
  return found
}

test('#3321 file menu widens to fit localized labels and keeps words/format tokens whole', () => {
  const menu = declarations('.file-menu', rule => rule.nodes.some(node => node.type === 'decl' && (node as postcss.Declaration).prop === 'width'))
  expect(menu).toMatchObject({
    width: 'max-content',
    'min-width': '220px',
    'max-width': 'min(340px, calc(100vw - 16px))',
  })
  expect(declarations('.file-menu button')).toMatchObject({
    'word-break': 'keep-all',
    'overflow-wrap': 'anywhere',
    'text-align': 'left',
  })
  expect(declarations('.file-menu button > svg')).toMatchObject({ flex: 'none' })
  // The shortcut hint keeps its own width so the label wraps instead of being
  // squeezed by the kbd column.
  expect(declarations('.file-menu kbd')).toMatchObject({
    flex: 'none',
    'white-space': 'nowrap',
    'font-family': 'inherit',
    'font-variant-numeric': 'slashed-zero',
  })
})

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLSelectElement', 'HTMLInputElement', 'Node', 'Event', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('Prototype hint'))
  mount = document.createElement('div'); document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
})

test('#3327 create-interaction hint wraps at the clause boundary instead of splitting 绘制', async () => {
  await act(async () => {
    root.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={[]} armed={false} floating={true} />)
  })
  const hint = document.querySelector<HTMLParagraphElement>('.sketch-interaction-panel p')!
  expect(hint).not.toBeNull()
  expect(hint.textContent).toBe('点击图层创建交互，或在画布上拖动以绘制热区。')
  expect(hint.innerHTML).toContain('点击图层创建交互，<wbr>或在画布上拖动以绘制热区。')
  // Words stay together; the explicit <wbr> after the comma is the preferred
  // wrap point, and `anywhere` is only the narrow-panel overflow fallback.
  expect(declarations('.sketch-interaction-panel p')).toMatchObject({
    'word-break': 'keep-all',
    'overflow-wrap': 'anywhere',
  })
})

test('#3327 English create-interaction hint keeps its original sentence and space wrapping', async () => {
  interfacePreference.set({ locale: 'en' })
  await act(async () => {
    root.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={[]} armed={false} floating={true} />)
  })
  const hint = document.querySelector<HTMLParagraphElement>('.sketch-interaction-panel p')!
  expect(hint.textContent).toBe('Click a layer to link it, or drag on the canvas to draw a hotspot.')
  expect(hint.querySelector('wbr')).toBeNull()
})
