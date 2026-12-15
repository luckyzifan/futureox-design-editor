// @vitest-environment jsdom
// Issue #3092 ([AI assistant / composer], reported on the docked sidebar):
// opening `/` or `@` rendered the completion palette above `.nomi-composer-box`,
// but `.design-agent-composer` is a `max-height: 48%` / `overflow-y: auto`
// scroll container. The palette is ~260px tall, so the container clipped the
// rows that extended past its top edge: the first commands were invisible and
// unclickable.
//
// Root cause: `position: absolute; bottom: calc(100% + 6px)` anchored the
// palette to an ancestor that also clips its overflow. These tests pin the
// containment contract (both palettes are portaled to <body>, positioned in
// viewport coordinates above the composer box, and keep every row rendered and
// clickable) plus the CSS declarations that make it hold. jsdom has no layout
// engine: geometry comes from a stubbed composer-box rect and the CSS is read
// with PostCSS, so this is a DOM/CSS contract, not a rendered-pixel claim.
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
import { DesignAgentDock } from './design-ai/DesignAgentDock'
import { getAgentDock, openAgentDock, resetAgentDockForTests, setAgentDockOpen } from './design-ai/design-agent-dock'
import { SLASH_COMMANDS } from './design-ai/slash-commands'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

const sheet = postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

/** Top-level rules whose selector list includes `selector`; later duplicates
 *  win like the browser cascade. Selector groups may also cover newer assistant
 *  chrome (for example `.assistant-window`), so membership is matched per
 *  selector instead of against one exact group string. */
function declarations(selector: string) {
  const merged: Record<string, string> = {}
  let matches = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (!rule.selectors.some((candidate) => normalize(candidate) === selector)) continue
    matches += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matches, selector).toBeGreaterThan(0)
  return merged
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
  const doc = blank('Palette')
  const hero = node('frame', 0, 0, 160, 100)
  hero.name = 'Hero Frame'
  doc.nodes[hero.id] = hero
  doc.pages[0].children = [hero.id]
  editor = new Editor(doc)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  resetAgentDockForTests()
  editor?.dispose()
  editor = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mountPanel() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor!} desktop={stubHost()} onClose={() => {}} />) })
  await act(async () => { await Promise.resolve() })
}

async function typeInto(value: string) {
  const field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return field
}

test('#3092 the slash palette escapes the composer scroll container and keeps every command clickable', async () => {
  await mountPanel()

  // The composer sits at the bottom of a 620px-tall floating panel in the
  // report; this anchor is the same box the CSS used to clip against.
  const box = document.querySelector<HTMLDivElement>('.nomi-composer-box')!
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({
    x: 100, y: 500, left: 100, top: 500, right: 420, bottom: 620, width: 320, height: 120, toJSON: () => ({}),
  } as DOMRect)

  const field = await typeInto('/')
  const palette = document.querySelector<HTMLDivElement>('.nomi-slash-palette')!
  expect(palette).not.toBeNull()

  // Portaled out of the clipping ancestor: no `overflow`/scroll parent can cut it.
  expect(palette.parentElement).toBe(document.body)
  expect(palette.closest('.design-agent-composer')).toBeNull()
  expect(document.querySelector('.design-agent-composer .nomi-slash-palette')).toBeNull()
  expect(palette.getAttribute('data-composer-palette')).not.toBeNull()

  // Every command is rendered, including the first row that used to be hidden.
  const rows = [...palette.querySelectorAll<HTMLButtonElement>('.nomi-slash-item')]
  expect(rows).toHaveLength(SLASH_COMMANDS.length)
  expect(rows[0].textContent).toContain('/mcp')
  expect(rows.at(-1)!.textContent).toContain('/help')

  // Viewport-fixed coordinates above the composer box, not `bottom: calc(100% + 6px)`
  // resolved inside the scroll container.
  expect(palette.style.left).toBe('100px')
  expect(palette.style.top).toBe('234px')
  expect(palette.style.width).toBe('320px')
  expect(Number.parseFloat(palette.style.top)).toBeLessThan(500)

  // The top row is still a real click target: mousedown completes `/model `.
  const topRow = rows.find(row => row.textContent?.includes('/model'))!
  await act(async () => {
    topRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  })
  expect(field.value).toBe('/model ')
})

test('#3092 the @ layer palette uses the same portal and stays insertable', async () => {
  await mountPanel()
  const box = document.querySelector<HTMLDivElement>('.nomi-composer-box')!
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({
    x: 100, y: 500, left: 100, top: 500, right: 420, bottom: 620, width: 320, height: 120, toJSON: () => ({}),
  } as DOMRect)

  const field = await typeInto('@Hero')
  const palette = document.querySelector<HTMLDivElement>('.nomi-layer-mention-palette')!
  expect(palette).not.toBeNull()
  expect(palette.parentElement).toBe(document.body)
  expect(palette.closest('.design-agent-composer')).toBeNull()
  expect(palette.style.top).toBe('234px')

  const option = palette.querySelector<HTMLButtonElement>('.nomi-slash-item')!
  expect(option.textContent).toContain('Hero Frame')
  await act(async () => {
    option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  })
  expect(field.value).toContain('[Hero Frame](layer:')
})

test('#3092 the palette CSS owns fixed viewport positioning above the assistant chrome', () => {
  const palette = declarations('.nomi-slash-palette')
  expect(palette.position).toBe('fixed')
  expect(palette.bottom).toBeUndefined()
  expect(palette.left).toBeUndefined()
  expect(palette.right).toBeUndefined()
  expect(palette['max-height']).toBe('260px')
  expect(palette['overflow-y']).toBe('auto')
  expect(palette['box-sizing']).toBe('border-box')
  const z = Number(palette['z-index'])
  expect(z).toBeGreaterThan(80) // above `.design-agent-dock.is-floating`
  expect(z).toBeLessThan(1220) // below the assistant settings backdrop

  // Portaled content is outside `.design-agent-panel`, so the palette needs the
  // Nomi tokens directly or its border, radius and background resolve to nothing.
  // Assert membership in the shared assistant token group rather than one exact
  // group string, so new chrome selectors such as `.assistant-window` stay allowed.
  const tokens = declarations('.nomi-slash-palette')
  expect(tokens['--cd-radius-lg']).toBe('12px')
  expect(tokens['--cd-shadow-popover']).toBe('0 8px 24px rgba(0, 0, 0, 0.14)')
  const tokenGroup = sheet.nodes.find((node): node is postcss.Rule =>
    node.type === 'rule' &&
    node.selectors.some((selector) => normalize(selector) === '.nomi-slash-palette') &&
    node.nodes.some((item) => item.type === 'decl' && item.prop === '--cd-shadow-popover'))
  expect(tokenGroup, 'palette shares the assistant token group').toBeDefined()
  const groupSelectors = tokenGroup!.selectors.map(normalize)
  for (const selector of ['.design-agent-panel', '.nomi-settings-backdrop', '.nomi-settings-modal', '.nomi-model-popover', '.nomi-ctx-ring-tip'])
    expect(groupSelectors, 'shared assistant token group').toContain(selector)
})

test('#3092 closing the assistant sidebar immediately removes portaled slash and @ palettes and does not resurrect them on reopen', async () => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentDock editor={editor!} desktop={stubHost()} />) })
  await act(async () => { openAgentDock({ pageId: editor!.state.page, send: false }); await Promise.resolve() })

  const dock = document.getElementById('design-agent-dock')!
  expect(dock.hidden).toBe(false)

  await typeInto('/')
  expect(document.body.querySelector('.nomi-slash-palette')).not.toBeNull()
  expect(document.body.querySelectorAll('.nomi-slash-item').length).toBe(SLASH_COMMANDS.length)

  // Close the sidebar via the assistant header close command while `/` palette is open.
  // It is a dedicated button with a readable accessible name, not a pressed toggle.
  const headerClose = [...document.querySelectorAll<HTMLButtonElement>('.design-agent-header button')]
    .find((button) => ['关闭设计助手', 'Close the design assistant'].includes(button.getAttribute('aria-label') ?? ''))
  expect(headerClose, 'assistant header close button').toBeDefined()
  await act(async () => { headerClose!.click(); await Promise.resolve() })

  expect(getAgentDock().open).toBe(false)
  expect(dock.hidden).toBe(true)
  expect(document.body.querySelectorAll('.nomi-slash-palette, [data-composer-palette], .nomi-slash-item')).toHaveLength(0)

  // Reopening the sidebar keeps the draft without resurrecting a stale slash palette.
  await act(async () => { setAgentDockOpen(true); await Promise.resolve() })
  expect(dock.hidden).toBe(false)
  expect(document.body.querySelectorAll('.nomi-slash-palette, [data-composer-palette], .nomi-slash-item')).toHaveLength(0)

  // Editing the draft while visible opens the palette again, and closing removes `@` mentions too.
  await typeInto('/m')
  expect(document.body.querySelector('.nomi-slash-palette')).not.toBeNull()
  await typeInto('@Hero')
  expect(document.body.querySelector('.nomi-layer-mention-palette')).not.toBeNull()

  await act(async () => { headerClose!.click(); await Promise.resolve() })
  expect(getAgentDock().open).toBe(false)
  expect(document.body.querySelectorAll('.nomi-layer-mention-palette, [data-composer-palette], .nomi-slash-item')).toHaveLength(0)

  await act(async () => { setAgentDockOpen(true); await Promise.resolve() })
  expect(document.body.querySelectorAll('.nomi-layer-mention-palette, [data-composer-palette], .nomi-slash-item')).toHaveLength(0)
})
