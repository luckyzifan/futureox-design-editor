// @vitest-environment jsdom
import { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { ColorEditSession } from './color-edit-session'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import {
  createHomeFolder,
  deleteHomeFolder,
  homeOrganizationStorageKey,
  moveHomeEntries,
  restoreHomeFolder,
  toggleHomePin,
  type HomeOrganization,
} from './home-organization'
import { Inspector } from './Inspector'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { applyInterfaceLayoutShortcut } from './layout-shortcut'
import type { HomeSource } from './local-home-source'
import { LocalHome } from './LocalHome'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { resolveShortcut, shortcutLabel, toolShortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { shortcutPreference } from './shortcut-preference'
import { reconcileUiModeTool, resetUiModeRuntime } from './ui-mode-switch-cleanup'
import { PropertiesWorkspace } from './WorkspaceLayoutHosts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | null = null
let root: Root | null = null
const editors: Editor[] = []

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function makePointer(type: string, init: Record<string, unknown> = {}) {
  const Base = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  const event = new Base(type, { bubbles: true, cancelable: true, ...init }) as PointerEvent
  for (const [key, value] of Object.entries(init)) {
    if ((event as unknown as Record<string, unknown>)[key] !== value) {
      Object.defineProperty(event, key, { value, configurable: true })
    }
  }
  return event
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  host?.remove()
  host = null
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
})

describe('#6721 Sketch gradient stop HEX input Enter / Ctrl+Z / Esc', () => {
  test('Enter immediately commits 0066FF on an inserted Sketch gradient stop, Ctrl+Z undoes it, and Esc never re-applies it', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Gradient stop HEX #6721')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [paint('#ff8000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    // Open color popover from swatch, switch solid -> linear gradient
    const swatch = host?.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')!
    expect(swatch).not.toBeNull()
    await act(async () => { swatch.click() })
    const linearBtn = document.querySelector<HTMLButtonElement>('.property-color-popover button[aria-label="线性渐变"]')!
    expect(linearBtn).not.toBeNull()
    await act(async () => { linearBtn.click() })
    expect(editor.authoredDocument.nodes[rect.id].fills[0].kind).toBe('linear')

    // Insert a stop around 67.4% on the gradient bar
    const bar = document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!
    expect(bar).not.toBeNull()
    bar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 18, right: 200, bottom: 18, x: 0, y: 0, toJSON: () => ({}) })
    await act(async () => {
      bar.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 134.8, clientY: 9 }))
    })
    expect(editor.authoredDocument.nodes[rect.id].fills[0].stops).toHaveLength(3)

    // Simulate a thumb click whose pointerup lands outside on window (regression for leaked gesture transaction)
    const thumb = document.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[1]!
    await act(async () => {
      thumb.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 2, clientX: 134.8, clientY: 9 }))
      window.dispatchEvent(makePointer('pointerup', { button: 0, isPrimary: true, pointerId: 2, clientX: 400, clientY: 400 }))
    })
    expect(editor.interactionActive).toBe(false)

    // Type 0066FF into the inserted stop's HEX box and press Enter
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="gradient-stop-row"]')]
    const stopHex = rows()[1].querySelector<HTMLInputElement>('.popover-gradient-stop-hex')!
    const versionBeforeEnter = editor.state.version
    await act(async () => {
      stopHex.focus()
      setInputValue(stopHex, '0066FF')
      stopHex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    // Enter must commit immediately: document, swatch, bar, and HEX all reflect #0066ff
    expect(editor.state.version).toBe(versionBeforeEnter + 1)
    expect(editor.authoredDocument.nodes[rect.id].fills[0].stops[1].color).toBe('#0066ff')
    expect(rows()[1].querySelector<HTMLInputElement>('.popover-gradient-stop-hex')!.value).toBe('0066FF')
    expect(rows()[1].querySelector<HTMLButtonElement>('.popover-gradient-stop-color')!.title).toBe('#0066ff')

    // Ctrl+Z undoes #0066ff back to #ff8000 (never applies an uncommitted draft)
    const dialog = document.querySelector<HTMLElement>('.property-color-popover')!
    expect(document.activeElement).toBe(dialog)
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.authoredDocument.nodes[rect.id].fills[0].stops[1].color).toBe('#ff8000')
    expect(rows()[1].querySelector<HTMLInputElement>('.popover-gradient-stop-hex')!.value).toBe('FF8000')

    // Esc closes the popover without re-applying 0066FF
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.property-color-popover')).toBeNull()
    expect(editor.authoredDocument.nodes[rect.id].fills[0].stops[1].color).toBe('#ff8000')
  })

  test('Escape on an uncommitted gradient stop HEX draft discards the draft without committing it on blur or close', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Gradient stop HEX Escape #6721')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [{ ...paint('#ff8000', 'linear'), stops: [{ offset: 0, color: '#ff8000' }, { offset: 1, color: '#ff8000' }] }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const swatch = host?.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')!
    await act(async () => { swatch.click() })
    const stopHex = document.querySelector<HTMLInputElement>('.popover-gradient-stop-hex')!
    const beforeVersion = editor.state.version

    await act(async () => {
      stopHex.focus()
      setInputValue(stopHex, '0066FF')
      stopHex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.authoredDocument.nodes[rect.id].fills[0].stops[0].color).toBe('#ff8000')
    expect(stopHex.value).toBe('FF8000')
  })
})

describe('#6760 Figma -> Sketch layout switch preserves fill stacking order', () => {
  test('moving fill row up in Figma then pressing Ctrl+Alt+Shift+L to Sketch keeps fill order and Inspector mounted', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Fill order layout switch #6760')
    const rect = node('rectangle', 487.5, 271.93, 25, 328.07)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    let mountCount = 0
    function InspectorMountProbe() {
      useState(() => { mountCount += 1; return null })
      return <Inspector editor={editor} />
    }
    function WorkspaceShell() {
      const { uiMode } = useInterfacePreferences()
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const [tab, setTab] = useState<'design' | 'prototype'>('design')
      return (
        <PendingEditContext.Provider value={editor}>
          <PropertiesWorkspace
            panelRef={() => {}}
            label="属性"
            resize={null}
            agent={null}
            tab={tab}
            onTab={next => setTab(next)}
            titles={{ design: '设计', prototype: '原型' }}
            documentView={uiMode === 'sketch' && state.selection.length === 0}
          >
            <InspectorMountProbe />
          </PropertiesWorkspace>
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root?.render(<WorkspaceShell />) })
    expect(mountCount).toBe(1)

    // Add second fill (#818cf8)
    const addFill = host?.querySelector<HTMLButtonElement>('[data-property-section="fill"] button[aria-label="添加填充"]')!
    expect(addFill).not.toBeNull()
    await act(async () => { addFill.click() })
    expect(editor.authoredDocument.nodes[rect.id].fills.map(f => f.color)).toEqual(['#ff0000', '#818cf8'])

    // Click "上移" on the second fill row so fills become [#818cf8, #ff0000] (top visible fill = #ff0000 red)
    const upButtons = [...(host?.querySelectorAll<HTMLButtonElement>('[data-property-section="fill"] button[title="上移"]') ?? [])]
    expect(upButtons).toHaveLength(2)
    expect(upButtons[0].disabled).toBe(true)
    expect(upButtons[1].disabled).toBe(false)
    await act(async () => { upButtons[1].click() })
    expect(editor.authoredDocument.nodes[rect.id].fills.map(f => f.color)).toEqual(['#818cf8', '#ff0000'])

    // Press Ctrl+Alt+Shift+L (Linux Sketch layout switch) + runtime cleanup
    const shortcutEvent = new KeyboardEvent('keydown', {
      key: 'L', code: 'KeyL', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true,
    })
    await act(async () => {
      const switched = applyInterfaceLayoutShortcut(shortcutEvent, editor)
      expect(switched).toBe(true)
      resetUiModeRuntime(editor, 'sketch')
      reconcileUiModeTool(editor, 'sketch')
    })

    // Layout is now Sketch, Inspector was NOT unmounted, and fills order is preserved!
    expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
    expect(mountCount).toBe(1)
    expect(editor.authoredDocument.nodes[rect.id].fills.map(f => f.color)).toEqual(['#818cf8', '#ff0000'])

    const sketchHexes = [...(host?.querySelectorAll<HTMLInputElement>('[data-property-section="fill"] input.paint-inline-color') ?? [])]
      .map(el => el.value.trim().toUpperCase())
    expect(sketchHexes).toEqual(['818CF8', 'FF0000'])
  })

  test('switching layout while an owned color preview lease is active settles it instead of cancelling it', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Property preview settle on layout switch #6760')
    const rect = node('rectangle', 0, 0, 80, 80)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    const session = ColorEditSession.open(editor, {
      kind: 'solid-fill', nodeId: rect.id, fillId: rect.fills[0].id, fillIndex: 0,
    })!
    expect(session).not.toBeNull()
    session.update({ color: '#00aa55' })
    expect(editor.propertyPreviewActive).toBe(true)

    const event = new KeyboardEvent('keydown', {
      key: 'L', code: 'KeyL', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true,
    })
    expect(applyInterfaceLayoutShortcut(event, editor)).toBe(true)
    expect(editor.authoredDocument.nodes[rect.id].fills[0].color).toBe('#00aa55')
    session.dispose()
  })
})

describe('#6762 Figma Design official Slice shortcut Ctrl+Shift+S vs S', () => {
  test('macOS Figma Design activates Slice on Ctrl+Shift+S, leaves S for Sticky note, and keeps Sketch shortcuts intact', async () => {
    const macFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }
    const winFigma: ShortcutContext = { profile: 'figma-like', platform: 'windows', uiMode: 'figma', desktop: true }
    const linuxFigma: ShortcutContext = { profile: 'figma-like', platform: 'linux', uiMode: 'figma', desktop: true }
    const macSketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }

    const keyEvent = (key: string, extra: Record<string, unknown> = {}) => ({
      key, code: `Key${key.toUpperCase()}`, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {}, ...extra,
    })

    // macOS Figma Design
    expect(resolveShortcut(keyEvent('S', { ctrlKey: true, shiftKey: true }), macFigma)?.command).toBe('set-tool-slice')
    expect(resolveShortcut(keyEvent('s'), macFigma)?.command).toBe('set-tool-sticky')
    expect(shortcutLabel('set-tool-slice', macFigma)).toBe('⌃⇧S')
    expect(toolShortcutLabel('slice', macFigma)).toBe('⌃⇧S')
    expect(shortcutLabel('set-tool-sticky', macFigma)).toBe('S')

    // Windows / Linux Figma Design (Ctrl+Shift+S stays Export copy / Save As; Slice uses Ctrl+Alt+Shift+S)
    for (const ctx of [winFigma, linuxFigma]) {
      expect(resolveShortcut(keyEvent('S', { ctrlKey: true, altKey: true, shiftKey: true }), ctx)?.command).toBe('set-tool-slice')
      expect(resolveShortcut(keyEvent('S', { ctrlKey: true, shiftKey: true }), ctx)).toBeNull()
      expect(resolveShortcut(keyEvent('s'), ctx)?.command).toBe('set-tool-sticky')
    }

    // Sketch layout keeps E = Slice, S = Section, Shift+S = Stack layout
    expect(resolveShortcut(keyEvent('e'), macSketch)?.command).toBe('set-tool-slice')
    expect(resolveShortcut(keyEvent('s'), macSketch)?.command).toBe('set-tool-section')
    expect(resolveShortcut(keyEvent('S', { shiftKey: true }), macSketch)?.command).toBe('auto-layout')

    // End-to-end dispatch on Editor
    const editor = track(new Editor(blank('Slice shortcut #6762')))
    await dispatchEditorShortcut(editor, keyEvent('S', { ctrlKey: true, shiftKey: true }), macFigma)
    expect(editor.state.tool).toBe('slice')
    await dispatchEditorShortcut(editor, keyEvent('v'), macFigma)
    expect(editor.state.tool).toBe('select')
    await dispatchEditorShortcut(editor, keyEvent('s'), macFigma)
    expect(editor.state.tool).toBe('sticky')
  })
})

describe('#6790 LocalHome folder delete undo preserves nested subfolder hierarchy and pinnedFolders', () => {
  test('restoreHomeFolder restores direct children parentId, pinnedFolders position, and respects later child moves', () => {
    let org: HomeOrganization = { folders: [], membership: {}, starred: [] }
    org = createHomeFolder(org, 'Grandparent', 'gp-1')
    org = createHomeFolder(org, 'Parent', 'parent-1', 'gp-1')
    org = createHomeFolder(org, 'Child A', 'child-a', 'parent-1')
    org = createHomeFolder(org, 'Child B', 'child-b', 'parent-1')
    org = createHomeFolder(org, 'Other', 'other-1')
    const grandparent = org.folders.find(f => f.id === 'gp-1')!
    const parent = org.folders.find(f => f.id === 'parent-1')!
    const childA = org.folders.find(f => f.id === 'child-a')!
    const childB = org.folders.find(f => f.id === 'child-b')!
    const other = org.folders.find(f => f.id === 'other-1')!

    org = moveHomeEntries(org, ['doc-1'], parent.id)
    org = toggleHomePin(org, grandparent.id)
    org = toggleHomePin(org, parent.id)
    org = toggleHomePin(org, other.id)
    expect(org.pinnedFolders).toEqual([grandparent.id, parent.id, other.id])

    const childIds = org.folders.filter(f => f.parentId === parent.id).map(f => f.id)
    const pinnedIndex = org.pinnedFolders!.indexOf(parent.id)
    const removedMembership = { 'doc-1': parent.id }

    const afterDelete = deleteHomeFolder(org, parent.id)
    expect(afterDelete.folders.find(f => f.id === childA.id)?.parentId).toBe(grandparent.id)
    expect(afterDelete.folders.find(f => f.id === childB.id)?.parentId).toBe(grandparent.id)
    expect(afterDelete.pinnedFolders).toEqual([grandparent.id, other.id])

    // Undo restores hierarchy, membership, and original pinned order
    const restored = restoreHomeFolder(afterDelete, parent, removedMembership, {
      childFolderIds: childIds,
      promotedParentId: grandparent.id,
      pinned: true,
      pinnedIndex,
    })
    expect(restored.folders.find(f => f.id === parent.id)?.parentId).toBe(grandparent.id)
    expect(restored.folders.find(f => f.id === childA.id)?.parentId).toBe(parent.id)
    expect(restored.folders.find(f => f.id === childB.id)?.parentId).toBe(parent.id)
    expect(restored.membership['doc-1']).toBe(parent.id)
    expect(restored.pinnedFolders).toEqual([grandparent.id, parent.id, other.id])

    // If user explicitly moved Child B into Other after deletion, undo does NOT clobber that move
    const movedAfterDelete: HomeOrganization = {
      ...afterDelete,
      folders: afterDelete.folders.map(f => f.id === childB.id ? { ...f, parentId: other.id } : f),
    }
    const restoredSafely = restoreHomeFolder(movedAfterDelete, parent, removedMembership, {
      childFolderIds: childIds,
      promotedParentId: grandparent.id,
      pinned: true,
      pinnedIndex,
    })
    expect(restoredSafely.folders.find(f => f.id === childA.id)?.parentId).toBe(parent.id)
    expect(restoredSafely.folders.find(f => f.id === childB.id)?.parentId).toBe(other.id)
  })

  test('LocalHome UI folder delete undo restores nested subfolder hierarchy and pinned folder state', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    let org: HomeOrganization = { folders: [], membership: {}, starred: [] }
    org = createHomeFolder(org, 'Design System', 'folder-parent')
    org = createHomeFolder(org, 'Icons', 'folder-child', 'folder-parent')
    org = toggleHomePin(org, 'folder-parent')
    const storageKey = homeOrganizationStorageKey('ws-6790')!
    localStorage.setItem(storageKey, JSON.stringify(org))

    const source: HomeSource = {
      kind: 'desktop-workspace',
      list: async () => [],
      open: async () => true,
    }

    await act(async () => {
      root?.render(
        <LocalHome
          source={source}
          ready={true}
          currentName="Current Design"
          workspaceId="ws-6790"
          onResume={() => {}}
          onNew={async () => true}
          onOpenFile={async () => true}
          onSettings={() => {}}
        />,
      )
    })

    // Navigate to Projects section
    const projectsTab = host?.querySelector<HTMLButtonElement>('[data-home-section="projects"]')
    expect(projectsTab).not.toBeNull()
    await act(async () => { projectsTab?.click() })

    // Delete parent folder ("Design System") and confirm
    const deleteButtons = [...(host?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      .filter(btn => btn.getAttribute('aria-label')?.includes('Design System') && btn.getAttribute('aria-label')?.includes('删除'))
    expect(deleteButtons.length).toBeGreaterThan(0)
    await act(async () => { deleteButtons[0].click() })

    const confirmDelete = document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-folder-delete"]')
    expect(confirmDelete).not.toBeNull()
    await act(async () => { confirmDelete?.click() })

    const storedAfterDelete = JSON.parse(localStorage.getItem(storageKey) || '{}') as HomeOrganization
    expect(storedAfterDelete.folders.some(f => f.id === 'folder-parent')).toBe(false)
    expect(storedAfterDelete.folders.find(f => f.id === 'folder-child')?.parentId).toBeUndefined()
    expect(storedAfterDelete.pinnedFolders ?? []).not.toContain('folder-parent')

    // Click Undo ("撤销")
    const undoButton = host?.querySelector<HTMLButtonElement>('[data-home-command="undo-folder-delete"]')
    expect(undoButton).not.toBeNull()
    await act(async () => { undoButton?.click() })

    const storedAfterUndo = JSON.parse(localStorage.getItem(storageKey) || '{}') as HomeOrganization
    expect(storedAfterUndo.folders.some(f => f.id === 'folder-parent')).toBe(true)
    expect(storedAfterUndo.folders.find(f => f.id === 'folder-child')?.parentId).toBe('folder-parent')
    expect(storedAfterUndo.pinnedFolders).toContain('folder-parent')
  })
})
