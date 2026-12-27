// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { insertInstance } from './components'
import type { DesktopBridge, PluginCatalogItem, PluginCatalogSource } from './desktop'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { blank, defaultLayout, node, paint, type AutoLayout } from './model'
import { PendingEditContext } from './pending-edit-context'
import { PluginsSettingsPanel } from './PluginsSettingsPanel'
import { applyShortcutOverride } from './shortcut-customization'
import { shortcutPreference } from './shortcut-preference'
import type { ShortcutContext } from './shortcut-profiles'
import { requestSketchListOptionsDialog } from './sketch-list-options'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import { replacementSelection } from './sketch-replace-selection'
import {
  SketchReplacementDialog,
  SketchSelectionReplacementDialog,
  type SketchReplacementTarget,
} from './SketchReplacementDialog'
import { SketchStackControls } from './SketchStackControls'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const INSTALLED_CATALOG_KEY = 'futureox.plugin-catalog.installed.v1'
const INSTALLED_CATALOG_META_KEY = 'futureox.plugin-catalog.installed-meta.v1'

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
const originalCoreDesktop = Object.getOwnPropertyDescriptor(window, 'coreDesktop')

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

async function mount(element: ReactNode) {
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
  }
  if (!root) root = createRoot(host)
  await act(async () => { root?.render(element) })
  return host
}

function setPlatform(platform: string) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
}

function setDesktopBridge(bridge: Partial<DesktopBridge> | undefined) {
  if (bridge === undefined) {
    Reflect.deleteProperty(window, 'coreDesktop')
    return
  }
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    writable: true,
    value: { version: 1, ...bridge },
  })
}

function addProtectedLibraryPage(doc: ReturnType<typeof blank>, nodes: ReturnType<typeof node>[]) {
  const pageId = '11111111-1111-4111-8111-111111111111'
  doc.schemaVersion = Math.max(doc.schemaVersion, 10) as ReturnType<typeof blank>['schemaVersion']
  doc.designSystem = doc.designSystem ?? emptySystem()
  doc.designSystem.libraries['lib-ext-8107'] = {
    name: 'External Library',
    version: 1,
    digest: 'sha256:0123456789abcdef',
    pageId,
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({
    id: pageId,
    name: 'External Library',
    children: nodes.map(item => item.id),
    background: '#ffffff',
  })
  for (const item of nodes) doc.nodes[item.id] = item
  return pageId
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  setPlatform('MacIntel')
  setDesktopBridge(undefined)
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = undefined
  }
  host?.remove()
  host = undefined
  while (editors.length) editors.pop()?.dispose()
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  setDesktopBridge(undefined)
  if (originalCoreDesktop) Object.defineProperty(window, 'coreDesktop', originalCoreDesktop)
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
  vi.restoreAllMocks()
})

describe('#8107 R81-G1: KeyboardProfileSettings', () => {
  test('shows Figma keyboard layout selector and passes keyboardLayout context in decoupled Sketch UI + figma-like profile', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', figmaKeyboardLayout: 'de-qwertz' })
    shortcutPreference.setMode('figma-like')
    await mount(<KeyboardProfileSettings />)

    expect(document.querySelector('[data-testid="shortcut-decoupled-note"]')).not.toBeNull()
    const layoutSelect = document.querySelector<HTMLButtonElement>('[data-testid="settings-keyboard-layout"]')
    expect(layoutSelect).not.toBeNull()
    expect(layoutSelect?.textContent).toContain('Deutsch (QWERTZ)')

    // Changing layout from the decoupled dropdown persists figmaKeyboardLayout.
    await act(async () => { layoutSelect?.click() })
    const frOption = document.querySelector<HTMLButtonElement>('[data-testid="settings-keyboard-layout-menu"] [role="option"][data-value="fr-azerty"]')
    expect(frOption).not.toBeNull()
    await act(async () => { frOption?.click() })
    expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('fr-azerty')

    // Reverse decoupling (Figma UI + sketch-like shortcuts) hides Figma keyboard layout selector.
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma' })
      shortcutPreference.setMode('sketch-like')
    })
    expect(document.querySelector('[data-testid="settings-keyboard-layout"]')).toBeNull()
    expect(document.querySelector('[data-testid="sketch-command-key"]')).not.toBeNull()
  })

  test('Sketch Command Bar recorder rejects chords already claimed by user shortcut overrides', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchCommandBar: 'Mod+K' })
    shortcutPreference.setMode('sketch-like')
    const context: ShortcutContext = {
      profile: 'sketch-like',
      platform: 'mac',
      desktop: false,
      uiMode: 'sketch',
      profileExplicit: true,
    }
    expect(applyShortcutOverride('duplicate', 'Mod+Alt+9', context)).toEqual({ ok: true })

    await mount(<KeyboardProfileSettings />)
    const recorder = document.querySelector<HTMLInputElement>('[data-testid="sketch-command-key"]')
    expect(recorder).not.toBeNull()

    await act(async () => { recorder?.focus() })
    await act(async () => {
      recorder?.dispatchEvent(new KeyboardEvent('keydown', {
        key: '9', code: 'Digit9', metaKey: true, altKey: true, bubbles: true, cancelable: true,
      }))
    })
    // Must reject the conflicting Mod+Alt+9 override instead of silently overwriting sketchCommandBar.
    expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+K')
    expect(document.querySelector('.sketch-command-pref [role="alert"]')).not.toBeNull()

    // A non-conflicting Command combination is accepted and clears the alert.
    await act(async () => {
      recorder?.dispatchEvent(new KeyboardEvent('keydown', {
        key: '8', code: 'Digit8', metaKey: true, altKey: true, bubbles: true, cancelable: true,
      }))
    })
    expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+Alt+8')
    expect(document.querySelector('.sketch-command-pref [role="alert"]')).toBeNull()
  })
})

describe('#8107 R81-G1: SketchReplacementDialog & SketchSelectionReplacementDialog', () => {
  test('subscribes to editor changes to refresh newly added candidates and disable confirm when target locks or deletes', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Live candidates')
    doc.schemaVersion = 38
    const compA = node('frame', 0, 0, 60, 40)
    compA.name = 'CompA'
    compA.component = { variants: {}, properties: {} }
    const compB = node('frame', 100, 0, 60, 40)
    compB.name = 'CompB'
    compB.component = { variants: {}, properties: {} }
    doc.nodes = { [compA.id]: compA, [compB.id]: compB }
    doc.pages[0].children = [compA.id, compB.id]
    const instId = insertInstance(doc, compA.id, doc.pages[0].id, { x: 0, y: 80 })
    const editor = track(new Editor(doc))
    editor.select([instId])

    const target: SketchReplacementTarget = {
      id: instId,
      kind: 'symbol',
      source: compA.id,
      page: editor.state.page,
      generation: editor.sessionGeneration,
    }
    await mount(<SketchReplacementDialog editor={editor} target={target} onClose={() => {}} />)
    const optionTexts = () => [...document.querySelectorAll('.sketch-asset-picker-option')].map(el => el.textContent ?? '')
    expect(optionTexts()).toContain('CompB')
    expect(optionTexts()).not.toContain('CompC')

    // Adding CompC while dialog is open refreshes candidates live.
    await act(async () => {
      editor.change('Add CompC', draft => {
        const compC = node('frame', 200, 0, 60, 40)
        compC.name = 'CompC'
        compC.component = { variants: {}, properties: {} }
        draft.nodes[compC.id] = compC
        draft.pages[0].children.push(compC.id)
      })
    })
    expect(optionTexts()).toContain('CompC')

    // Locking the target mid-dialog disables confirm and shows localized locked alert.
    await act(async () => {
      editor.update([instId], { locked: true })
    })
    const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')
    expect(submit?.disabled).toBe(true)
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe('Layer is locked.')
  })

  test('SketchSelectionReplacementDialog refreshes live candidates and handles target deletion safely without crashing', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Selection replacement live')
    doc.schemaVersion = 38
    const compB = node('frame', 0, 0, 60, 40)
    compB.name = 'CompB'
    compB.component = { variants: {}, properties: {} }
    const rect = node('rectangle', 0, 80, 60, 40)
    rect.name = 'PlainRect'
    doc.nodes = { [compB.id]: compB, [rect.id]: rect }
    doc.pages[0].children = [compB.id, rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    const target = replacementSelection(editor, 'component')
    expect(target).toBeDefined()
    if (!target) return
    await mount(<SketchSelectionReplacementDialog editor={editor} target={target} onClose={() => {}} />)
    const optionTexts = () => [...document.querySelectorAll('.sketch-asset-picker-option')].map(el => el.textContent ?? '')
    expect(optionTexts()).toContain('CompB')
    expect(optionTexts()).not.toContain('CompC')

    await act(async () => {
      editor.change('Add CompC', draft => {
        const compC = node('frame', 100, 0, 60, 40)
        compC.name = 'CompC'
        compC.component = { variants: {}, properties: {} }
        draft.nodes[compC.id] = compC
        draft.pages[0].children.push(compC.id)
      })
    })
    expect(optionTexts()).toContain('CompC')

    // Deleting target while dialog is open must not crash and must disable confirm with alert.
    await act(async () => {
      editor.remove()
    })
    const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')
    expect(submit?.disabled).toBe(true)
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('no longer available')
  })

  test('localizes undo labels in English for nested swap/hide and shared style apply while preserving hide override normalization', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Localized replacement')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.styles.styleA = { name: 'Style A', kind: 'paint', value: [paint('#111111')] }
    system.styles.styleB = { name: 'Style B', kind: 'paint', value: [paint('#22aa44')] }

    const iconA = node('frame', 0, 0, 24, 24)
    iconA.name = 'IconA'
    iconA.component = { variants: {}, properties: {} }
    const iconB = node('frame', 40, 0, 24, 24)
    iconB.name = 'IconB'
    iconB.component = { variants: {}, properties: {} }
    const card = node('frame', 0, 60, 120, 60)
    card.name = 'Card'
    card.component = { variants: {}, properties: {} }
    const styledRect = node('rectangle', 160, 60, 80, 40)
    styledRect.styleRefs = { fills: 'styleA' }
    styledRect.fills = [paint('#111111')]

    doc.nodes = { [iconA.id]: iconA, [iconB.id]: iconB, [card.id]: card, [styledRect.id]: styledRect }
    doc.pages[0].children = [iconA.id, iconB.id, card.id, styledRect.id]
    insertInstance(doc, iconA.id, doc.pages[0].id, { x: 8, y: 8 }, card.id)

    const editor = track(new Editor(doc))
    const outerId = editor.insertComponent(card.id)
    const nestedNode = Object.values(editor.state.doc.nodes).find(
      item => item.instanceOrigin?.owner === outerId && item.instance && item.id !== outerId,
    )
    expect(nestedNode).toBeDefined()
    if (!nestedNode?.instance || !nestedNode.instanceOrigin) return

    editor.select([nestedNode.id])
    const nestedTarget: SketchReplacementTarget = {
      id: nestedNode.id,
      kind: 'symbol',
      source: nestedNode.instance.componentId,
      page: editor.state.page,
      generation: editor.sessionGeneration,
    }
    const onClose = vi.fn()
    await mount(<SketchReplacementDialog editor={editor} target={nestedTarget} onClose={onClose} />)

    const optB = document.querySelector<HTMLButtonElement>(`[role="option"][data-value="${iconB.id}"]`)
    const hideToggle = document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-hide-nested"]')
    await act(async () => { optB?.click() })
    await act(async () => { hideToggle?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')?.click()
    })

    expect(onClose).toHaveBeenCalledOnce()
    expect(editor.undoLabel).toBe('Replace Component Instance')
    // Negative control: nested hide override stays normalized on owner.instance.overrides.
    const override = editor.authoredDocument.nodes[outerId].instance?.overrides[nestedNode.instanceOrigin.key]
    expect(override?.visible).toBe(false)
    expect(override?.swapComponent).toBe(iconB.id)

    // Shared layer style replacement also uses English undoLabel.
    await act(async () => { editor.select([styledRect.id]) })
    const styleTarget: SketchReplacementTarget = {
      id: styledRect.id,
      kind: 'paint',
      source: 'styleA',
      page: editor.state.page,
      generation: editor.sessionGeneration,
    }
    const onStyleClose = vi.fn()
    await mount(<SketchReplacementDialog editor={editor} target={styleTarget} onClose={onStyleClose} />)
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="option"][data-value="styleB"]')?.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')?.click()
    })
    expect(onStyleClose).toHaveBeenCalledOnce()
    expect(editor.undoLabel).toBe('Apply Shared Style')
  })
})

describe('#8107 R81-G1: SketchListOptionsDialog', () => {
  test('disables controls when target or ancestor becomes locked mid-dialog and preserves edits on non-committed apply', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('List lock & non-commit')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 300, 120)
    const text = node('text', 10, 10, 200, 60)
    text.text = 'Alpha\nBeta'
    frame.children = [text.id]
    doc.nodes = { [frame.id]: frame, [text.id]: text }
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))
    editor.select([text.id])

    await mount(<SketchListOptionsDialog editor={editor} />)
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(true) })
    const applyBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')
    const kindTrigger = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')
    expect(applyBtn()?.disabled).toBe(false)

    // Lock parent frame mid-dialog -> controlsDisabled reacts via isEffectivelyLocked.
    await act(async () => { editor.update([frame.id], { locked: true }) })
    expect(applyBtn()?.disabled).toBe(true)
    expect(kindTrigger()?.disabled).toBe(true)
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"] [role="alert"]')?.textContent)
      .toContain('locked')

    // Unlock parent -> controls re-enable.
    await act(async () => {
      editor.change('Unlock parent', draft => { draft.nodes[frame.id].locked = false })
    })
    expect(applyBtn()?.disabled).toBe(false)

    // Change list kind to bullet, then simulate a deferred/skipped updateProperties that leaves outcome 'idle'.
    await act(async () => { kindTrigger()?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="bullet"]')?.click()
    })
    const spy = vi.spyOn(editor, 'updateProperties').mockImplementation(() => ({
      // Skipped/deferred: does not bump version and leaves lastChangeOutcome === 'idle'.
      status: 'preview' as const,
      revision: editor.state.version,
    }))
    await act(async () => { applyBtn()?.click() })
    spy.mockRestore()

    // Dialog MUST remain open with error alert instead of silently closing and discarding edits.
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"] [role="alert"]')).not.toBeNull()
    expect(kindTrigger()?.textContent).toContain('Bullet')

    // Moving onto a protected page blocks apply too.
    const libText = node('text', 0, 0, 120, 40)
    libText.text = 'Lib'
    const libPageId = addProtectedLibraryPage(doc, [libText])
    const editor2 = track(new Editor(doc))
    editor2.select([text.id])
    await mount(<SketchListOptionsDialog editor={editor2} />)
    await act(async () => { expect(requestSketchListOptionsDialog(editor2)).toBe(true) })
    await act(async () => { editor2.set({ page: libPageId }) })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.disabled).toBe(true)
  })
})

describe('#8107 R81-G1: SketchStackControls', () => {
  test('subscribes to editor readOnly/interactionActive, ignores IME keyCode 229 Escape, links padding using horizontal primary with full binding clear, and localizes history labels', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Stack controls 8107')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.spacing = { name: 'Spacing', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.spacing = 'Default'
    system.variables.padTop = { name: 'PadTop', kind: 'number', collection: 'spacing', values: { Default: 10 } }
    system.variables.padLeft = { name: 'PadLeft', kind: 'number', collection: 'spacing', values: { Default: 24 } }

    const stack = node('frame', 0, 0, 240, 140)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 12, lineGap: 8, padding: [10, 24, 10, 24] }
    stack.bindings = { 'layout.padding.0': 'padTop', 'layout.padding.3': 'padLeft' }
    doc.nodes = { [stack.id]: stack }
    doc.pages[0].children = [stack.id]
    const editor = track(new Editor(doc))

    const clearedCalls: Array<readonly string[] | undefined> = []
    function Harness() {
      const [layout, setLayout] = useState<AutoLayout>(stack.layout ?? defaultLayout())
      return (
        <PendingEditContext.Provider value={editor}>
          <SketchStackControls
            layout={layout}
            units={{ x: 1, y: 1 }}
            suggestions={null}
            editor={editor}
            nodeId={stack.id}
            update={(patch, clearBindings) => {
              clearedCalls.push(clearBindings)
              editor.updateProperties([stack.id], draft => {
                if (draft.layout) draft.layout = { ...draft.layout, ...patch }
                if (clearBindings && draft.bindings) {
                  for (const key of clearBindings) delete draft.bindings[key]
                }
              }, 'Update stack padding')
              setLayout(prev => ({ ...prev, ...patch }))
            }}
            setOrder={() => {}}
            remove={() => {}}
          />
        </PendingEditContext.Provider>
      )
    }
    await mount(<Harness />)

    // 1. IME keyCode 229 Escape must NOT close Stack Settings popover; plain Escape closes it.
    const settingsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Stack Settings"]')
    expect(settingsBtn).not.toBeNull()
    await act(async () => { settingsBtn?.click() })
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      const imeEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      Object.defineProperty(imeEsc, 'keyCode', { value: 229 })
      window.dispatchEvent(imeEsc)
    })
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('false')

    // 2. Link padding uses horizontal primary (padding[3] = 24) and clears all 4 bindings including layout.padding.0.
    const linkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Link padding values"]')
    await act(async () => { linkBtn?.click() })
    expect(clearedCalls.at(-1)).toEqual(['layout.padding.0', 'layout.padding.1', 'layout.padding.2', 'layout.padding.3'])
    const horizInput = document.querySelector<HTMLInputElement>('input[aria-label="Horizontal padding"]')
    const vertInput = document.querySelector<HTMLInputElement>('input[aria-label="Vertical padding"]')
    expect(horizInput?.value).toBe('24')
    expect(vertInput?.value).toBe('24')
    expect(vertInput?.placeholder).toBe('24')

    // 3. Localized English historyLabel on spacing scrub (no hardcoded Chinese '项目间距').
    const beginSpy = vi.spyOn(editor, 'begin')
    const spacingLabel = document.querySelector<HTMLInputElement>('input[aria-label="Spacing"]')?.closest('label')
    const scrubTarget = spacingLabel?.querySelector<HTMLElement>('.number-scrub')
    expect(scrubTarget).not.toBeNull()
    if (scrubTarget) {
      const firePointer = (target: EventTarget, type: string, clientX: number) => {
        const event = new MouseEvent(type, { button: 0, clientX, bubbles: true, cancelable: true })
        Object.defineProperties(event, {
          isPrimary: { value: true },
          pointerId: { value: 1 },
        })
        target.dispatchEvent(event)
      }
      await act(async () => { firePointer(scrubTarget, 'pointerdown', 20) })
      expect(beginSpy.mock.calls.length).toBeGreaterThan(0)
      expect(beginSpy.mock.calls[0][0]).not.toContain('项目间距')
      expect(beginSpy.mock.calls[0][0]).toContain('Spacing')
      await act(async () => {
        firePointer(window, 'pointerup', 20)
        if (editor.interactionActive) editor.commit()
      })
    }
    beginSpy.mockRestore()

    // 4. Editor subscription: toggling readOnly closes open popover and disables controls without parent re-render.
    await act(async () => { settingsBtn?.click() })
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { editor.setMutationRestriction('Viewer read-only') })
    expect(settingsBtn?.disabled).toBe(true)
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => { editor.setMutationRestriction(undefined) })
    expect(settingsBtn?.disabled).toBe(false)
    await act(async () => { settingsBtn?.click() })
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { editor.begin('External drag') })
    expect(settingsBtn?.disabled).toBe(true)
    expect(settingsBtn?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { editor.cancel() })
    expect(settingsBtn?.disabled).toBe(false)
  })
})

describe('#8107 R81-G1: PluginsSettingsPanel', () => {
  test('normalizes empty version string to prevent infinite reinstall loop and merges localStorage per install without clobbering concurrent writes', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Plugins 8107')
    const editor = track(new Editor(doc))

    // Seed installed plugin with empty version '' and a second plugin needing update.
    localStorage.setItem(INSTALLED_CATALOG_KEY, JSON.stringify({
      'figma:empty-ver': 'EmptyVer',
      'figma:upgradable': 'Upgradable',
    }))
    localStorage.setItem(INSTALLED_CATALOG_META_KEY, JSON.stringify({
      'figma:empty-ver': { pluginId: 'EmptyVer', updated: '2026-01-01' },
      'figma:upgradable': { pluginId: 'Upgradable', version: '1.0.0' },
    }))

    const catalogItems: PluginCatalogItem[] = [
      { id: 'empty-ver', source: 'figma', title: 'EmptyVer', description: 's', downloadable: true, version: '', updated: '2026-01-01' },
      { id: 'upgradable', source: 'figma', title: 'Upgradable', description: 's', downloadable: true, version: '2.0.0' },
    ]
    const installedIds: string[] = []
    setDesktopBridge({
      plugins: {
        list: vi.fn(async () => ({ status: 'ok' as const, plugins: [], safeMode: false })),
        catalog: vi.fn(async ({ source }: { source: PluginCatalogSource }) => {
          // Simulate a concurrent plugin installation writing to localStorage while catalog() is in flight!
          const curInstalled = JSON.parse(localStorage.getItem(INSTALLED_CATALOG_KEY) ?? '{}') as Record<string, string>
          curInstalled['figma:concurrent-new'] = 'ConcurrentNew'
          localStorage.setItem(INSTALLED_CATALOG_KEY, JSON.stringify(curInstalled))
          const curMeta = JSON.parse(localStorage.getItem(INSTALLED_CATALOG_META_KEY) ?? '{}') as Record<string, unknown>
          curMeta['figma:concurrent-new'] = { pluginId: 'ConcurrentNew', version: '3.0.0' }
          localStorage.setItem(INSTALLED_CATALOG_META_KEY, JSON.stringify(curMeta))
          return { status: 'ok' as const, source, items: catalogItems }
        }),
        installCatalog: vi.fn(async ({ id }: { source: PluginCatalogSource; id: string }) => {
          installedIds.push(id)
          return { status: 'ok' as const, pluginId: id, name: id }
        }),
      } as unknown as DesktopBridge['plugins'],
    })

    await mount(<PluginsSettingsPanel editor={editor} />)
    const updateAllBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="plugins-update-all"]')
    await act(async () => { updateAllBtn()?.click() })
    await vi.waitFor(() => expect(updateAllBtn()?.disabled).toBe(false))

    // Empty-version plugin was NOT reinstalled; only 'upgradable' installed once.
    expect(installedIds).toEqual(['upgradable'])

    // Concurrent localStorage entry survived untouched alongside the updated plugin.
    const savedInstalled = JSON.parse(localStorage.getItem(INSTALLED_CATALOG_KEY) ?? '{}') as Record<string, string>
    const savedMeta = JSON.parse(localStorage.getItem(INSTALLED_CATALOG_META_KEY) ?? '{}') as Record<string, { version?: string }>
    expect(savedInstalled['figma:concurrent-new']).toBe('ConcurrentNew')
    expect(savedMeta['figma:concurrent-new']?.version).toBe('3.0.0')
    expect(savedMeta['figma:upgradable']?.version).toBe('2.0.0')

    // Running Update All a second time performs zero reinstalls and does not overwrite localStorage.
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    setDesktopBridge({
      plugins: {
        list: vi.fn(async () => ({ status: 'ok' as const, plugins: [], safeMode: false })),
        catalog: vi.fn(async ({ source }: { source: PluginCatalogSource }) => ({
          status: 'ok' as const,
          source,
          items: catalogItems,
        })),
        installCatalog: vi.fn(async ({ id }: { source: PluginCatalogSource; id: string }) => {
          installedIds.push(id)
          return { status: 'ok' as const, pluginId: id, name: id }
        }),
      } as unknown as DesktopBridge['plugins'],
    })
    await mount(<PluginsSettingsPanel editor={editor} />)
    await act(async () => { updateAllBtn()?.click() })
    await vi.waitFor(() => expect(updateAllBtn()?.disabled).toBe(false))
    expect(installedIds).toEqual(['upgradable'])
    expect(setItemSpy).not.toHaveBeenCalled()
  })
})
