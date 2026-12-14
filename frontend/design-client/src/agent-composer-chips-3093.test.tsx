// @vitest-environment jsdom
// Issue #3093 ([AI assistant / context layers], docked sidebar): selecting 24
// layers filled the composer with 24 selection chips and pushed the textarea
// and send button out of the composer's visible area.
//
// Root cause: `.design-agent-composer` is capped at 48% of the panel height and
// scrolls, while `.nomi-layer-pill-bar` wrapped without any bound. The chip strip
// alone could grow to 200-250px and the scroll container then showed the strip
// instead of the input: the textarea and the send button sat below the fold.
//
// Contract pinned here: the chip strip is a bounded scroll region, so its height
// stops depending on the selection count and the textarea + toolbar always fit
// inside the composer's documented height budget. jsdom has no layout engine, so
// heights come from the CSS declarations parsed with PostCSS and a conservative
// text/line model -- no pixels are rendered.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { Editor } from './engine'
import { blank, node } from './model'
import type { DesktopBridge } from './desktop'
import DesignAgentPanel from './design-ai/DesignAgentPanel'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

const sheet = postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Top-level rules only; later duplicates win like the browser cascade. */
function declarations(selector: string) {
  const merged: Record<string, string> = {}
  let matches = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    matches += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matches, selector).toBeGreaterThan(0)
  return merged
}

const pixels = (value: string | undefined) => {
  const match = /(-?[\d.]+)px/.exec(value ?? '')
  if (!match) throw new Error(`not a pixel value: ${String(value)}`)
  return Number(match[1])
}

function stubHost(): DesktopBridge {
  return {
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  editor?.dispose()
  editor = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A page with `count` siblings so the canvas selection can hold many layers. */
function seedLayers(count: number) {
  const doc = blank('Chips')
  const ids: string[] = []
  for (let index = 0; index < count; index += 1) {
    const layer = node('rectangle', index * 8, 0, 40, 40)
    layer.name = `Selected layer ${String(index + 1).padStart(2, '0')}`
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
    ids.push(layer.id)
  }
  editor = new Editor(doc)
  return ids
}

async function mountPanel() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor!} desktop={stubHost()} onClose={() => {}} />) })
  await act(async () => { await Promise.resolve() })
}

test('#3093 the chip strip is a bounded scroll region instead of an unbounded wrap', () => {
  const strip = declarations('.nomi-layer-pill-bar')
  expect(strip['flex-wrap']).toBe('wrap')
  expect(strip['max-height']).toBe('64px')
  expect(strip['overflow-y']).toBe('auto')
  expect(strip['overscroll-behavior']).toBe('contain')
})

test('#3093 24 selection chips keep the textarea and send button inside the composer height budget', async () => {
  const ids = seedLayers(24)
  editor!.select(ids)
  await mountPanel()

  const bar = document.querySelector<HTMLDivElement>('.nomi-context-pill-bar')!
  expect(bar).not.toBeNull()
  expect(bar.querySelectorAll('.nomi-layer-pill')).toHaveLength(24)

  const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计对话"]')!
  const send = [...document.querySelectorAll<HTMLButtonElement>('.nomi-composer-right button')]
    .find(button => button.textContent === '发送')!
  expect(send).toBeTruthy()

  // The chip strip is still the first element of the compose box, and the input
  // and send button still follow it: a bounded strip cannot push them away.
  const box = textarea.closest('.nomi-composer-box')!
  expect(box.querySelector('.nomi-layer-pill-bar')).toBe(bar)
  expect(bar.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(textarea.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  // Height model. The panel's default floating height is 672px. Even under the
  // tighter `@media (max-height: 700px)` composer cap (44%) and 34px textarea,
  // every non-chip row inside the composer costs 142px:
  //   actions 28 + margin 12 + composer padding 11 + composer gap 5 +
  //   box padding 14 + box gaps 10 + textarea 34 + toolbar 28
  const composer = declarations('.design-agent-composer')
  expect(composer['max-height']).toBe('48%')
  const budget = Math.floor(0.44 * 672) - 142
  const strip = declarations('.nomi-layer-pill-bar')
  const cap = pixels(strip['max-height'])
  expect(cap).toBeLessThanOrEqual(budget)

  // Chip rows use 11px text, 1px padding and 1px border (≈17.2px per row).
  const rowHeight = 11 * 1.2 + 2 + 2
  const rowGap = 4
  const rows = (chips: number, perRow: number) => Math.ceil(chips / perRow)
  const wrappedHeight = (chips: number, perRow: number) => {
    const count = rows(chips, perRow)
    return count * rowHeight + (count - 1) * rowGap
  }
  const boundedHeight = (chips: number, perRow: number) => Math.min(wrappedHeight(chips, perRow), cap)

  // The reported selection wraps into many rows even at a generous four chips
  // per row, and a long-name narrow window gets only two per row. Before the
  // cap the strip alone exceeded the composer budget and pushed the input out.
  expect(wrappedHeight(24, 4)).toBeGreaterThan(cap)
  expect(wrappedHeight(24, 2)).toBeGreaterThan(budget)

  // The visible strip height no longer depends on the selection count.
  expect(boundedHeight(24, 2)).toBe(cap)
  expect(boundedHeight(24, 4)).toBe(cap)
  expect(boundedHeight(96, 2)).toBe(cap)
  expect(boundedHeight(96, 4)).toBe(cap)
  expect(boundedHeight(1, 2)).toBeLessThan(cap)
})

test('#3093 the chip strip renders at most 24 chips and still scrolls past the cap', async () => {
  const ids = seedLayers(40)
  editor!.select(ids)
  await mountPanel()

  const bar = document.querySelector<HTMLDivElement>('.nomi-context-pill-bar')!
  expect(bar.querySelectorAll('.nomi-layer-pill')).toHaveLength(24)
  expect(declarations('.nomi-layer-pill-bar')['overflow-y']).toBe('auto')
})
