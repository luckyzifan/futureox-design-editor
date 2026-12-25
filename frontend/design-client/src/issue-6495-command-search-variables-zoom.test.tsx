// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { commandRecentRank, resetCommandSearchRecent } from './command-recent'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { insertInstance } from './components'
import { FirstDraftDialog } from './design-ai/FirstDraftDialog'
import { firstDraftOpen, resetFirstDraftForTests } from './design-ai/first-draft-session'
import { LocalComponentSearchDialog } from './design-ai/LocalComponentSearchDialog'
import { localComponentSearchOpen, resetLocalComponentSearchForTests } from './design-ai/local-component-search'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import type { DeclaredPlugin } from './plugins/catalog'
import { shortcutPreference } from './shortcut-preference'
import type { ShortcutContext } from './shortcut-profiles'
import { VariablesWorkspace } from './VariablesWorkspace'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const figmaDev: ShortcutContext = { ...figma, figmaDev: true }

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title = 'Issue 6495') {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function mount(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(element)
  })
  await flush()
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function pointerEvent(
  type: string,
  init: { clientX?: number; clientY?: number; button?: number; pointerId?: number; isPrimary?: boolean } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { configurable: true, value: init.isPrimary ?? true })
  return event
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  closeCommandSearch()
  resetCommandSearchRecent()
  resetFirstDraftForTests()
  resetLocalComponentSearchForTests()
})

afterEach(async () => {
  closeCommandSearch()
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  editors.splice(0).forEach(editor => editor.dispose())
  resetFigmaDevMode()
  resetCommandSearchRecent()
  resetFirstDraftForTests()
  resetLocalComponentSearchForTests()
  interfacePreference.reset()
  shortcutPreference.reset()
  vi.restoreAllMocks()
})

test('#6495 Figma CommandSearch tablist supports ArrowLeft/ArrowRight/Home/End and routes focus/Enter to commands', async () => {
  const editor = makeEditor('Tablist keyboard')
  const a = node('rectangle', 10, 10, 80, 40)
  const b = node('rectangle', 120, 10, 80, 40)
  editor.change('seed', draft => {
    draft.nodes[a.id] = a
    draft.nodes[b.id] = b
    draft.pages[0].children = [a.id, b.id]
  })
  editor.select([a.id, b.id])

  const canvas = document.createElement('div')
  canvas.tabIndex = 0
  document.body.append(canvas)
  await mount(<CommandSearch editor={editor} />)
  await act(async () => { requestCommandSearch(canvas) })

  const tab = (id: string) => document.querySelector<HTMLButtonElement>(`[data-command-tab="${id}"]`)!
  const input = document.querySelector<HTMLInputElement>('.command-search-dialog input[role="combobox"]')!

  await act(async () => { tab('all').focus() })
  expect(document.activeElement).toBe(tab('all'))
  expect(tab('all').getAttribute('aria-selected')).toBe('true')

  // ArrowRight walks all -> assets -> plugins -> actions -> all and moves focus.
  for (const [from, to] of [
    ['all', 'assets'],
    ['assets', 'plugins'],
    ['plugins', 'actions'],
    ['actions', 'all'],
  ] as const) {
    await act(async () => { press(tab(from), 'ArrowRight') })
    expect(tab(to).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab(to))
  }

  // ArrowLeft wraps backward all -> actions -> plugins.
  await act(async () => { press(tab('all'), 'ArrowLeft') })
  expect(tab('actions').getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tab('actions'))
  await act(async () => { press(tab('actions'), 'ArrowLeft') })
  expect(tab('plugins').getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tab('plugins'))

  // Home and End on tablist switch tabs instead of jumping the command listbox.
  await act(async () => { press(tab('plugins'), 'Home') })
  expect(tab('all').getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tab('all'))
  await act(async () => { press(tab('all'), 'End') })
  expect(tab('actions').getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tab('actions'))

  // Filtering to a real document action, clicking the Actions tab, moving with
  // ArrowDown and pressing Enter returns focus to the combobox and runs the row.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'group')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    tab('actions').focus()
    tab('actions').click()
  })
  const firstSelected = document.querySelector<HTMLButtonElement>('.command-search-option[aria-selected="true"]')
  expect(firstSelected).not.toBeNull()

  await act(async () => { press(tab('actions'), 'ArrowDown') })
  expect(document.activeElement).toBe(input)
  const secondSelected = document.querySelector<HTMLButtonElement>('.command-search-option[aria-selected="true"]')
  expect(secondSelected?.dataset.command).not.toBe(firstSelected?.dataset.command)

  // Move back to "group" and verify Enter executes it from input focus.
  await act(async () => { press(input, 'ArrowUp') })
  expect(document.querySelector<HTMLButtonElement>('.command-search-option[aria-selected="true"]')?.dataset.command).toBe('group')
  await act(async () => { press(document.activeElement!, 'Enter') })
  await flush()
  expect(Object.values(editor.state.doc.nodes).some(item => item.kind === 'group')).toBe(true)
  expect(document.querySelector('.command-search-dialog')).toBeNull()
})

test('#6495 Figma Dev Mode disables First Draft & Local Visual Search and FirstDraftDialog reports read-only instead of subjectRequired', async () => {
  const editor = makeEditor('Dev mode AI read-only')
  const master = node('rectangle', 0, 0, 120, 44)
  editor.change('seed component', draft => {
    draft.nodes[master.id] = master
    draft.pages[0].children = [master.id]
  })
  editor.select([master.id])
  const compId = editor.createComponent()

  // Enabled in normal Design Mode.
  const normal = commandSearchEntries(editor, figma, 'en')
  expect(normal.find(e => e.id === 'ai-first-draft')?.disabled).toBe(false)
  expect(normal.find(e => e.id === 'ai-local-visual-search')?.disabled).toBe(false)

  // Disabled in Figma Dev Mode.
  setFigmaDevMode(true)
  editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
  const devEntries = commandSearchEntries(editor, figmaDev, 'en')
  const firstDraftRow = devEntries.find(e => e.id === 'ai-first-draft')!
  const visualSearchRow = devEntries.find(e => e.id === 'ai-local-visual-search')!
  expect(firstDraftRow.disabled).toBe(true)
  expect(firstDraftRow.reason).toContain('Dev Mode')
  expect(visualSearchRow.disabled).toBe(true)
  expect(visualSearchRow.reason).toContain('Dev Mode')

  // Stale enabled rows still refuse to open either dialog or pollute recents.
  await runCommandSearch(editor, { ...firstDraftRow, disabled: false, reason: undefined }, figmaDev)
  await runCommandSearch(editor, { ...visualSearchRow, disabled: false, reason: undefined }, figmaDev)
  expect(firstDraftOpen()).toBe(false)
  expect(localComponentSearchOpen()).toBe(false)
  expect(commandRecentRank('ai-first-draft')).toBe(Number.MAX_SAFE_INTEGER)
  expect(commandRecentRank('ai-local-visual-search')).toBe(Number.MAX_SAFE_INTEGER)

  // FirstDraftDialog mounted while read-only disables create and never misreports subjectRequired.
  const onClose = vi.fn()
  await mount(<FirstDraftDialog editor={editor} onClose={onClose} />)
  const subject = document.querySelector<HTMLInputElement>('[data-testid="first-draft-dialog"] input[type="text"]')!
  const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="first-draft-dialog"] button[type="submit"]')!
  expect(submitBtn.disabled).toBe(true)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(subject, 'Coffee landing')
    subject.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const form = document.querySelector<HTMLFormElement>('[data-testid="first-draft-dialog"] form')!
  const before = editor.state.doc
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(onClose).not.toHaveBeenCalled()
  expect(editor.state.doc).toBe(before)
  const alertText = document.querySelector('[data-testid="first-draft-dialog"] [role="alert"]')?.textContent ?? ''
  expect(alertText).not.toContain('Enter a subject')
  expect(alertText).toContain('Dev Mode')

  // LocalComponentSearchDialog also refuses insertion while Dev Mode is active.
  await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  await mount(<LocalComponentSearchDialog editor={editor} onClose={onClose} />)
  const option = document.querySelector<HTMLButtonElement>(`[data-local-component="${compId}"]`)!
  expect(option).not.toBeNull()
  await act(async () => { option.click() })
  expect(onClose).not.toHaveBeenCalled()
  expect(editor.state.doc).toBe(before)
  expect(document.querySelector('[data-testid="local-component-search"] [role="alert"]')?.textContent).toContain('Dev Mode')
})

test('#6495 menuDisabled === false never bypasses editor.state.busy or editor.interactionActive', async () => {
  const doc = blank('Busy and interaction gate')
  doc.schemaVersion = 12
  const masterA = node('frame', 0, 0, 100, 60)
  const masterB = node('frame', 140, 0, 100, 60)
  masterA.component = { variants: {}, properties: {} }
  masterB.component = { variants: {}, properties: {} }
  doc.nodes = { [masterA.id]: masterA, [masterB.id]: masterB }
  doc.pages[0].children = [masterA.id, masterB.id]
  doc.pages.push({ id: 'page-2', name: 'Page 2', children: [], background: '#ffffff' })
  const instId = insertInstance(doc, masterA.id, doc.pages[0].id, { x: 280, y: 0 })
  const editor = new Editor(doc)
  editors.push(editor)
  const fakePlugin: DeclaredPlugin = {
    id: 'com.test.plugin',
    grant: 'grant-1',
    name: 'Test Plugin',
    manifestText: JSON.stringify({ name: 'Test Plugin', id: 'com.test.plugin', editorType: ['figma'] }),
    manifestPath: '/tmp/manifest.json',
    editorType: ['figma'],
  } as unknown as DeclaredPlugin

  const checkIds = (entries: ReturnType<typeof commandSearchEntries>, ids: string[], expectedDisabled: boolean) => {
    for (const id of ids) {
      const row = entries.find(e => e.id === id)
      expect(row, id).toBeDefined()
      expect(row?.disabled, id).toBe(expectedDisabled)
      if (expectedDisabled) expect(row?.reason, id).toBeTruthy()
    }
  }

  editor.select([masterA.id, masterB.id])
  const baseIds = ['panel-variables', 'go-to-page-page-2', 'plugin-grant-1', 'combine-as-variants']
  checkIds(commandSearchEntries(editor, figma, 'en', { plugins: [fakePlugin] }), baseIds, false)

  // Busy blocks all menuDisabled === false rows as well as runCommandSearch.
  editor.set({ busy: true })
  const busyEntries = commandSearchEntries(editor, figma, 'en', { plugins: [fakePlugin] })
  checkIds(busyEntries, baseIds, true)
  const stalePageRow = { ...busyEntries.find(e => e.id === 'go-to-page-page-2')!, disabled: false, reason: undefined }
  await runCommandSearch(editor, stalePageRow, figma)
  expect(editor.state.page).not.toBe('page-2')
  editor.set({ busy: false })

  // Active canvas interaction blocks all menuDisabled === false rows including reset-instance.
  editor.select([instId])
  expect(commandSearchEntries(editor, figma, 'en').find(e => e.id === 'reset-instance')?.disabled).toBe(false)
  editor.begin('drag')
  try {
    expect(editor.interactionActive).toBe(true)
    const dragEntries = commandSearchEntries(editor, figma, 'en', { plugins: [fakePlugin] })
    checkIds(dragEntries, ['panel-variables', 'go-to-page-page-2', 'plugin-grant-1', 'reset-instance'], true)
    const staleReset = { ...dragEntries.find(e => e.id === 'reset-instance')!, disabled: false, reason: undefined }
    const versionBefore = editor.state.version
    await runCommandSearch(editor, staleReset, figma)
    expect(editor.state.version).toBe(versionBefore)
  } finally {
    editor.cancel()
  }
  expect(commandSearchEntries(editor, figma, 'en').find(e => e.id === 'reset-instance')?.disabled).toBe(false)
})

test('#6495 VariablesWorkspace scales coordinates at 1.5x zoom without jump/drift/overflow and cancels drags on Esc/blur/pointercancel', async () => {
  const scale = 1.5
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  document.documentElement.setAttribute('data-interface-scale', String(scale))
  document.documentElement.style.setProperty('--workspace-ui-scale', String(scale))
  interfacePreference.set({ locale: 'en', uiMode: 'figma', interfaceScale: scale })

  const originalRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('editor-header')) {
      return { left: 0, top: 0, right: 1440, bottom: 60, width: 1440, height: 60, x: 0, y: 0, toJSON() {} } as DOMRect
    }
    if (this.id === 'variables-workspace') {
      const left = Number.parseFloat(this.style.left) || 0
      const top = Number.parseFloat(this.style.top) || 0
      const width = Number.parseFloat(this.style.width) || 0
      const height = Number.parseFloat(this.style.height) || 0
      return {
        left: left * scale,
        top: top * scale,
        right: (left + width) * scale,
        bottom: (top + height) * scale,
        width: width * scale,
        height: height * scale,
        x: left * scale,
        y: top * scale,
        toJSON() {},
      } as DOMRect
    }
    return originalRect.call(this)
  })

  const editor = makeEditor('Zoomed variables')
  const onClose = vi.fn()
  await mount(
    <div className="app-shell editor-shell">
      <div className="editor-header" />
      <VariablesWorkspace editor={editor} floating onToggleFloating={() => {}} onClose={onClose} />
    </div>,
  )

  const panel = document.querySelector<HTMLElement>('#variables-workspace')!
  const title = panel.querySelector<HTMLElement>('[data-variables-drag]')!
  const resizeBoth = panel.querySelector<HTMLButtonElement>('[data-variable-resize="both"]')!
  const resizeWidth = panel.querySelector<HTMLButtonElement>('[data-variable-resize="width"]')!

  const readPlace = () => ({
    left: Number.parseFloat(panel.style.left),
    top: Number.parseFloat(panel.style.top),
    width: Number.parseFloat(panel.style.width),
    height: Number.parseFloat(panel.style.height),
  })

  // Initial mount clamps strictly inside 1440x900 visual viewport at 1.5x zoom.
  const initial = readPlace()
  expect((initial.left + initial.width) * scale).toBeLessThanOrEqual(1440 - 8 + 0.01)
  expect((initial.top + initial.height) * scale).toBeLessThanOrEqual(900 - 8 + 0.01)
  expect(initial.top * scale).toBeGreaterThanOrEqual(60 - 0.01)

  // Clicking resize handle + moving +30px/+15px physical grows CSS size by +20/+10 (no 1.5x jump!).
  await act(async () => {
    resizeBoth.dispatchEvent(pointerEvent('pointerdown', { clientX: 500, clientY: 400, pointerId: 2 }))
    resizeBoth.dispatchEvent(pointerEvent('pointermove', { clientX: 530, clientY: 415, pointerId: 2 }))
  })
  const afterSmallResize = readPlace()
  expect(afterSmallResize.width).toBeCloseTo(initial.width + 20, 4)
  expect(afterSmallResize.height).toBeCloseTo(initial.height + 10, 4)

  // Escape mid-resize cancels resize, restores starting size, and does NOT close workspace.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onClose).not.toHaveBeenCalled()
  expect(readPlace().width).toBeCloseTo(initial.width, 4)
  expect(readPlace().height).toBeCloseTo(initial.height, 4)
  // Subsequent move after Escape cancel does nothing.
  await act(async () => {
    resizeBoth.dispatchEvent(pointerEvent('pointermove', { clientX: 700, clientY: 600, pointerId: 2 }))
  })
  expect(readPlace().width).toBeCloseTo(initial.width, 4)

  // Keyboard resize also divides bounds by zoom (no 1.5x jump).
  await act(async () => {
    press(resizeWidth, 'ArrowRight')
  })
  expect(readPlace().width).toBeCloseTo(initial.width + 12, 4)

  // Title drag tracks physical delta / 1.5 and clamps visual bounds inside 1440x900.
  const beforeMove = readPlace()
  await act(async () => {
    title.dispatchEvent(pointerEvent('pointerdown', { clientX: 300, clientY: 120, pointerId: 3 }))
    // Mismatched pointerId is ignored.
    title.dispatchEvent(pointerEvent('pointermove', { clientX: 450, clientY: 270, pointerId: 99 }))
  })
  expect(readPlace().left).toBeCloseTo(beforeMove.left, 4)

  await act(async () => {
    title.dispatchEvent(pointerEvent('pointermove', { clientX: 210, clientY: 180, pointerId: 3 }))
  })
  // Delta (-90, +60) physical -> (-60, +40) CSS.
  expect(readPlace().left).toBeCloseTo(beforeMove.left - 60, 4)
  expect(readPlace().top).toBeCloseTo(beforeMove.top + 40, 4)

  // Dragging far off-screen clamps strictly inside physical viewport.
  await act(async () => {
    title.dispatchEvent(pointerEvent('pointermove', { clientX: 5000, clientY: 5000, pointerId: 3 }))
  })
  const clamped = readPlace()
  expect((clamped.left + clamped.width) * scale).toBeCloseTo(1440 - 8, 3)
  expect((clamped.top + clamped.height) * scale).toBeCloseTo(900 - 8, 3)

  // pointercancel reverts active move drag and detaches gesture.
  await act(async () => {
    title.dispatchEvent(pointerEvent('pointercancel', { pointerId: 3 }))
  })
  expect(readPlace().left).toBeCloseTo(beforeMove.left, 4)
  expect(readPlace().top).toBeCloseTo(beforeMove.top, 4)

  // window.blur ends an active drag so hovering does not stick.
  await act(async () => {
    title.dispatchEvent(pointerEvent('pointerdown', { clientX: 300, clientY: 120, pointerId: 4 }))
    title.dispatchEvent(pointerEvent('pointermove', { clientX: 240, clientY: 150, pointerId: 4 }))
    window.dispatchEvent(new Event('blur'))
  })
  const afterBlur = readPlace()
  await act(async () => {
    title.dispatchEvent(pointerEvent('pointermove', { clientX: 50, clientY: 50, pointerId: 4 }))
  })
  expect(readPlace()).toEqual(afterBlur)

  // Escape when idle closes VariablesWorkspace.
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onClose).toHaveBeenCalledOnce()
})
