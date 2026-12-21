// @vitest-environment jsdom
// Regression tests for the Linux dev-mode follow-ups #3442, #3443 and #3444.
// The layout rules are pinned as CSS contracts; no real Linux Electron window was run.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { resetFigmaDevMode } from './figma-dev-mode'
import { DevInspector } from './DevInspector'
import { devHandoffCode } from './dev-handoff'
import { Editor } from './engine'
import * as exportApi from './export'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'
import { devUnitPreference } from './ruler-units'

const polishCss = postcss.parse(readFileSync('src/chrome-polish.css', 'utf8'))

function declarations(selector: string): Record<string, string> {
  const found: Record<string, string> = {}
  polishCss.walkRules(rule => {
    if (!rule.selectors.includes(selector)) return
    rule.walkDecls(decl => { found[decl.prop] = decl.value })
  })
  return found
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function setupDom() {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:dev-mode-test')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
}

function devDoc(): { doc: DesignDocument; rect: DesignNode } {
  const doc = blank('Dev Mode')
  const rect = node('rectangle', 0, 0, 20, 15)
  rect.name = 'Welcome to Meher Admin Dashboard'
  rect.fills = [paint('#336699')]
  rect.exportSettings = [
    { id: 'exp-1', format: 'png', scale: 1, suffix: '' },
    { id: 'exp-2', format: 'png', scale: 2, suffix: '@2x' },
  ]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

let host: HTMLDivElement | undefined
let root: Root | undefined
let editor: Editor | undefined

async function mountInspector(ed: Editor, rectId: string) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <DevInspector editor={ed} document={ed.state.doc} page={ed.state.page} selection={[rectId]} locale="zh-CN" />,
    )
  })
}

beforeEach(() => {
  setupDom()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  devUnitPreference.set('px')
  resetFigmaDevMode()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  delete (window as { coreDesktop?: unknown }).coreDesktop
  resetFigmaDevMode()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#3442 dev-mode slice rows and handoff code wrapping', () => {
  test('slice rows constrain the grid track so the export button stays inside the inspector', () => {
    expect(declarations('.dev-export ul')['grid-template-columns']).toBe('minmax(0, 1fr)')
    expect(declarations('.dev-export-row')['min-width']).toBe('0')
    expect(declarations('.dev-export-row > span')).toMatchObject({
      'flex': '1 1 auto',
      'min-width': '0',
      'overflow': 'hidden',
      'text-overflow': 'ellipsis',
      'white-space': 'nowrap',
    })
    expect(declarations('.dev-inspector .dev-export-btn')['flex']).toBe('none')
    const pre = declarations('.dev-inspector pre')
    expect(pre['white-space']).toBe('pre-wrap')
    expect(pre['overflow-wrap']).toBe('anywhere')
    expect(pre['word-break']).toBeUndefined()
  })

  test('generated code wraps at syntax punctuation without splitting identifiers or changing text', async () => {
    const { doc, rect } = devDoc()
    editor = new Editor(doc)
    await mountInspector(editor, rect.id)

    const pre = host!.querySelector<HTMLPreElement>('[data-testid="dev-generated-code"]')!
    expect(pre.textContent).toBe(devHandoffCode(editor.state.doc, editor.state.page, [rect.id], 'css', 'px').text)
    expect(pre.textContent).toContain('position:absolute;')
    expect(pre.textContent).toContain('isolation:isolate')
    const breaks = [...pre.querySelectorAll('wbr')]
    expect(breaks.length).toBeGreaterThan(0)
    for (const wbr of breaks) {
      const left = wbr.previousSibling?.textContent?.slice(-1) ?? ''
      expect(left).toMatch(/[{};:,()]/)
    }

    const langTrigger = host!.querySelector<HTMLButtonElement>('[data-testid="dev-code-lang"]')!
    await act(async () => langTrigger.click())
    const htmlOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="html"]')!
    expect(htmlOption).toBeTruthy()
    await act(async () => htmlOption.click())
    const htmlPre = host!.querySelector<HTMLPreElement>('[data-testid="dev-generated-code"]')!
    expect(htmlPre.textContent).toContain('<main class="design-scene">')
    const htmlBreaks = [...htmlPre.querySelectorAll('wbr')]
    expect(htmlBreaks.length).toBeGreaterThan(0)
    for (const wbr of htmlBreaks) {
      const left = wbr.previousSibling?.textContent?.slice(-1) ?? ''
      expect(left).toMatch(/[{};:,()]/)
    }
  })
})

describe('#3443 Sketch command search does not offer a silent Toggle Dev Mode', () => {
  test('Sketch omits panel-dev-mode while Figma lists and runs it', async () => {
    const { doc } = devDoc()
    editor = new Editor(doc)
    const base = { platform: 'mac' as const, desktop: true, figmaDraw: false, profileExplicit: true }
    const sketchEntries = commandSearchEntries(editor, { ...base, profile: 'sketch-like', uiMode: 'sketch' }, 'zh-CN')
    expect(sketchEntries.some(entry => entry.id === 'panel-dev-mode')).toBe(false)
    expect(filterCommandSearch(sketchEntries, '切换开发模式')).toEqual([])
    expect(filterCommandSearch(sketchEntries, '开发模式')).toEqual([])

    const figmaContext = { ...base, profile: 'figma-like' as const, uiMode: 'figma' as const }
    const figmaEntries = commandSearchEntries(editor, figmaContext, 'zh-CN')
    const row = figmaEntries.find(entry => entry.id === 'panel-dev-mode')!
    expect(row).toBeTruthy()
    expect(row.disabled).toBe(false)
    const panels: string[] = []
    const onPanel = (event: Event) => panels.push((event as CustomEvent<{ panel: string }>).detail.panel)
    window.addEventListener('futureox-open-panel', onPanel)
    try {
      await runCommandSearch(editor, row, figmaContext)
      expect(panels).toEqual(['dev-mode'])
    } finally {
      window.removeEventListener('futureox-open-panel', onPanel)
    }
  })

  test('Sketch dialog renders without a Toggle Dev Mode row', async () => {
    const { doc } = devDoc()
    editor = new Editor(doc)
    await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' }) })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root!.render(<CommandSearch editor={editor!} />) })
    // CommandSearch renders only while its session is open; open it through the
    // same session helper the shell uses so the Sketch list is actually mounted.
    const session = await import('./command-search-session')
    await act(async () => { session.requestCommandSearch(document.body) })
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.command-search-dialog')
      expect(found).not.toBeNull()
      return found!
    })
    expect(dialog.textContent).not.toContain('切换开发模式')
    await act(async () => { session.closeCommandSearch() })
  })
})

describe('#3444 desktop PNG slice presets follow the native save contract', () => {
  type SaveResult =
    | { status: 'ok'; saved: true; displayName: string; revealToken: string }
    | { status: 'cancelled'; saved: false; cancelled: true }
    | { status: 'error'; saved: false; message: string }

  test('waits for encoding, calls native save once with exact bytes, and reports success only after save', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9])
    const encode = deferred<exportApi.ExportImageAsset>()
    const exportSpy = vi.spyOn(exportApi, 'exportImage').mockReturnValue(encode.promise)
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const save = deferred<SaveResult>()
    const saveExportFile = vi.fn((_request: { defaultName: string; bytes: Uint8Array }) => save.promise)
    ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, saveExportFile }

    const { doc, rect } = devDoc()
    editor = new Editor(doc)
    await mountInspector(editor, rect.id)
    const button = host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-0"]')!
    await act(async () => { button.click() })
    await vi.waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(1))
    expect(button.textContent).toBe('导出中…')
    expect(anchorClick).not.toHaveBeenCalled()
    expect(saveExportFile).not.toHaveBeenCalled()
    expect(host!.querySelector('.dev-export')?.textContent).not.toContain('已导出')

    await act(async () => {
      encode.resolve({ name: 'design.png', blob: new Blob([bytes], { type: 'image/png' }) })
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(1))
    const request = saveExportFile.mock.calls[0][0]
    expect(request.defaultName).toBe('Welcome to Meher Admin Dashboard.png')
    expect(Array.from(request.bytes)).toEqual(Array.from(bytes))
    expect(anchorClick).not.toHaveBeenCalled()
    expect(host!.querySelector('.dev-export')?.textContent).not.toContain('已导出')
    expect(button.textContent).toBe('导出中…')

    await act(async () => {
      save.resolve({ status: 'ok', saved: true, displayName: 'Welcome.png', revealToken: 'tok-1' })
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(host!.querySelector('.dev-export [role="status"]')?.textContent).toBe('已导出 Welcome.png'))
    expect(anchorClick).not.toHaveBeenCalled()
    expect(button.textContent).toBe('导出')
  })

  test.each([
    { result: { status: 'cancelled', saved: false, cancelled: true } as SaveResult, role: 'status', text: '已取消导出' },
    { result: { status: 'error', saved: false, message: '磁盘已满' } as SaveResult, role: 'alert', text: '导出失败：磁盘已满' },
  ])('reports $result.status distinctly and never claims 已导出', async ({ result, role, text }) => {
    const exportSpy = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
      name: 'design.png',
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    })
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const saveExportFile = vi.fn(async () => result)
    ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, saveExportFile }

    const { doc, rect } = devDoc()
    editor = new Editor(doc)
    await mountInspector(editor, rect.id)
    const button = host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-1"]')!
    await act(async () => {
      button.click()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await vi.waitFor(() => expect(host!.querySelector(`.dev-export [role="${role}"]`)?.textContent).toBe(text))
    expect(exportSpy).toHaveBeenCalledTimes(1)
    expect(saveExportFile).toHaveBeenCalledTimes(1)
    expect(anchorClick).not.toHaveBeenCalled()
    expect(host!.querySelector('.dev-export')?.textContent).not.toContain('已导出')
    expect(button.textContent).toBe('导出')
  })

  test('keeps the browser download fallback when no desktop bridge is present', async () => {
    vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
      name: 'design.png',
      blob: new Blob([new Uint8Array([4, 5, 6])], { type: 'image/png' }),
    })
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const { doc, rect } = devDoc()
    editor = new Editor(doc)
    await mountInspector(editor, rect.id)
    const button = host!.querySelector<HTMLButtonElement>('[data-testid="dev-export-preset-0"]')!
    await act(async () => {
      button.click()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await vi.waitFor(() => expect(host!.querySelector('.dev-export [role="status"]')?.textContent)
      .toBe('已导出 Welcome to Meher Admin Dashboard.png'))
    expect(anchorClick).toHaveBeenCalledTimes(1)
  })
})
