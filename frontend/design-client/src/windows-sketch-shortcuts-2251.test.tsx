// Regression tests for Windows Sketch shortcut labels, aria-keyshortcuts (#2251),
// delegated pending open (#2247), and stable Canvas document identity attributes (#2253).
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act, createRef } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CommandSearch } from './CommandSearch'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { SketchAssetBrowser } from './SketchAssetBrowser'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchLibraryActions } from './SketchLibraryActions'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { SketchStackControls } from './SketchStackControls'
import { DesktopSession } from './desktop-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blankForLocale, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { formatAriaKeyShortcuts, formatShortcutCombo, shortcutLabel } from './shortcut-profiles'

const MAC_GLYPHS = /[⌘⇧⌥⌃⌫]/

let dom: JSDOM
let root: Root
let editor: Editor | undefined

function stubPlatform(platform: string) {
  Object.defineProperty(dom.window.navigator, 'platform', {
    configurable: true,
    value: platform,
  })
}

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  stubPlatform('Win32')
  dom.window.matchMedia = () => ({
    matches: false,
    media: '',
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement',
    'HTMLButtonElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage',
  ]) {
    const val = name === 'window' ? dom.window : dom.window[name as 'document']
    if (val !== undefined) vi.stubGlobal(name, val)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('Worker', class {
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: ErrorEvent) => void) | null = null
    postMessage() {}
    terminate() {}
    addEventListener() {}
    removeEventListener() {}
  })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  closeCommandSearch()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const mount = document.getElementById('mount')!
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  closeCommandSearch()
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#2251: formatShortcutCombo and formatAriaKeyShortcuts format Windows/Linux vs macOS properly', () => {
  expect(formatShortcutCombo('Mod+Shift+1', 'windows')).toBe('Ctrl+Shift+1')
  expect(formatShortcutCombo('Mod+Shift+,', 'windows')).toBe('Ctrl+Shift+,')
  expect(formatShortcutCombo('Mod+R', 'windows')).toBe('Ctrl+R')
  expect(formatShortcutCombo('Mod+Shift+G', 'windows')).toBe('Ctrl+Shift+G')
  expect(formatShortcutCombo('Backspace', 'windows')).toBe('Backspace')
  expect(formatShortcutCombo('Mod+Enter', 'windows')).toBe('Ctrl+Enter')
  expect(formatShortcutCombo('Mod+Enter', 'mac')).toBe('⌘⏎')
  expect(formatShortcutCombo('Mod+ArrowUp', 'windows')).toBe('Ctrl+ArrowUp')
  expect(formatShortcutCombo('Mod+ArrowUp', 'mac')).toBe('⌘↑')

  expect(formatAriaKeyShortcuts('Mod+1', 'windows')).toBe('Control+1')
  expect(formatAriaKeyShortcuts('Mod+Alt+F', 'windows')).toBe('Control+Alt+F')
  expect(formatAriaKeyShortcuts('Mod+Alt+F', 'linux')).toBe('Control+Alt+F')
  expect(formatAriaKeyShortcuts('Mod+1', 'mac')).toBe('Meta+1')
  expect(formatAriaKeyShortcuts('Mod+Alt+F', 'mac')).toBe('Meta+Alt+F')

  // Sketch Create Component on Windows must not advertise Ctrl+Y (which is Redo).
  expect(shortcutLabel('create-component', { profile: 'sketch-like', platform: 'windows', uiMode: 'sketch', desktop: true }))
    .toBe('Ctrl+Alt+K')
  expect(shortcutLabel('create-component', { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }))
    .toBe('⌘Y')
})

test('#2251: Sketch UI components render Ctrl+/Shift+/Backspace and Control+ aria-keyshortcuts on Win32', async () => {
  const doc = blankForLocale('en')
  const comp = node('frame', 20, 20, 120, 80)
  comp.name = 'Button'
  comp.component = { variants: {}, properties: {} }
  const inst = node('frame', 200, 20, 120, 80)
  inst.name = 'Button Copy'
  inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
  doc.nodes = { [comp.id]: comp, [inst.id]: inst }
  doc.pages[0].children = [comp.id, inst.id]
  editor = new Editor(doc)

  // 1. Inspector page settings button (Document Settings · Ctrl+Shift+,)
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} onOpenDocumentColors={() => {}} />
      </PendingEditContext.Provider>,
    )
  })
  const docSettings = document.querySelector<HTMLButtonElement>('button[aria-label="Document settings"]')
  expect(docSettings?.title).toBe('Document Settings · Ctrl+Shift+,')
  expect(docSettings?.title).not.toMatch(MAC_GLYPHS)

  // 2. Layers search input uses Control+Alt+F on Win32 (and Meta+Alt+F on Mac)
  await act(async () => {
    root.render(<Layers editor={editor!} />)
  })
  const searchInput = document.querySelector<HTMLInputElement>('input[placeholder="Search layers…"]')
  expect(searchInput?.getAttribute('aria-keyshortcuts')).toBe('Control+Alt+F')

  // 3. SketchComponentsView tabs render Ctrl+1..N and Control+1..N aria-keyshortcuts
  const searchField = createRef<HTMLInputElement>()
  await act(async () => {
    root.render(
      <SketchComponentsView
        document={doc}
        editor={editor!}
        category="symbols"
        searchField={searchField}
        onCategory={() => {}}
        onInsert={() => {}}
      />,
    )
  })
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  expect(tabs.length).toBeGreaterThanOrEqual(2)
  expect(tabs[0].title).toContain('Ctrl+1')
  expect(tabs[0].title).not.toMatch(MAC_GLYPHS)
  expect(tabs[0].getAttribute('aria-keyshortcuts')).toBe('Control+1')
  expect(tabs[1].getAttribute('aria-keyshortcuts')).toBe('Control+2')

  // 4. SketchAssetBrowser context menu renders Ctrl+R, Ctrl+G, Ctrl+Shift+G, Ctrl+D, Backspace
  await act(async () => {
    root.render(
      <SketchAssetBrowser
        editor={editor!}
        doc={doc}
        items={[{ id: comp.id, name: 'Button' }]}
        category="symbols"
        id="asset-browser-test"
        title="Symbols"
        icon={<span />}
        needle=""
        empty="Empty"
        en
        actions={() => null}
        insert={() => {}}
        returnToCanvas={() => {}}
      />,
    )
  })
  const itemRow = document.querySelector<HTMLElement>('button.asset-select')
  expect(itemRow).not.toBeNull()
  await act(async () => {
    itemRow!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
  })
  const kbds = [...document.querySelectorAll<HTMLElement>('[role="menuitem"] kbd')].map(el => el.textContent)
  expect(kbds).toEqual(['Ctrl+R', 'Ctrl+G', 'Ctrl+Shift+G', 'Ctrl+D', 'Backspace'])
  for (const label of kbds) expect(label).not.toMatch(MAC_GLYPHS)

  // 5. CommandSearch parent group button renders Ctrl+ArrowUp instead of ⌘↑
  await act(async () => {
    root.render(<CommandSearch editor={editor!} />)
    requestCommandSearch()
  })
  const filterBtn = document.querySelector<HTMLButtonElement>('.command-search-filter')
  expect(filterBtn).not.toBeNull()
  await act(async () => { filterBtn!.click() })
  const groupItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')][1]
  expect(groupItem).toBeDefined()
  await act(async () => { groupItem.click() })
  const parentBtn = document.querySelector<HTMLButtonElement>('.command-search-parent')
  expect(parentBtn?.title).toContain('(Ctrl+ArrowUp)')
  expect(parentBtn?.title).not.toMatch(MAC_GLYPHS)
  closeCommandSearch()

  // 6. SketchPrototypePopup, SketchStackControls, SketchLibraryActions
  await act(async () => {
    root.render(
      <div>
        <SketchPrototypePopup editor={editor!} armed={false} english preview={() => {}} close={() => {}} />
        <SketchStackControls
          layout={{
            mode: 'vertical',
            gap: 8,
            lineGap: 0,
            padding: [0, 0, 0, 0],
            align: 'start',
            justify: 'start',
            wrap: false,
            columns: 1,
            fillRows: false,
          }}
          units={{ x: 1, y: 1 }}
          suggestions={null}
          update={() => {}}
          setOrder={() => {}}
          remove={() => {}}
        />
        <SketchLibraryActions editor={editor!} category="symbols" id={comp.id} instance={inst.id} />
      </div>,
    )
  })
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="Preview Prototype"]')?.title).toBe('Ctrl+P')
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="Remove Stack"]')?.title).toBe('Remove Stack · Ctrl+Alt+L')
  const editSourceBtn = document.querySelector<HTMLButtonElement>('button[title*="Ctrl+Enter"]')
  expect(editSourceBtn).not.toBeNull()
  expect(editSourceBtn?.title).not.toMatch(MAC_GLYPHS)

  // Verify macOS still renders native glyphs & Meta+ aria-keyshortcuts.
  stubPlatform('MacIntel')
  await act(async () => {
    root.render(<Layers editor={editor!} />)
  })
  expect(document.querySelector<HTMLInputElement>('input[placeholder="Search layers…"]')?.getAttribute('aria-keyshortcuts')).toBe('Meta+Alt+F')
})

test('#2251 + #2253: Canvas exposes stable data-document-* attributes and non-⌘Y Add Variant shortcut on Win32', async () => {
  const doc = blankForLocale('en')
  const comp = node('frame', 20, 20, 120, 80)
  comp.name = 'Primary Button'
  comp.component = { variants: {}, properties: {} }
  doc.nodes = { [comp.id]: comp }
  doc.pages[0].children = [comp.id]
  editor = new Editor(doc)
  editor.select([comp.id])

  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Canvas editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
  expect(canvas).not.toBeNull()
  expect(canvas?.dataset.documentId).toBe(doc.id)
  expect(canvas?.dataset.documentName).toBe(doc.name)
  expect(canvas?.dataset.documentNodes).toBe('1')
  expect(canvas?.dataset.documentPages).toBe('1')

  const addVariant = document.querySelector<HTMLButtonElement>('button.sketch-add-variant')
  expect(addVariant).not.toBeNull()
  expect(addVariant?.title).toBe('Add Variant (Ctrl+Alt+K)')
  expect(addVariant?.title).not.toMatch(MAC_GLYPHS)
})

test('#2247: DesktopSession.openPending delegates .fig/.sketch import payloads cleanly', async () => {
  const doc = blankForLocale('en')
  editor = new Editor(doc)
  const delegated: string[] = []
  const bridge = {
    version: 1 as const,
    renderPolicy: { cpuOnly: true },
    listCatalog: async () => ({ status: 'ok' as const, projects: [], directories: [], files: [] }),
    selectCatalogDirectory: async () => ({ status: 'cancelled' as const }),
    scanCatalogDirectory: async () => ({ status: 'cancelled' as const }),
    openCatalogFile: async () => ({ status: 'cancelled' as const }),
    openDocument: async () => ({ status: 'cancelled' as const }),
    openPendingDocument: vi.fn(async () => ({
      status: 'ok' as const,
      kind: 'import' as const,
      displayName: 'OpenFigs.fig',
      bytes: new Uint8Array([1, 2, 3]),
      pendingCount: 0,
    })),
    acceptDocument: async () => ({ status: 'ok' as const }),
    saveDocument: async () => ({ status: 'cancelled' as const }),
    readRecovery: async () => ({ status: 'cancelled' as const }),
    acceptRecovery: async () => ({ status: 'ok' as const }),
    writeRecovery: async () => ({ status: 'ok' as const }),
    clearRecovery: async () => ({ status: 'ok' as const }),
    setDirty: async () => {},
    respondToClose: async () => ({ accepted: true }),
    onCloseRequested: () => () => {},
    onCommand: () => () => {},
  }
  const session = new DesktopSession(bridge, editor, async () => 'discard')
  try {
    const opened = await session.openPending(payload => {
      delegated.push(`${payload.kind}:${payload.displayName}`)
      return true
    })
    expect(opened).toBe(true)
    expect(delegated).toEqual(['import:OpenFigs.fig'])
  } finally {
    session.dispose()
  }
})
