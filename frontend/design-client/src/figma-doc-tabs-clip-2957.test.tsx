// @vitest-environment jsdom
// Issue #2957: at 1000×640 the inline Figma document tabs forced the natural
// width of every tab and scrolled the strip, so the browser stopped partway
// through the leading label with no ellipsis. These checks keep the shrink and
// ellipsis contract and the tab-edge scroll alignment.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import type { DesktopSession, WorkspaceTab } from './desktop-session'
import { interfacePreference } from './interface-preference'
import { WorkspaceTabs } from './WorkspaceTabs'
import { alignedTabScrollLeft } from './workspace-tab-scroll'

const TAB_WIDTH = 72
const LIST_WIDTH = 394

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let listener: (() => void) | undefined
let widthDescriptor: PropertyDescriptor | undefined
let rectSpy: ReturnType<typeof vi.spyOn> | undefined
let tabs: WorkspaceTab[] = []

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  listener = undefined
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  rectSpy?.mockRestore()
  if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDescriptor)
  widthDescriptor = undefined
  interfacePreference.reset()
})

function box(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() {} }
}

function session(): DesktopSession {
  return {
    subscribeTabs(next: () => void) {
      listener = next
      return () => { listener = undefined }
    },
    tabsSnapshot: () => tabs,
    async requestWorkspaceTab() { return true },
    async closeWorkspaceTab() { return true },
    async replace() { return false },
  } as unknown as DesktopSession
}

async function mountTabs(activeId: string) {
  await act(async () => {
    root!.render(<WorkspaceTabs session={session()} activeId={activeId} />)
  })
  return document.querySelector<HTMLElement>('[role="tablist"]')!
}

test('a reveal lands on a tab edge so the leading label is never cut', () => {
  const spans = Array.from({ length: 12 }, (_, index) => ({ left: index * TAB_WIDTH, width: TAB_WIDTH }))
  const target = spans[11]
  const aligned = alignedTabScrollLeft(0, LIST_WIDTH, spans, target)
  // 12 * 72 - 394 = 470; the first tab edge that shows the last tab is 504.
  expect(aligned).toBe(504)
  expect(aligned % TAB_WIDTH).toBe(0)
  const firstVisible = spans.find(span => span.left + span.width > aligned)!
  expect(firstVisible.left).toBe(aligned)
  expect(target.left + target.width).toBeLessThanOrEqual(aligned + LIST_WIDTH)
  // An aligned window with the target inside does not move.
  expect(alignedTabScrollLeft(504, LIST_WIDTH, spans, target)).toBe(504)
  // A target hidden on the left returns to its own edge.
  expect(alignedTabScrollLeft(216, LIST_WIDTH, spans, spans[0])).toBe(0)
})

test('#2957 tabs shrink to an ellipsis before the strip scrolls, and the scroll tail keeps edges reachable', async () => {
  tabs = Array.from({ length: 12 }, (_, index) => ({
    id: `doc-${index}`,
    name: index === 11 ? 'Futureox / original F-D brand Icon' : `Futureox / 本机设计 ${index + 1}`,
    persisted: true,
  }))
  widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return (this as HTMLElement).getAttribute('role') === 'tablist' ? LIST_WIDTH : 0 },
  })
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'tablist') return box(0, 0, LIST_WIDTH, 34)
    if (this.classList.contains('workspace-tab')) {
      const list = this.closest<HTMLElement>('[role="tablist"]')!
      const index = [...list.querySelectorAll<HTMLElement>('.workspace-tab')].indexOf(this)
      return box(index * TAB_WIDTH - list.scrollLeft, 0, TAB_WIDTH, 34)
    }
    return box(0, 0, 0, 0)
  })
  const list = await mountTabs('doc-11')
  expect(list.scrollLeft).toBe(504)
  expect(list.scrollLeft % TAB_WIDTH).toBe(0)
  const tail = list.querySelector<HTMLElement>('.workspace-tab-tail')!
  expect(tail.style.width).toBe(`${LIST_WIDTH - TAB_WIDTH}px`)
  const tabsAt = [...list.querySelectorAll<HTMLElement>('.workspace-tab')]
  const leading = tabsAt.find(tab => tab.getBoundingClientRect().right > 0)!
  expect(leading.getBoundingClientRect().left).toBe(0)
  expect(leading.textContent).toContain('Futureox /')
})

test('#4867 scroll and active reveal reuse ResizeObserver-cached tab widths instead of remeasuring every tab', async () => {
  tabs = Array.from({ length: 12 }, (_, index) => ({
    id: `doc-${index}`,
    name: `Futureox / 本机设计 ${index + 1}`,
    persisted: true,
  }))
  widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return (this as HTMLElement).getAttribute('role') === 'tablist' ? LIST_WIDTH : 0 },
  })
  let tabRectReads = 0
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('workspace-tab')) tabRectReads++
    if (this.getAttribute('role') === 'tablist') return box(0, 0, LIST_WIDTH, 34)
    if (this.classList.contains('workspace-tab')) {
      const list = this.closest<HTMLElement>('[role="tablist"]')!
      const index = [...list.querySelectorAll<HTMLElement>('.workspace-tab')].indexOf(this)
      return box(index * TAB_WIDTH - list.scrollLeft, 0, TAB_WIDTH, 34)
    }
    return box(0, 0, 0, 0)
  })
  const shared = session()
  await act(async () => { root!.render(<WorkspaceTabs session={shared} activeId="doc-11" />) })
  const list = document.querySelector<HTMLElement>('[role="tablist"]')!
  expect(tabRectReads).toBeGreaterThan(0)
  const initialMountReads = tabRectReads
  tabRectReads = 0
  await act(async () => {
    list.scrollLeft = 144
    list.dispatchEvent(new Event('scroll'))
    await new Promise(resolve => setTimeout(resolve, 25))
  })
  expect(tabRectReads).toBe(0)
  // Revealing another active tab uses cached spans; it must not re-read every tab width.
  await act(async () => { root!.render(<WorkspaceTabs session={shared} activeId="doc-10" />) })
  expect(tabRectReads).toBe(0)
  expect(list.scrollLeft % TAB_WIDTH).toBe(0)
  expect(initialMountReads).toBeGreaterThanOrEqual(12)
})

test('#2957 styles keep the inline document tab label on one ellipsized line', () => {
  const css = postcss.parse(readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8'))
  const declarations = (pattern: RegExp) => {
    const found: Record<string, string>[] = []
    css.walkRules(rule => {
      if (!pattern.test(rule.selector.replace(/\s+/g, ' '))) return
      found.push(Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value])))
    })
    return found
  }
  const label = declarations(/^\.workspace-tabs \[role=tab\] > span:last-child$/)
  expect(label).toHaveLength(1)
  expect(label[0]).toMatchObject({ 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' })
  const inlineTab = declarations(/^\.editor-header\[data-inline-tabs\] \.workspace-tab$/)
  expect(inlineTab).toHaveLength(1)
  expect(inlineTab[0]).toMatchObject({ flex: '0 1 auto', 'min-width': '72px' })
  const inlineLabel = declarations(/^\.editor-header\[data-inline-tabs\] \.workspace-tab > \[role="tab"\]$/)
  expect(inlineLabel).toHaveLength(1)
  expect(inlineLabel[0]).toMatchObject({ flex: '1 1 auto', 'min-width': '0' })
  const tail = declarations(/^\.workspace-tab-tail$/)
  expect(tail).toHaveLength(1)
  expect(tail[0]).toMatchObject({ flex: '0 0 auto', width: '0' })
})
