// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { freezeOwnedDocument, pagedDocument, projectionShape } from './immutable-document'
import { producePoseDocument } from './pose-document'
import { movePreviewOffset, movePreviewPlan, retainedSvgMove, supportsEditPreview } from './edit-preview'
import { planBatchRename, safeRegex } from './batch-rename'
import { AppSuggestionInput } from './AppSuggestionInput'
import { PluginsSettingsPanel } from './PluginsSettingsPanel'
import type { Editor } from './engine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
})

function makePagedDoc(count = 600) {
  const doc = blank()
  const page = doc.pages[0]
  for (let i = 0; i < count; i++) {
    const item = node('rectangle', i * 10, 0, 20, 20)
    doc.nodes[item.id] = item
    page.children.push(item.id)
  }
  freezeOwnedDocument(doc)
  const base = doc
  const targetId = page.children[count - 1]!
  const moved = producePoseDocument(base, { [targetId]: { transform: [1, 0, 0, 1, 9999, 42] } })!
  expect(pagedDocument(moved)).toBe(true)
  return { base, moved, targetId }
}

describe('paged projection zero-materialization hot paths', () => {
  test('supportsEditPreview, retainedSvgMove and movePreviewOffset keep paged tables lazy', () => {
    const { base, moved, targetId } = makePagedDoc(600)
    const pageId = base.pages[0].id
    expect(supportsEditPreview(moved, pageId)).toBe(true)
    expect(projectionShape(moved, base)?.materialized).toBe(false)

    const retained = retainedSvgMove(moved, pageId, [targetId])
    expect(retained?.id).toBe(targetId)
    expect(projectionShape(moved, base)?.materialized).toBe(false)

    const plan = movePreviewPlan(base, pageId, [targetId])
    expect(plan).not.toBeNull()
    const moved2 = producePoseDocument(moved, { [targetId]: { transform: [1, 0, 0, 1, 10025, 50] } })!
    const offset = movePreviewOffset(plan!, moved2)
    expect(offset).toEqual({ x: 10025 - 5990, y: 50 })
    expect(projectionShape(moved2, base)?.materialized).toBe(false)
  })
})

describe('#6494 batch-rename safeRegex & AppSuggestionInput fixes', () => {
  test('safeRegex rejects dot-wildcard ReDoS, named backreferences, and empty-group resets instantaneously', () => {
    expect(safeRegex('.*a+.*a+.*a+.*a+.*a+X')).toBe(false)
    expect(safeRegex('a+(?:)a+(?:)a+(?:)a+X')).toBe(false)
    expect(safeRegex('a+(?=a)a+X')).toBe(false)
    expect(safeRegex('(?<g>a+)\\k<g>')).toBe(false)
    expect(safeRegex('.*.*')).toBe(false)
    expect(safeRegex('.+\\w+')).toBe(false)
    expect(safeRegex('^Layer\\s+\\d+$')).toBe(true)
    expect(safeRegex('Icon\\.(small|large)')).toBe(true)

    const doc = blank()
    const item = node('rectangle', 0, 0, 20, 20)
    item.name = 'a'.repeat(38)
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
    const t0 = performance.now()
    expect(() => planBatchRename(doc, doc.pages[0].id, [item.id], {
      find: '.*a+.*a+.*a+.*a+.*a+X',
      replace: 'Z',
      useRegex: true,
    })).toThrow()
    expect(performance.now() - t0).toBeLessThan(100)
  })

  test('AppSuggestionInput avoids ghost-open Escape swallow and honors readOnly', async () => {
    const parentEscape = vi.fn()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <div onKeyDown={e => { if (e.key === 'Escape') parentEscape() }}>
          <AppSuggestionInput aria-label="Font" suggestions={['Inter', 'Roboto']} />
          <AppSuggestionInput aria-label="ReadOnlyInput" readOnly suggestions={['Inter', 'Roboto']} defaultValue="Fixed" />
        </div>,
      )
    })
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Font"]')!
    await act(async () => { input.focus(); input.click() })
    expect(input.getAttribute('aria-expanded')).toBe('true')
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      nativeSetter.call(input, 'NoSuchFontXYZ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.getAttribute('aria-controls')).toBeNull()
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(parentEscape).toHaveBeenCalledTimes(1)

    const roInput = document.querySelector<HTMLInputElement>('input[aria-label="ReadOnlyInput"]')!
    await act(async () => { roInput.focus(); roInput.click() })
    expect(roInput.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  test('PluginsSettingsPanel.updateAll reports catalog/install failures explicitly instead of claiming up-to-date', async () => {
    localStorage.setItem('futureox.plugin-catalog.installed.v1', JSON.stringify({ 'figma:p1': 'Demo' }))
    const prevDesktop = (window as { coreDesktop?: unknown }).coreDesktop
    ;(window as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      plugins: {
        list: async () => ({ status: 'ok', plugins: [], safeMode: false }),
        catalog: async () => ({ status: 'error', message: 'Offline catalog error' }),
        installCatalog: async () => ({ status: 'error', message: 'Install failed' }),
      },
    }
    try {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<PluginsSettingsPanel editor={{} as Editor} />)
      })
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="plugins-update-all"]')!
      await act(async () => { btn.click() })
      const alertText = document.querySelector('[role="alert"]')?.textContent ?? ''
      expect(alertText).toMatch(/Failed to query plugin catalog|读取插件目录失败/)
      expect(alertText).not.toContain('Offline catalog error')
      expect(document.querySelector('[role="status"]')?.textContent ?? '').not.toMatch(/All plugins are up to date|所有插件均为最新版本/)
    } finally {
      ;(window as { coreDesktop?: unknown }).coreDesktop = prevDesktop
      localStorage.removeItem('futureox.plugin-catalog.installed.v1')
    }
  })
})
