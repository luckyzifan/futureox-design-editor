// @vitest-environment jsdom
// #3067: at the 240px Figma assistant sidebar the header's last action wrapped
// onto a second line, and the plain toggle button was marked aria-pressed="true"
// even though it only closes the panel. The bar must stay on one line and the
// close action must be an honestly labelled icon button.
//
// jsdom has no layout engine, so the single-line contract is asserted from the
// authored CSS plus the DOM affordance (icon-only labelled button). This is not
// a Chromium pixel measurement.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Editor } from './engine'
import { blank } from './model'
import { interfacePreference } from './interface-preference'
import DesignAgentPanel from './design-ai/DesignAgentPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
})

async function mountPanel(onClose = vi.fn()) {
  editor = new Editor(blank('Header QA'))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<DesignAgentPanel editor={editor!} onClose={onClose} />)
  })
  return { onClose, header: host.querySelector<HTMLElement>('.design-agent-header')! }
}

const sheet = postcss.parse(readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

function declarations(selector: string) {
  const merged: Record<string, string> = {}
  let matched = 0
  for (const node of sheet.nodes) {
    if (node.type !== 'rule') continue
    const rule = node as postcss.Rule
    if (normalize(rule.selector) !== selector) continue
    matched += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  }
  expect(matched, selector).toBeGreaterThan(0)
  return merged
}

test('3067 the header never wraps a trailing action onto a second line', () => {
  const header = declarations('.design-agent-header')
  expect(header['flex-wrap']).toBe('nowrap')
  // The title is the only flexible item, so the action buttons keep their
  // measured widths and the title truncates before a button wraps.
  expect(declarations('.design-agent-header h2')['flex']).toBe('1 1 auto')
  expect(declarations('.design-agent-header .design-agent-title-text')).toMatchObject({
    'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap',
  })
  expect(declarations('.design-agent-header button')['flex']).toBe('none')
})

test('3067 the close action is a labelled icon button without a pressed state', async () => {
  const { onClose, header } = await mountPanel()
  const close = header.querySelector<HTMLButtonElement>('button[aria-label="关闭设计助手"]')
  expect(close).toBeTruthy()
  expect(close!.textContent?.trim()).toBe('')
  expect(close!.querySelector('svg')).toBeTruthy()
  expect(close!.hasAttribute('aria-pressed')).toBe(false)
  expect(close!.getAttribute('title')).toBe('关闭助手')
  // No stale toggle affordance remains in the header.
  expect([...header.querySelectorAll('button')].some(button => button.textContent === '切换')).toBe(false)
  // The panel title stays present for wide docks and floating windows.
  expect(header.querySelector('.design-agent-title-text')?.textContent).toBe('设计助手')
  await act(async () => { close!.click() })
  expect(onClose).toHaveBeenCalledTimes(1)
})
