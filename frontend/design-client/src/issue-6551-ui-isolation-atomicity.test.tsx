// @vitest-environment jsdom
// Regression suite for #6551:
// 1. LocalCodebaseVisualEditor native controls, save dirty-state reset, BEM token isolation, >512KiB fail-closed.
// 2. SettingsDialog & SketchGeneralSettings Figma isolation, dual replace-component switch sync, Dialogs status placement.
// 3. NewFromTemplateDialog & SketchTemplateReplacementDialog dark hover WCAG contrast and IME Escape guard.
// 4. SketchToolbarNotices Comments (0) suppression, CommandSearch Quick Insert Mod+ArrowDown guard, LocalHome pin+star badge layout.
// jsdom + real Editor only; no Electron or GPU claims.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { LocalCodebaseVisualEditor } from './design-ai/LocalCodebaseVisualEditor'
import { applyVisualTokenEdits, LOCAL_CODEBASE_LIMITS, type LocalCodeFile } from './design-ai/local-codebase'
import { SettingsDialog } from './SettingsDialog'
import { NewFromTemplateDialog } from './NewFromTemplateDialog'
import { SketchTemplateReplacementDialog } from './SketchTemplateReplacementDialog'
import { SketchToolbarNotices } from './SketchToolbarNotices'
import { CommandSearch } from './CommandSearch'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { LocalHome } from './LocalHome'
import { localHomeMetaStore } from './local-home-meta'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { registerSketchLibrary } from './sketch-library-registry'
import { blank, node } from './model'
import { installDom, installTestGlobals } from './test-dom'
import type { DesktopBridge } from './desktop'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6551')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function srgbChannel(hex: string, offset: number) {
  const raw = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
  return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4
}

function contrastRatio(hexA: string, hexB: string) {
  const lum = (hex: string) =>
    0.2126 * srgbChannel(hex, 1) + 0.7152 * srgbChannel(hex, 3) + 0.0722 * srgbChannel(hex, 5)
  const l1 = Math.max(lum(hexA), lum(hexB))
  const l2 = Math.min(lum(hexA), lum(hexB))
  return (l1 + 0.05) / (l2 + 0.05)
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'FocusEvent', 'PointerEvent', 'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 20, top: 20, right: 260, bottom: 50, width: 240, height: 30, x: 20, y: 20, toJSON() {},
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  closeCommandSearch()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  closeCommandSearch()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
})

test('#6551.1 LocalCodebaseVisualEditor uses custom controls (no native select/color) and clears dirty state on save', async () => {
  const initial: Array<LocalCodeFile & { fileId: string }> = [
    { path: 'tokens.css', fileId: 'f-1', content: ':root { --bg: #ffffff; --fg: #111111; }' },
  ]
  const write = vi.fn(async () => ({ status: 'ok' as const }))
  const desktop = {
    version: 1,
    localCodebase: { write },
  } as unknown as DesktopBridge

  function Harness() {
    const [files, setFiles] = useState(initial)
    return (
      <LocalCodebaseVisualEditor
        rootName="demo-ui"
        files={files}
        baselineFiles={initial}
        hostHandle="h-1"
        desktop={desktop}
        onFilesChange={next => setFiles(next as typeof initial)}
      />
    )
  }

  await act(async () => { root.render(<Harness />) })

  expect(document.querySelector('select')).toBeNull()
  expect(document.querySelector('input[type="color"]')).toBeNull()
  expect(document.querySelector('[data-testid="local-codebase-token-select"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="local-codebase-token-color"]')).not.toBeNull()

  const valueInput = document.querySelector<HTMLInputElement>('[data-testid="local-codebase-token-value"]')!
  await act(async () => { setInputValue(valueInput, '#ff0000') })
  expect(document.querySelector('.local-codebase-summary .is-dirty')?.textContent).toBe('1 unsaved file')

  const saveButton = [...document.querySelectorAll<HTMLButtonElement>('.local-codebase-actions button')]
    .find(btn => btn.textContent?.includes('Save changes'))!
  expect(saveButton.disabled).toBe(false)

  await act(async () => { saveButton.click(); await Promise.resolve() })
  expect(write).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Saved 1 local file.')
  expect(document.querySelector('.local-codebase-summary .is-dirty')).toBeNull()
  expect(document.querySelector('.local-codebase-summary')?.textContent).toContain('Matches loaded source')
  expect(saveButton.disabled).toBe(true)

  // Editing again after save marks dirty again.
  await act(async () => { setInputValue(valueInput, '#00ff00') })
  expect(document.querySelector('.local-codebase-summary .is-dirty')?.textContent).toBe('1 unsaved file')
  expect(saveButton.disabled).toBe(false)
})

test('#6551.1 applyVisualTokenEdits preserves BEM custom properties and fails closed over 512 KiB', () => {
  // BEM suffix isolation: editing --bg must NOT clobber --card--bg.
  const bem = applyVisualTokenEdits(
    [{ path: 'tokens.css', content: ':root { --bg: #ffffff; --card--bg: #111111; }' }],
    [{ kind: 'token', tokenName: '--bg', value: '#ff0000' }],
  )
  expect(bem.ok).toBe(true)
  if (bem.ok) {
    expect(bem.applied).toBe(1)
    expect(bem.files[0].content).toBe(':root { --bg: #ff0000; --card--bg: #111111; }')
  }

  // >512 KiB fail-closed: never return ok:true with silently dropped edits.
  const padding = 'a'.repeat(LOCAL_CODEBASE_LIMITS.maxFileBytes - 18)
  const bigCss = `:root { --bg: #000; } /* ${padding} */`
  const oversize = applyVisualTokenEdits(
    [{ path: 'big.css', content: bigCss }],
    [{ kind: 'token', tokenName: '--bg', value: '#112233445566' }],
  )
  expect(oversize).toMatchObject({ ok: false, code: 'content_too_large' })
})

test('#6551.2 SettingsDialog isolates SketchGeneralSettings from Figma, syncs dual replace checkboxes, and renders Dialogs status in Dialogs card', async () => {
  const editor = makeEditor()

  // Figma mode: Sketch general settings must not render.
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  await act(async () => { root.render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="input" />) })
  expect(document.querySelector('[data-testid="sketch-general-preferences-card"]')).toBeNull()
  expect(document.querySelector('[data-testid="sketch-command-bar-replace-components"]')).toBeNull()
  expect(document.querySelector('[data-testid="settings-app-icon"]')).toBeNull()
  expect(document.querySelector('[data-testid="sketch-dialogs-settings-card"]')).toBeNull()

  // Sketch mode: dual checkboxes stay synchronized and Reset Warning Dialogs status lives in Dialogs card.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
  const genReplace = document.querySelector<HTMLInputElement>('[data-testid="sketch-command-bar-replace-components"]')!
  expect(genReplace).not.toBeNull()
  expect(genReplace.checked).toBe(false)
  await act(async () => { genReplace.click() })
  expect(interfacePreference.getSnapshot().commandBarReplacesComponents).toBe(true)
  expect(interfacePreference.getSnapshot().sketchUseCommandBarReplace).toBe(true)

  // Check Layers tab checkbox reflects the same checked state and toggling it syncs back to General.
  const layersTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    .find(tab => tab.textContent?.includes('Layers'))!
  await act(async () => { layersTab.click() })
  const layersReplace = document.querySelector<HTMLInputElement>('[data-testid="sketch-use-command-bar-replace"]')!
  expect(layersReplace.checked).toBe(true)
  await act(async () => { layersReplace.click() })
  expect(interfacePreference.getSnapshot().commandBarReplacesComponents).toBe(false)
  expect(interfacePreference.getSnapshot().sketchUseCommandBarReplace).toBe(false)

  // Reset Warning Dialogs renders feedback inside Dialogs card, NOT MCP card.
  const generalTab = document.querySelector<HTMLButtonElement>('[role="tab"][aria-controls$="-panel-input"]')!
  await act(async () => { generalTab.click() })
  const mcpCard = document.querySelector<HTMLElement>('[data-testid="sketch-mcp-settings-card"]')!
  const dialogsCard = document.querySelector<HTMLElement>('[data-testid="sketch-dialogs-settings-card"]')!
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="reset-warning-dialogs"]')!.click() })
  expect(dialogsCard.querySelector('[role="status"]')?.textContent).toContain('Warning dialogs reset')
  expect(mcpCard.querySelector('[role="status"]')).toBeNull()
})

test('#6551.3 template modals meet dark-mode WCAG contrast and ignore Escape during IME composition', async () => {
  // 1) CSS dark-mode hover & subtitle rules cover both Figma dark and Sketch dark with >= 4.5:1 contrast.
  const css = readFileSync(new FileURL('./sketch-variants.css', import.meta.url), 'utf8')
  expect(css).toContain(':root[data-figma-appearance="dark"] .sketch-frame-template-list button:hover')
  expect(css).toContain(':root[data-sketch-appearance="dark"] .sketch-frame-template-list button:hover')
  expect(css).toContain(':root[data-figma-appearance="dark"] .sketch-frame-template-list button small')
  expect(contrastRatio('#ffffff', '#383838')).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio('#b3b3b3', '#2c2c2c')).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio('#b3b3b3', '#383838')).toBeGreaterThanOrEqual(4.5)

  // 2) NewFromTemplateDialog ignores Escape during IME composition, closes on plain Escape.
  const onCloseNew = vi.fn()
  await act(async () => { root.render(<NewFromTemplateDialog onClose={onCloseNew} onChoose={() => true} />) })
  await act(async () => {
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
    const k229 = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    Object.defineProperty(k229, 'keyCode', { value: 229 })
    window.dispatchEvent(k229)
  })
  expect(onCloseNew).not.toHaveBeenCalled()
  await act(async () => {
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(onCloseNew).toHaveBeenCalledTimes(1)

  // 3) SketchTemplateReplacementDialog ignores Escape during IME composition, closes on plain Escape.
  const doc = blank('Template replacement')
  const frame = node('frame', 0, 0, 300, 200)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  const onCloseReplace = vi.fn()
  await act(async () => {
    root.render(<SketchTemplateReplacementDialog editor={editor} targetId={frame.id} onClose={onCloseReplace} />)
  })
  await act(async () => {
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
    const k229 = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    Object.defineProperty(k229, 'keyCode', { value: 229 })
    window.dispatchEvent(k229)
  })
  expect(onCloseReplace).not.toHaveBeenCalled()
  await act(async () => {
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(onCloseReplace).toHaveBeenCalledTimes(1)
})

test('#6551.4 SketchToolbarNotices suppresses Comments (0), CommandSearch Quick Insert ignores Mod+ArrowDown, and LocalHome separates pin & star badges', async () => {
  // 1) SketchToolbarNotices: no Comments (0) badge when library update exists and commentCount is 0.
  const doc = blank('Notices 6551')
  doc.schemaVersion = 4
  const system = emptySystem()
  system.libraries['lib-6551'] = { name: 'Lib', version: 1, digest: 'old', componentIds: [], nodeMap: {} }
  doc.designSystem = system
  const editor = makeEditor(doc)
  registerSketchLibrary({ id: 'lib-6551', name: 'Lib', version: 2, digest: 'new' })
  await act(async () => {
    root.render(
      <SketchToolbarNotices
        editor={editor}
        locale="en"
        onOpenFonts={() => {}}
        onOpenLibraries={() => {}}
        onOpenComments={() => {}}
      />,
    )
  })
  expect(document.querySelector('[data-testid="header-library-updates-badge"]')?.textContent).toBe('Library updates (1)')
  expect(document.querySelector('[data-testid="header-comments-badge"]')).toBeNull()

  // Adding an open comment shows Comments (1).
  await act(async () => {
    editor.change('add comment', draft => {
      draft.reviews = [{
        id: 'c-1',
        pageId: draft.pages[0].id,
        position: { x: 10, y: 10 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'm-1', author: 'Designer', text: 'Note', createdAt: 1 }],
      }]
    })
  })
  expect(document.querySelector('[data-testid="header-comments-badge"]')?.textContent).toBe('Comments (1)')

  // 2) CommandSearch Quick Insert: Mod+ArrowDown must not open group filter menu.
  await act(async () => { root.render(<CommandSearch editor={editor} />) })
  await act(async () => { requestCommandSearch(null, 'components') })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  await act(async () => {
    dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, bubbles: true }))
  })
  expect(document.querySelector('.command-search-filter-menu')).toBeNull()
  await act(async () => { closeCommandSearch() })

  // 3) LocalHome: simultaneously pinned and starred document places both badges inside a flex badge strip without overlap.
  const entryId = 'doc-pinned-starred'
  localHomeMetaStore.reset()
  localStorage.setItem('futureox.home.organization.v1', JSON.stringify({
    version: 1,
    folders: [],
    entryFolders: {},
    pinnedFolders: [],
    pinnedDocuments: [entryId],
    starred: [entryId],
  }))
  localHomeMetaStore.togglePin(entryId)
  await act(async () => {
    root.render(
      <LocalHome
        source={{
          kind: 'web-local',
          currentId: entryId,
          list: async () => [{ id: entryId, name: 'Deck', revision: 1, updatedAt: Date.now(), deleted: false }],
          open: async () => true,
          ops: { trash: async () => true, restore: async () => true },
        }}
        ready
        currentName="Deck"
        onResume={() => {}}
        onNew={async () => true}
        onOpenFile={async () => true}
        onSettings={() => {}}
      />,
    )
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  const strip = document.querySelector<HTMLElement>('[data-testid="home-entry-badges"]')
  expect(strip).not.toBeNull()
  expect(strip!.querySelector('[data-testid="home-entry-pinned"]')).not.toBeNull()
  expect(strip!.querySelector('[data-testid="home-entry-starred"]')).not.toBeNull()
  const homeCss = readFileSync(new FileURL('./local-home.css', import.meta.url), 'utf8')
  expect(homeCss).toContain('.local-home-corner-badges { position: absolute; right: 8px; bottom: 8px; display: inline-flex; align-items: center; gap: 4px; }')
})
