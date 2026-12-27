// @vitest-environment jsdom
// Regression contract for #3559: the Sketch and Figma inspector stroke color
// rows clipped the sRGB gamut badge and a three-decimal sRGB triple such as
// `0.592 0.592 0.592` in the 241px Linux inspector. These assertions pin the
// rendered DOM/value text and the production CSS layout only; jsdom has no
// layout engine, so this is not a pixel-fit check or a Linux Electron GUI run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const css = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    let full = normalize(rule.selector)
    for (let parent = rule.parent; parent && parent.type === 'rule'; parent = parent.parent) {
      full = `${normalize((parent as postcss.Rule).selector)} ${full}`
    }
    if (full === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

function mount() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return host
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

test('#3559 Sketch inline solid stroke row lets the sRGB badge and numeric readout share or wrap lines', () => {
  const sketch = css('./sketch-workspace.css')
  const text = source('./sketch-workspace.css')
  const row = '.editor-shell[data-ui-mode=sketch] .properties-workspace .inspector .paint-color-row[data-inline-solid]'
  // The fixed 21px badge track clipped the sRGB tag and squeezed the numeric
  // input; the row now wraps instead of shrinking either control.
  expect(text).not.toContain('grid-template-columns: 21px minmax(0, 1fr) 66px')
  expect(declarations(sketch, row)).toMatchObject({
    display: 'flex',
    'flex-wrap': 'wrap',
    'align-items': 'center',
    gap: '4px 8px',
  })
  expect(declarations(sketch, `${row} .color-input`)).toMatchObject({ flex: 'none', 'min-width': '0' })
  expect(declarations(sketch, `${row} .color-gamut-badge`)).toMatchObject({ flex: 'none' })
  expect(declarations(sketch, `${row} .paint-inline-color`)).toMatchObject({
    order: '2',
    flex: '1 1 120px',
    width: 'auto',
    'min-width': 'min(120px, 100%)',
    'box-sizing': 'border-box',
  })
  expect(declarations(sketch, `${row} .paint-inline-alpha`)).toMatchObject({
    order: '1',
    flex: '0 0 66px',
    width: '66px',
    'margin-inline-start': 'auto',
  })
  const numeric = declarations(sketch, `${row} .paint-inline-color`)
  expect(numeric.overflow).toBeUndefined()
  expect(numeric['text-overflow']).toBeUndefined()
  // 241px inspector minus 28px section padding leaves 213px of content.
  // First line: 21px swatch + gap + ~32px sRGB badge + 8px gap + 66px opacity
  // stays inside the row, and the full-width readout gets >= 120px wrapped.
  expect(21 + 3 + 32 + 8 + 66).toBeLessThanOrEqual(213)
  expect(120).toBeLessThanOrEqual(213)
})

test('#3559 Figma inline solid stroke row lets the sRGB badge and numeric readout share or wrap lines', () => {
  const figma = css('./figma-editor-workspace.css')
  const row = '.editor-shell[data-ui-mode="figma"] .inspector .paint-color-row[data-inline-solid]'
  expect(declarations(figma, row)).toMatchObject({
    display: 'flex',
    'flex-wrap': 'wrap',
    'align-items': 'center',
    gap: '4px 6px',
  })
  expect(declarations(figma, `${row} .color-input`)).toMatchObject({ flex: 'none', 'min-width': '0' })
  expect(declarations(figma, `${row} .color-gamut-badge`)).toMatchObject({ flex: 'none' })
  expect(declarations(figma, `${row} .paint-inline-color`)).toMatchObject({
    order: '2',
    flex: '1 1 120px',
    width: 'auto',
    'min-width': 'min(120px, 100%)',
    'padding-inline': '6px',
    'box-sizing': 'border-box',
  })
  expect(declarations(figma, `${row} .paint-inline-alpha`)).toMatchObject({
    order: '1',
    flex: '0 0 52px',
    width: '52px',
    'margin-inline-start': 'auto',
  })
  const numeric = declarations(figma, `${row} .paint-inline-color`)
  expect(numeric.overflow).toBeUndefined()
  expect(numeric['text-overflow']).toBeUndefined()
  // 241px inspector minus 28px section padding leaves 213px of content.
  // First line: ~18px swatch + gap + ~32px sRGB badge + 6px gap + 52px opacity
  // stays inside the row, and the full-width readout gets >= 120px wrapped.
  expect(18 + 2 + 32 + 6 + 52).toBeLessThanOrEqual(213)
  expect(120).toBeLessThanOrEqual(213)
})

test('#3559 rendered Sketch and Figma stroke rows keep the full sRGB tag and all three components', async () => {
  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const doc = blank('3559 stroke readout')
    const shape = node('rectangle', 20, 30, 100, 60)
    shape.fills = []
    const border = stroke('#8291a9')
    border.paint.color = 'color(srgb 0.592 0.592 0.592)'
    border.paint.opacity = 0.5308
    shape.strokes = [border]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor = new Editor(doc)
    editor.select([shape.id])
    const element = mount()
    await act(async () => {
      root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
    })
    if (uiMode === 'sketch') {
      // #8130: Sketch 2026 converges border rows to a single compact line [switch] [swatch] [position] [weight],
      // omitting inline hex/alpha readouts while keeping the full sRGB swatch popover reachable.
      const swatchRow = element.querySelector<HTMLElement>('[data-property-section="stroke"] .paint-editor-swatch-only')
      expect(swatchRow, uiMode).not.toBeNull()
      expect(element.querySelector('[data-property-section="stroke"] input.paint-inline-color')).toBeNull()
      expect(element.querySelector('[data-property-section="stroke"] .paint-inline-alpha')).toBeNull()
      const badge = swatchRow!.querySelector<HTMLElement>('.color-input .color-gamut-badge')
      expect(badge?.textContent, uiMode).toBe('sRGB')
      expect(badge?.dataset.gamut, uiMode).toBe('srgb')
    } else {
      const row = element.querySelector<HTMLElement>('[data-property-section="stroke"] .paint-color-row[data-inline-solid]')
      expect(row, uiMode).not.toBeNull()
      const badge = row!.querySelector<HTMLElement>('.color-input .color-gamut-badge')
      expect(badge?.textContent, uiMode).toBe('sRGB')
      expect(badge?.dataset.gamut, uiMode).toBe('srgb')
      const colorInput = row!.querySelector<HTMLInputElement>('input.paint-inline-color')
      expect(colorInput?.getAttribute('aria-label'), uiMode).toBe('描边颜色')
      expect(colorInput?.value, uiMode).toBe('0.592 0.592 0.592')
      const alphaInput = row!.querySelector<HTMLInputElement>('input[aria-label="描边不透明度"]')
      expect(alphaInput?.value, uiMode).toBe('53.08')
      expect(row!.querySelector('.paint-inline-alpha > span')?.textContent, uiMode).toBe('%')
      expect([...row!.children].map(child => child.className), uiMode).toEqual([
        'color-input', 'paint-inline-color', 'paint-inline-alpha', 'paint-options-icon-trigger',
      ])
    }
    await act(async () => root!.unmount())
    root = undefined
    editor.dispose()
    editor = undefined
    host?.remove()
    host = undefined
    document.body.replaceChildren()
  }
})
