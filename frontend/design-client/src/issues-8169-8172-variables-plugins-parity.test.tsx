// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import postcss, { type Declaration, type Rule } from 'postcss'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { DesktopBridge } from './desktop'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank } from './model'
import { PluginPanel } from './plugins/PluginPanel'
import { VariablesWorkspace } from './VariablesWorkspace'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title = 'Issues 8169/8172') {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

async function renderView(element: ReactElement) {
  if (!mount) {
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  }
  await act(async () => {
    root?.render(element)
    await Promise.resolve()
  })
  return mount
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function cssRuleDecls(cssRel: string, selector: string): Record<string, string> {
  const ast = postcss.parse(readFileSync(new URL(cssRel, import.meta.url), 'utf8'))
  const wanted = selector.replace(/\s+/g, ' ').trim()
  const out: Record<string, string> = {}
  ast.walkRules((rule: Rule) => {
    if (!rule.selectors.some(sel => sel.replace(/\s+/g, ' ').trim() === wanted)) return
    rule.walkDecls((decl: Declaration) => { out[decl.prop] = decl.value })
  })
  return out
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  resetFigmaDevMode()
  Element.prototype.scrollIntoView = vi.fn()
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  mount = undefined
  for (const ed of editors.splice(0)) ed.dispose()
  resetFigmaDevMode()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('#8169 Local Variables Floating Window Empty State & Header/Sidebar Parity', () => {
  test('AC1: floating header exposes sidebar collapse toggle, expand toggle, and standard × close while removing redundant return/undo/redo text buttons and keeping Cmd+Z/Shift+Cmd+Z', async () => {
    const editor = makeEditor('Floating header')
    const onClose = vi.fn()
    const onToggleFloating = vi.fn()
    const view = await renderView(
      <VariablesWorkspace editor={editor} floating onToggleFloating={onToggleFloating} onClose={onClose} />,
    )

    const toolbar = view.querySelector<HTMLElement>('.variables-toolbar')!
    expect(toolbar).not.toBeNull()
    expect(toolbar.querySelector('.variables-return')).toBeNull()
    const toolbarButtonTexts = [...toolbar.querySelectorAll('button')].map(b => b.textContent?.trim() ?? '')
    expect(toolbarButtonTexts).not.toContain('返回画布')
    expect(toolbarButtonTexts).not.toContain('撤销')
    expect(toolbarButtonTexts).not.toContain('重做')

    const sidebarToggle = toolbar.querySelector<HTMLButtonElement>('[data-testid="variables-sidebar-toggle"]')!
    const expandBtn = toolbar.querySelector<HTMLButtonElement>('.variables-size-toggle')!
    const closeBtn = toolbar.querySelector<HTMLButtonElement>('[data-testid="variables-close-btn"]')!
    expect(sidebarToggle).not.toBeNull()
    expect(expandBtn).not.toBeNull()
    expect(closeBtn).not.toBeNull()
    expect(sidebarToggle.getAttribute('aria-expanded')).toBe('true')
    expect(view.querySelector('aside')).not.toBeNull()

    // Collapse & re-expand left collections sidebar
    await act(async () => { sidebarToggle.click() })
    expect(sidebarToggle.getAttribute('aria-expanded')).toBe('false')
    expect(view.querySelector('aside')).toBeNull()
    expect(view.querySelector('.variables-layout')?.getAttribute('data-sidebar-collapsed')).toBe('true')
    await act(async () => { sidebarToggle.click() })
    expect(sidebarToggle.getAttribute('aria-expanded')).toBe('true')
    expect(view.querySelector('aside')).not.toBeNull()

    // Create variable via empty state CTA, then verify Cmd+Z / Shift+Cmd+Z undo & redo inside floating window
    await act(async () => { view.querySelector<HTMLButtonElement>('[data-testid="variables-empty-create"]')!.click() })
    expect(Object.keys(editor.state.doc.designSystem?.collections ?? {})).toHaveLength(1)
    expect(Object.keys(editor.state.doc.designSystem?.variables ?? {})).toHaveLength(1)

    const panel = view.querySelector<HTMLElement>('.variables-panel')!
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(Object.keys(editor.state.doc.designSystem?.collections ?? {})).toHaveLength(0)

    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(Object.keys(editor.state.doc.designSystem?.collections ?? {})).toHaveLength(1)

    // Clicking × closes floating window; clicking expand toggles floating
    await act(async () => { expandBtn.click() })
    expect(onToggleFloating).toHaveBeenCalledTimes(1)
    await act(async () => { closeBtn.click() })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Expanded (non-floating) workspace distinguishes return-to-canvas semantics
    await renderView(
      <VariablesWorkspace editor={editor} floating={false} onToggleFloating={onToggleFloating} onClose={onClose} />,
    )
    expect(view.querySelector('.variables-return')).not.toBeNull()
    expect(view.querySelector('[data-testid="variables-close-btn"]')).toBeNull()
  })

  test('AC2: empty state renders direct + Create and local JSON Import CTAs with atomic commit, rollback on invalid JSON, and EN/ZH localization', async () => {
    const editor = makeEditor('Empty state CTAs')
    const view = await renderView(
      <VariablesWorkspace editor={editor} floating onToggleFloating={() => {}} onClose={() => {}} />,
    )

    const empty = view.querySelector<HTMLElement>('[data-testid="variables-empty-state"]')!
    expect(empty).not.toBeNull()
    const createBtn = empty.querySelector<HTMLButtonElement>('[data-testid="variables-empty-create"]')!
    const importBtn = empty.querySelector<HTMLButtonElement>('[data-testid="variables-empty-import"]')!
    const importInput = empty.querySelector<HTMLInputElement>('[data-testid="variables-empty-import-input"]')!
    expect(createBtn.textContent?.trim()).toBe('新建变量')
    expect(importBtn.textContent?.trim()).toBe('导入本地变量…')

    // Invalid JSON fails closed atomically with ZERO orphan collections
    const badFile = new File(['{ not valid json'], 'broken.tokens.json', { type: 'application/json' })
    Object.defineProperty(badFile, 'text', { value: async () => '{ not valid json' })
    Object.defineProperty(importInput, 'files', { configurable: true, value: [badFile] })
    await act(async () => {
      importInput.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(view.querySelector('[role="alert"]')).not.toBeNull()
    expect(Object.keys(editor.state.doc.designSystem?.collections ?? {})).toHaveLength(0)

    // Valid local W3C DTCG JSON imports atomically into a new collection derived from filename
    const validJson = JSON.stringify({
      brand: {
        primary: { $type: 'color', $value: '#0d99ff' },
      },
      spacing: {
        base: { $type: 'number', $value: 16 },
      },
    })
    const goodFile = new File([validJson], 'DesignTokens.tokens.json', { type: 'application/json' })
    Object.defineProperty(goodFile, 'text', { value: async () => validJson })
    Object.defineProperty(importInput, 'files', { configurable: true, value: [goodFile] })
    await act(async () => {
      importInput.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    const cols = Object.values(editor.state.doc.designSystem?.collections ?? {})
    const vars = Object.values(editor.state.doc.designSystem?.variables ?? {})
    expect(cols).toHaveLength(1)
    expect(cols[0].name).toBe('DesignTokens')
    expect(vars.map(v => v.name).sort()).toEqual(['brand/primary', 'spacing/base'])

    // Single undo removes both the created collection and imported tokens cleanly
    await act(async () => { editor.undo() })
    expect(Object.keys(editor.state.doc.designSystem?.collections ?? {})).toHaveLength(0)

    // Verify English locale empty state copy & Dev Mode read-only disablement
    await act(async () => {
      interfacePreference.set({ locale: 'en' })
      setFigmaDevMode(true)
    })
    expect(view.querySelector('[data-testid="variables-empty-state"] strong')?.textContent).toBe('No variables created in this file')
    expect(view.querySelector<HTMLButtonElement>('[data-testid="variables-empty-create"]')?.disabled).toBe(true)
    expect(view.querySelector<HTMLButtonElement>('[data-testid="variables-empty-import"]')?.disabled).toBe(true)
  })

  test('AC3: Collections sidebar replaces persistent two-step form with header + one-click icon button and inline rename', async () => {
    const editor = makeEditor('Collections sidebar')
    const onClose = vi.fn()
    const view = await renderView(
      <VariablesWorkspace editor={editor} floating onToggleFloating={() => {}} onClose={onClose} />,
    )

    // No persistent two-step collection-name textbox or submit button
    expect(view.querySelector('.variables-create')).toBeNull()
    expect(view.querySelector('input[placeholder="集合名称"]')).toBeNull()
    expect(view.querySelector('.variables-collections-heading')?.textContent).toBe('集合')

    // Click + creates a collection immediately and opens focused inline rename input
    const plusBtn = view.querySelector<HTMLButtonElement>('[data-testid="variables-create-collection"]')!
    expect(plusBtn).not.toBeNull()
    await act(async () => { plusBtn.click() })
    expect(Object.keys(editor.state.doc.designSystem?.collections ?? {})).toHaveLength(1)
    const inlineInput = view.querySelector<HTMLInputElement>('[data-testid="variables-collection-inline-rename"]')!
    expect(inlineInput).not.toBeNull()
    expect(document.activeElement).toBe(inlineInput)

    // Type new name and press Enter to commit
    await act(async () => { setInputValue(inlineInput, 'Brand Tokens') })
    await act(async () => {
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(view.querySelector('[data-testid="variables-collection-inline-rename"]')).toBeNull()
    expect(Object.values(editor.state.doc.designSystem!.collections).map(c => c.name)).toEqual(['Brand Tokens'])

    // Click + again creates a second collection; pressing Escape cancels inline rename WITHOUT closing floating window
    await act(async () => { plusBtn.click() })
    const secondInput = view.querySelector<HTMLInputElement>('[data-testid="variables-collection-inline-rename"]')!
    expect(secondInput).not.toBeNull()
    await act(async () => { setInputValue(secondInput, 'Temporary') })
    await act(async () => {
      secondInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(view.querySelector('[data-testid="variables-collection-inline-rename"]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(Object.values(editor.state.doc.designSystem!.collections).map(c => c.name)).toEqual(['Brand Tokens', 'Collection'])
  })
})

describe('#8172 Local Plugin Manager Popover Parity', () => {
  test('AC1: Figma mode renders bottom-anchored non-blocking compact popover while Sketch keeps centered layout', async () => {
    const editor = makeEditor('Plugin popover anchor')
    const desktop = {
      plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }) },
    } as unknown as DesktopBridge

    const view = await renderView(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />)
    const backdrop = view.querySelector<HTMLElement>('.plugin-panel-backdrop')!
    const dialog = view.querySelector<HTMLElement>('.plugin-panel')!
    expect(backdrop.classList.contains('is-bottom-popover')).toBe(true)
    expect(backdrop.classList.contains('is-modal')).toBe(false)
    expect(backdrop.getAttribute('data-popover-anchor')).toBe('bottom')
    expect(dialog.getAttribute('aria-modal')).toBe('false')

    expect(cssRuleDecls('./plugins/plugin-panel.css', '.plugin-panel-backdrop.is-bottom-popover')).toMatchObject({
      'align-items': 'flex-end',
      'justify-content': 'center',
      'pointer-events': 'none',
    })
    expect(cssRuleDecls('./plugins/plugin-panel.css', '.plugin-panel-backdrop.is-bottom-popover > .plugin-panel')).toMatchObject({
      width: 'min(380px, calc(100vw - 32px))',
      'max-height': 'min(460px, calc(100dvh - 96px))',
    })

    // Switching to Sketch keeps standard centered dialog
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(backdrop.classList.contains('is-bottom-popover')).toBe(false)
    expect(backdrop.getAttribute('data-popover-anchor')).toBeNull()
  })

  test('AC2: installed panel has instant search filtering local plugins & archive commands and removes online Discover/下载 tab', async () => {
    const editor = makeEditor('Plugin search & offline')
    const catalog = vi.fn(async () => ({ status: 'ok' as const, source: 'figma' as const, items: [], truncated: false, fetchedAt: 1 }))
    const grantA = '00000000-0000-4000-8000-000000008171'
    const grantB = '00000000-0000-4000-8000-000000008172'
    const manifestA = JSON.stringify({
      name: 'Icon Grid Helper', id: 'local.icon.grid', api: '1.0.0', main: 'code.js', editorType: ['figma'],
      menu: [{ name: 'Align SVG Paths', command: 'align-svg' }],
    })
    const manifestB = JSON.stringify({
      name: 'Color Palette Export', id: 'local.palette', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    })
    const desktop = {
      plugins: {
        list: async () => ({
          status: 'ok' as const,
          plugins: [
            { grant: grantA, manifestText: manifestA },
            { grant: grantB, manifestText: manifestB },
          ],
        }),
        catalog,
        pick: async () => ({ status: 'cancelled' as const }),
        showFolder: async () => ({ status: 'ok' as const }),
      },
    } as unknown as DesktopBridge
    const onClose = vi.fn()

    const view = await renderView(<PluginPanel editor={editor} desktop={desktop} open onClose={onClose} />)
    await vi.waitFor(() => expect(view.querySelectorAll('.plugin-local-list li')).toHaveLength(2))

    // Pure-local offline: no Discover / 下载 tab and catalog is never called
    expect(view.querySelector('[data-testid="plugin-tab-discover"]')).toBeNull()
    expect([...view.querySelectorAll('button')].some(b => b.textContent === '下载' || b.textContent === 'Discover')).toBe(false)
    expect(catalog).not.toHaveBeenCalled()

    // Instant search bar inside #plugin-panel-installed filters by name and command
    const search = view.querySelector<HTMLInputElement>('#plugin-panel-installed [data-testid="plugin-installed-search"]')!
    expect(search).not.toBeNull()
    await act(async () => { setInputValue(search, 'align svg') })
    expect([...view.querySelectorAll('.plugin-local-list li span')].map(el => el.textContent)).toEqual(['Icon Grid Helper'])

    // Escape while search input has text clears query first without closing panel
    await act(async () => {
      search.focus()
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(search.value).toBe('')
    expect(onClose).not.toHaveBeenCalled()
    expect(view.querySelectorAll('.plugin-local-list li')).toHaveLength(2)

    // Also filters commands inside a locally loaded .zip/.figma multi-command archive
    const archiveBytes = zipSync({
      'manifest.json': strToU8(JSON.stringify({
        name: 'Local Multi', id: 'local.multi.8172', api: '1.0.0', main: 'code.js', editorType: ['figma'],
        menu: [
          { name: 'Generate Tokens', command: 'gen-tokens' },
          { name: 'Lint Spacing', command: 'lint-spacing' },
        ],
      })),
      'code.js': strToU8('figma.closePlugin()'),
    })
    const archiveInput = view.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')!
    const archiveFile = { name: 'local-multi.figma', arrayBuffer: async () => archiveBytes.slice().buffer }
    Object.defineProperty(archiveInput, 'files', { configurable: true, value: [archiveFile] })
    await act(async () => { archiveInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await vi.waitFor(() => expect(view.querySelector('.plugin-command-list')).not.toBeNull())
    await act(async () => { setInputValue(search, 'lint') })
    const filteredCmds = [...view.querySelectorAll('.plugin-command-list li button')].map(b => b.textContent)
    expect(filteredCmds).toEqual(['Lint Spacing'])
  })

  test('AC3: default user panel hides API coverage matrix, console toggle, sample plugin, and idle Stop button until explicit Development entry or running state', async () => {
    const editor = makeEditor('Plugin dev tools isolation')
    const grant = '00000000-0000-4000-8000-000000008173'
    const manifestText = JSON.stringify({
      name: 'Stay Running', id: 'local.stay.running', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    })
    const desktop = {
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
        read: async () => ({ status: 'ok' as const, files: { 'code.js': "figma.on('selectionchange', () => {}); figma.notify('running')" } }),
        openUi: async () => ({ status: 'ok' as const }),
        closeUi: async () => ({ status: 'ok' as const }),
        onUiMessage: () => () => {},
        onUiClosed: () => () => {},
        onUiNotice: () => () => {},
      },
    } as unknown as DesktopBridge

    const view = await renderView(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />)
    await vi.waitFor(() => expect(view.textContent).toContain('Stay Running'))

    // Default main panel is pure designer UI: zero internal diagnostics or debug buttons
    expect(view.textContent).not.toContain('API 覆盖')
    expect(view.querySelector('.plugin-coverage-table')).toBeNull()
    expect(view.querySelector('[data-testid="plugin-toggle-console"]')).toBeNull()
    expect(view.querySelector('[data-testid="plugin-run-sample"]')).toBeNull()
    expect(view.querySelector('[data-testid="plugin-stop-btn"]')).toBeNull()
    expect(view.querySelector('[data-testid="plugin-dev-tools"]')).toBeNull()

    // Explicit Development toggle reveals engineering tools (console toggle, sample plugin, API coverage)
    const devToggle = view.querySelector<HTMLButtonElement>('[data-testid="plugin-dev-tools-toggle"]')!
    expect(devToggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { devToggle.click() })
    expect(devToggle.getAttribute('aria-expanded')).toBe('true')
    expect(view.querySelector('[data-testid="plugin-dev-tools"]')).not.toBeNull()
    expect(view.querySelector('[data-testid="plugin-toggle-console"]')).not.toBeNull()
    expect(view.querySelector('[data-testid="plugin-run-sample"]')).not.toBeNull()
    expect(view.querySelector('.plugin-coverage-table')).not.toBeNull()

    // Console opens when toggled inside Development
    await act(async () => { view.querySelector<HTMLButtonElement>('[data-testid="plugin-toggle-console"]')!.click() })
    expect(view.querySelector('[data-testid="plugin-console"]')).not.toBeNull()

    // Collapse Development again -> internal diagnostics removed from DOM
    await act(async () => { devToggle.click() })
    expect(view.querySelector('.plugin-coverage-table')).toBeNull()
    expect(view.querySelector('[data-testid="plugin-run-sample"]')).toBeNull()

    // Running a plugin surfaces Stop plugin button immediately and hides it again once stopped
    const runBtn = [...view.querySelectorAll<HTMLButtonElement>('.plugin-local-list button')].find(b => b.textContent === '运行')!
    await act(async () => { runBtn.click() })
    await vi.waitFor(() => expect(view.querySelector('[data-testid="plugin-stop-btn"]')).not.toBeNull())
    await act(async () => { view.querySelector<HTMLButtonElement>('[data-testid="plugin-stop-btn"]')!.click() })
    expect(view.querySelector('[data-testid="plugin-stop-btn"]')).toBeNull()
  })
})
