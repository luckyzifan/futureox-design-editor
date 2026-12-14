// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { blank } from './model'
import { interfacePreference } from './interface-preference'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'

const modalSystem = postcss.parse(readFileSync(new FileURL('./modal-system.css', import.meta.url), 'utf8'))

function declarations(selector: string) {
  const found: Record<string, string>[] = []
  modalSystem.walkRules(rule => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== selector) return
    found.push(Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value])))
  })
  return found
}

const LONG_NAME = 'Futureox Design / 本机设计 / 一个非常长的文档名称-that-keeps-going-for-a-while.sketch'

let mount: HTMLDivElement
let root: Root

function render() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
  }
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    })
  }
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
}

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  mount?.remove()
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#3048 the history title bar shrinks and ellipsizes its badge before the buttons', () => {
  const title = declarations('.dialog-header-title')
  expect(title).toHaveLength(1)
  expect(title[0]).toMatchObject({ display: 'flex', 'min-width': '0', overflow: 'hidden' })

  const headings = declarations('.dialog-header-title > h2, .dialog-header-title > strong')
  expect(headings).toHaveLength(1)
  expect(headings[0]).toMatchObject({ flex: '0 1 auto', 'min-width': '0' })

  const badge = declarations('.dialog-header-title > .dialog-badge')
  expect(badge).toHaveLength(1)
  expect(badge[0]).toMatchObject({ flex: '0 1 auto', 'min-width': '0', 'max-width': 'min(240px, 50%)', overflow: 'hidden' })

  const badgeText = declarations('.dialog-header-title > .dialog-badge > .dialog-badge-text')
  expect(badgeText).toHaveLength(1)
  expect(badgeText[0]).toMatchObject({
    'min-width': '0',
    overflow: 'hidden',
    'text-overflow': 'ellipsis',
    'white-space': 'nowrap',
  })
})

test('#3048 version history wraps the document name in a truncating badge', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  render()
  const historyApi = await import('./document-history')
  vi.spyOn(historyApi, 'createDocumentHistory').mockReturnValue({
    route: 'browser',
    list: async () => ({ entries: [], hasMore: false }),
    load: async () => null,
    restore: async () => null,
  } as never)

  await act(async () => {
    root.render(
      <DocumentHistoryDialog
        documentId="doc-1"
        documentName={LONG_NAME}
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={() => {}}
      />,
    )
  })
  await act(async () => { await Promise.resolve() })

  const header = mount.querySelector<HTMLElement>('.dialog-header')!
  const title = header.querySelector<HTMLElement>(':scope > .dialog-header-title')!
  const badge = title.querySelector<HTMLElement>(':scope > .dialog-badge')!
  expect(badge).not.toBeNull()
  expect(badge.getAttribute('title')).toBe(LONG_NAME)
  const text = badge.querySelector<HTMLElement>(':scope > .dialog-badge-text')!
  expect(text).not.toBeNull()
  expect(text.textContent).toBe(LONG_NAME)

  // The badge and its ellipsized text stay the only name node in the title, and
  // every title-bar control still follows it as a sibling of the title group.
  expect(title.querySelectorAll('.dialog-badge')).toHaveLength(1)
  const controls = [...header.querySelectorAll<HTMLButtonElement>(':scope > button')]
  expect(controls.length).toBeGreaterThan(0)
  expect(controls.every(button => !title.contains(button))).toBe(true)
})
