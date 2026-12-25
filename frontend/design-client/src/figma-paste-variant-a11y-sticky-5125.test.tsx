// @vitest-environment jsdom
// Regression suite for Issue #5125 (13 sub-bugs across special paste, same variant
// selection, accessibility toggles, sticky notes, and Figma minimap).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BoardPanel } from './BoardPanel'
import { boardObjects, figjamStickyDefaultFill, figjamStickyPalette, nextStickyNoteBounds, nextStickyNoteObjects, stickyNoteNextGap } from './board-tools'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import * as Components from './components'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { modalTabStops } from './modal-keyboard'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, stroke, validateDocument } from './model'
import { copyProperties, pasteProperties, pasteSelectiveProperties, PROPERTY_PREFIX, readProperties } from './property-clipboard'
import { querySelection } from './selection-queries'
import { CanvasTextEditor } from './TextEditor'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
let savedCoreDesktop: PropertyDescriptor | undefined
let savedPlatform: PropertyDescriptor | undefined

function makeEditor(doc = blank('Issue5125')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function installDesktopClipboard(initial: Record<string, unknown> = {}) {
  let state: Record<string, unknown> = { ...initial }
  const write = vi.fn(async (next: Record<string, unknown>) => {
    state = { ...next }
    return { status: 'ok' }
  })
  const read = vi.fn(async () => ({ status: 'ok', ...state }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    writable: true,
    value: { version: 1, clipboard: { write, read } },
  })
  return {
    write,
    read,
    set(next: Record<string, unknown>) { state = { ...next } },
    get value() { return state },
  }
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver === 'undefined') {
    ;(globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  savedCoreDesktop = Object.getOwnPropertyDescriptor(window, 'coreDesktop')
  savedPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  mount.remove()
  closeCommandSearch()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  if (savedCoreDesktop) Object.defineProperty(window, 'coreDesktop', savedCoreDesktop)
  else delete (window as unknown as Record<string, unknown>).coreDesktop
  if (savedPlatform) Object.defineProperty(navigator, 'platform', savedPlatform)
  vi.restoreAllMocks()
})

describe('#5125 Group 1: Special Paste (⌥⌘V Paste Properties / ⇧⌘R Paste to Replace)', () => {
  test('1.1 ⌥⌘V omits empty bindings/styleRefs so Select same properties matches source and target', async () => {
    const doc = blank('PasteProps')
    const rectA = node('rectangle', 0, 0, 100, 80)
    rectA.name = 'RectA'
    rectA.fills = [paint('#ff0000')]
    const rectB = node('rectangle', 140, 0, 120, 60)
    rectB.name = 'RectB'
    rectB.fills = [paint('#00aa00')]
    doc.nodes = { [rectA.id]: rectA, [rectB.id]: rectB }
    doc.pages[0].children = [rectA.id, rectB.id]
    const editor = makeEditor(doc)
    installDesktopClipboard()

    editor.select([rectA.id])
    await dispatchEditorCommand(editor, 'copy-properties')
    editor.select([rectB.id])
    await dispatchEditorCommand(editor, 'paste-properties')

    const pasted = editor.state.doc.nodes[rectB.id]
    expect(pasted.fills[0].color).toBe('#ff0000')
    expect(pasted.bindings).toBeUndefined()
    expect(pasted.styleRefs).toBeUndefined()

    await dispatchEditorCommand(editor, 'select-properties')
    expect(new Set(editor.state.selection)).toEqual(new Set([rectA.id, rectB.id]))

    // Defense-in-depth: pre-existing empty {} objects still match undefined in querySelection.
    const legacyDoc = structuredClone(editor.state.doc)
    legacyDoc.nodes[rectB.id].bindings = {}
    legacyDoc.nodes[rectB.id].styleRefs = {}
    expect(new Set(querySelection(legacyDoc, legacyDoc.pages[0].id, [rectB.id], 'properties', 'figma')))
      .toEqual(new Set([rectA.id, rectB.id]))

    // Selective paste (fills-replace / borders-replace) also never writes empty {}.
    const selDoc = blank('Selective')
    const sA = node('rectangle', 0, 0, 40, 40); sA.fills = [paint('#123456')]; sA.strokes = [stroke('#654321', 2)]
    const sB = node('rectangle', 60, 0, 40, 40); sB.fills = [paint('#abcdef')]
    selDoc.nodes = { [sA.id]: sA, [sB.id]: sB }; selDoc.pages[0].children = [sA.id, sB.id]
    const packet = readProperties(copyProperties(selDoc, sA.id))
    pasteSelectiveProperties(selDoc, [sB.id], packet, 'fills-replace')
    pasteSelectiveProperties(selDoc, [sB.id], packet, 'borders-replace')
    expect(selDoc.nodes[sB.id].bindings).toBeUndefined()
    expect(selDoc.nodes[sB.id].styleRefs).toBeUndefined()
    validateDocument(selDoc)
  })

  test('1.2 ⇧⌘R (Paste to Replace) never hijacks or consumes a property-only clipboard packet', async () => {
    const doc = blank('ReplaceRejectProps')
    const rectA = node('rectangle', 0, 0, 80, 60)
    rectA.fills = [paint('#ff0000')]
    const rectC = node('rectangle', 120, 0, 90, 70)
    rectC.fills = [paint('#00aa00')]
    doc.nodes = { [rectA.id]: rectA, [rectC.id]: rectC }
    doc.pages[0].children = [rectA.id, rectC.id]
    const editor = makeEditor(doc)
    const clip = installDesktopClipboard()

    // First copy layer A, then overwrite clipboard with properties of A.
    editor.select([rectA.id])
    await dispatchEditorCommand(editor, 'copy')
    await dispatchEditorCommand(editor, 'copy-properties')
    expect(String(clip.value.text)).toContain(PROPERTY_PREFIX)

    editor.select([rectC.id])
    const before = editor.state.doc
    const versionBefore = editor.state.version
    await dispatchEditorCommand(editor, 'paste-to-replace')

    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[rectC.id]).toBeDefined()
    expect(editor.state.doc.nodes[rectC.id].fills[0].color).toBe('#00aa00')
    expect(editor.state.message).toContain('粘贴替换')
  })

  test('1.3 ⌥⌘V does not fall back to stale in-memory copiedPackets after clipboard is overwritten with plain text', async () => {
    const doc = blank('StaleClipboard')
    const rectA = node('rectangle', 0, 0, 80, 60)
    rectA.fills = [paint('#ff0000')]
    const rectD = node('rectangle', 120, 0, 80, 60)
    rectD.fills = [paint('#00aa00')]
    doc.nodes = { [rectA.id]: rectA, [rectD.id]: rectD }
    doc.pages[0].children = [rectA.id, rectD.id]
    const editor = makeEditor(doc)
    const clip = installDesktopClipboard()

    editor.select([rectA.id])
    await dispatchEditorCommand(editor, 'copy')

    // External app overwrites OS clipboard with unrelated plain text.
    clip.set({ text: 'unrelated' })

    editor.select([rectD.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'paste-properties')

    expect(editor.state.doc).toBe(before)
    expect(editor.state.doc.nodes[rectD.id].fills[0].color).toBe('#00aa00')
    expect(editor.state.message).toContain('剪贴板中没有属性')
  })

  test('1.4 ⇧⌘R (Paste to Replace) preserves auto-layout Hug sizing (hug/hug)', async () => {
    const doc = blank('HugReplace')
    const pill = node('frame', 20, 20, 120, 44)
    pill.name = 'HugPill'
    pill.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 16, 10, 16], gap: 8 }
    pill.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const child = node('rectangle', 0, 0, 60, 20)
    pill.children = [child.id]

    const placeholder = node('rectangle', 240, 100, 48, 40)
    placeholder.name = 'Placeholder'
    doc.nodes = { [pill.id]: pill, [child.id]: child, [placeholder.id]: placeholder }
    doc.pages[0].children = [pill.id, placeholder.id]

    const editor = makeEditor(doc)
    installDesktopClipboard()

    editor.select([pill.id])
    await dispatchEditorCommand(editor, 'copy')
    editor.select([placeholder.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'paste-to-replace')

    expect(editor.state.doc.nodes[placeholder.id]).toBeUndefined()
    const replacedId = editor.state.selection[0]
    const replaced = editor.state.doc.nodes[replacedId]
    expect(replaced).toBeDefined()
    expect(replaced.layout?.mode).toBe('horizontal')
    expect(replaced.sizing?.width).toBe('hug')
    expect(replaced.sizing?.height).toBe('hug')
    expect(replaced.width).toBeCloseTo(92, 4)
    expect(replaced.height).toBeCloseTo(40, 4)
    validateDocument(editor.state.doc)

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('1.5 ⇧⌘R (Paste to Replace) preserves auto-width text (hug/hug, wrap: false)', async () => {
    const doc = blank('AutoWidthReplace')
    const autoText = node('text', 20, 20, 140, 24)
    autoText.name = 'AutoWidthText'
    autoText.text = 'Hello Auto Width'
    autoText.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    autoText.textStyle = { ...defaultTextStyle(), wrap: false }

    const placeholder = node('rectangle', 220, 90, 50, 40)
    placeholder.name = 'Placeholder'
    doc.nodes = { [autoText.id]: autoText, [placeholder.id]: placeholder }
    doc.pages[0].children = [autoText.id, placeholder.id]

    const editor = makeEditor(doc)
    installDesktopClipboard()

    editor.select([autoText.id])
    await dispatchEditorCommand(editor, 'copy')
    editor.select([placeholder.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'paste-to-replace')

    expect(editor.state.doc.nodes[placeholder.id]).toBeUndefined()
    const replacedId = editor.state.selection[0]
    const replaced = editor.state.doc.nodes[replacedId]
    expect(replaced.kind).toBe('text')
    expect(replaced.sizing?.width).toBe('hug')
    expect(replaced.sizing?.height).toBe('hug')
    expect(replaced.textStyle?.wrap).toBe(false)
    validateDocument(editor.state.doc)

    // Replacing a hug target with a plain rectangle still clamps hug -> fixed cleanly.
    const plain = node('rectangle', 400, 20, 36, 24)
    editor.change('add-plain', d => { d.nodes[plain.id] = plain; d.pages[0].children.push(plain.id) })
    editor.select([plain.id])
    await dispatchEditorCommand(editor, 'copy')
    editor.select([replacedId])
    await dispatchEditorCommand(editor, 'paste-to-replace')
    const plainCopy = editor.state.doc.nodes[editor.state.selection[0]]
    expect(plainCopy.kind).toBe('rectangle')
    expect(plainCopy.sizing?.width).toBe('fixed')
    expect(plainCopy.sizing?.height).toBe('fixed')
    validateDocument(editor.state.doc)

    // Undo back to before first paste-to-replace.
    editor.undo()
    editor.undo()
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })
})

describe('#5125 Group 2: Select Same Variant & Locked Layer Same-Fill', () => {
  test('2.1 & 2.2 Select same variant matches overridden instances and never cross-selects unrelated component sets', async () => {
    const doc = blank('Variants')
    doc.schemaVersion = 10
    const buttonSet = node('frame', 0, 0, 240, 80)
    buttonSet.name = 'ButtonSet'
    buttonSet.componentSet = true
    const btnDefault = node('frame', 10, 10, 100, 40)
    btnDefault.name = 'State=Default'
    const btnDefaultText = node('text', 8, 8, 60, 20)
    btnDefaultText.text = 'Button'
    btnDefaultText.componentKey = 't1'
    const btnDefaultIcon = node('rectangle', 74, 10, 16, 16)
    btnDefaultIcon.componentKey = 'i1'
    btnDefault.children = [btnDefaultText.id, btnDefaultIcon.id]
    btnDefault.component = {
      variants: { State: 'Default' },
      properties: {
        label: { name: 'Label', kind: 'text', targetKey: 't1', defaultValue: 'Button' },
        icon: { name: 'Show Icon', kind: 'boolean', targetKey: 'i1', defaultValue: true },
      },
    }
    const btnHover = node('frame', 120, 10, 100, 40)
    btnHover.name = 'State=Hover'
    const btnHoverText = node('text', 8, 8, 60, 20)
    btnHoverText.text = 'Button'
    btnHoverText.componentKey = 't1'
    const btnHoverIcon = node('rectangle', 74, 10, 16, 16)
    btnHoverIcon.componentKey = 'i1'
    btnHover.children = [btnHoverText.id, btnHoverIcon.id]
    btnHover.component = {
      variants: { State: 'Hover' },
      properties: {
        label: { name: 'Label', kind: 'text', targetKey: 't1', defaultValue: 'Button' },
        icon: { name: 'Show Icon', kind: 'boolean', targetKey: 'i1', defaultValue: true },
      },
    }
    buttonSet.children = [btnDefault.id, btnHover.id]

    const badgeSet = node('frame', 300, 0, 120, 80)
    badgeSet.name = 'BadgeSet'
    badgeSet.componentSet = true
    const badgeDefault = node('frame', 10, 10, 80, 32)
    badgeDefault.name = 'State=Default'
    badgeDefault.component = { variants: { State: 'Default' }, properties: {} }
    badgeSet.children = [badgeDefault.id]

    doc.nodes = {
      [buttonSet.id]: buttonSet,
      [btnDefault.id]: btnDefault, [btnDefaultText.id]: btnDefaultText, [btnDefaultIcon.id]: btnDefaultIcon,
      [btnHover.id]: btnHover, [btnHoverText.id]: btnHoverText, [btnHoverIcon.id]: btnHoverIcon,
      [badgeSet.id]: badgeSet, [badgeDefault.id]: badgeDefault,
    }
    doc.pages[0].children = [buttonSet.id, badgeSet.id]

    const inst1Id = Components.insertInstance(doc, btnDefault.id, doc.pages[0].id, { x: 0, y: 140 })
    const inst2Id = Components.insertInstance(doc, btnDefault.id, doc.pages[0].id, { x: 120, y: 140 })
    const instHoverId = Components.insertInstance(doc, btnHover.id, doc.pages[0].id, { x: 240, y: 140 })

    const editor = makeEditor(doc)
    editor.setComponentProperty(inst1Id, 'label', 'OK')
    editor.setComponentProperty(inst1Id, 'icon', true)
    editor.setComponentProperty(inst2Id, 'label', 'Cancel')
    editor.setComponentProperty(inst2Id, 'icon', false)
    editor.setComponentProperty(instHoverId, 'label', 'OK')

    // 2.1: Selecting inst1 matches inst2 despite text/boolean overrides, and excludes hover & master.
    editor.select([inst1Id])
    await dispatchEditorCommand(editor, 'select-variant')
    expect(new Set(editor.state.selection)).toEqual(new Set([inst1Id, inst2Id]))

    // 2.2: Selecting ButtonSet/State=Default stays inside ButtonSet and NEVER selects BadgeSet/State=Default.
    editor.select([btnDefault.id])
    await dispatchEditorCommand(editor, 'select-variant')
    expect(editor.state.selection).toEqual([btnDefault.id])
  })

  test('2.3 Select same fill on a locked layer keeps it selected instead of clearing to []', async () => {
    const doc = blank('LockedSameFill')
    const lockedUnique = node('rectangle', 0, 0, 80, 60)
    lockedUnique.name = 'LockedUnique'
    lockedUnique.fills = [paint('#4455aa')]
    lockedUnique.locked = true
    const other = node('rectangle', 120, 0, 80, 60)
    other.fills = [paint('#99cc33')]
    doc.nodes = { [lockedUnique.id]: lockedUnique, [other.id]: other }
    doc.pages[0].children = [lockedUnique.id, other.id]

    const editor = makeEditor(doc)
    editor.select([lockedUnique.id])
    await dispatchEditorCommand(editor, 'select-fill')
    expect(editor.state.selection).toEqual([lockedUnique.id])

    // When an unlocked layer shares the fill and another unselected locked layer shares it:
    // keep the selected locked layer + unlocked match, while still excluding unselected locked layers.
    const unlockedMatch = node('rectangle', 240, 0, 80, 60)
    unlockedMatch.fills = [paint('#4455aa')]
    const otherLocked = node('rectangle', 360, 0, 80, 60)
    otherLocked.fills = [paint('#4455aa')]
    otherLocked.locked = true
    editor.change('add-matches', d => {
      d.nodes[unlockedMatch.id] = unlockedMatch
      d.nodes[otherLocked.id] = otherLocked
      d.pages[0].children.push(unlockedMatch.id, otherLocked.id)
    })
    editor.select([lockedUnique.id])
    await dispatchEditorCommand(editor, 'select-fill')
    expect(new Set(editor.state.selection)).toEqual(new Set([lockedUnique.id, unlockedMatch.id]))
    expect(editor.state.selection).not.toContain(otherLocked.id)
  })
})

describe('#5125 Group 3: Accessibility Toggles', () => {
  test('3.1 a11y-ignore-text-shortcuts prevents ⌘[ / ⌘] from reordering layers while editing text', async () => {
    const doc = blank('IgnoreTextShortcuts')
    const backRect = node('rectangle', 0, 0, 160, 80)
    backRect.name = 'BackRect'
    const frontText = node('text', 10, 10, 140, 40)
    frontText.name = 'FrontText'
    frontText.text = 'Hello'
    frontText.fontSize = 16
    frontText.textStyle = defaultTextStyle()
    doc.nodes = { [backRect.id]: backRect, [frontText.id]: frontText }
    doc.pages[0].children = [backRect.id, frontText.id]

    interfacePreference.set({ uiMode: 'figma', figmaIgnoreTextShortcuts: true })
    const editor = makeEditor(doc)
    editor.select([frontText.id])

    await act(async () => {
      root.render(
        <CanvasTextEditor
          node={editor.state.doc.nodes[frontText.id]}
          document={editor.state.doc}
          editor={editor}
          matrix={[1, 0, 0, 1, 10, 10]}
          onClose={vi.fn()}
          onPreview={vi.fn()}
        />,
      )
    })
    const textarea = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
    expect(textarea).not.toBeNull()
    expect(document.activeElement).toBe(textarea)

    // With figmaIgnoreTextShortcuts enabled, ⌘[ and ⌘] must NOT reorder layers.
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }))
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.pages[0].children).toEqual([backRect.id, frontText.id])
    expect(editor.canUndo).toBe(false)

    // Turning the toggle off restores the normal Figma ⌘[ reorder behavior.
    interfacePreference.set({ figmaIgnoreTextShortcuts: false })
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.pages[0].children).toEqual([frontText.id, backRect.id])
  })

  test('3.2 a11y-simplify-actions-focus keeps Shift+Tab in ⌘K off the × close button', async () => {
    const editor = makeEditor(blank('SimplifyFocus'))
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', figmaSimplifyActionsFocus: true })

    await act(async () => {
      requestCommandSearch(null)
      root.render(<CommandSearch editor={editor} />)
    })

    const dialog = document.querySelector<HTMLElement>('.command-search-dialog')
    const input = document.querySelector<HTMLInputElement>('.command-search-dialog input[role="combobox"]')
    const closeButton = document.querySelector<HTMLButtonElement>('.command-search-dialog button[aria-label="关闭命令搜索"]')
    expect(dialog).not.toBeNull()
    expect(input).not.toBeNull()
    expect(closeButton).not.toBeNull()
    expect(closeButton?.tabIndex).toBe(-1)
    expect(modalTabStops(dialog as HTMLElement)).toEqual([input])
    expect(document.activeElement).toBe(input)

    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    await act(async () => {
      input?.dispatchEvent(shiftTab)
    })
    expect(shiftTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input)
    expect(document.activeElement).not.toBe(closeButton)

    // Turning the toggle off makes the close button reachable in the Tab order again.
    await act(async () => {
      interfacePreference.set({ figmaSimplifyActionsFocus: false })
    })
    expect(closeButton?.tabIndex).toBe(0)
    expect(modalTabStops(dialog as HTMLElement)).toContain(closeButton)
  })
})

describe('#5125 Group 4: Sticky Notes & Figma Minimap', () => {
  test('4.1 BoardPanel renders clickable figjamStickyPalette swatches and updates sticky fill', async () => {
    const doc = blank('StickyPalette')
    doc.schemaVersion = 10
    const created = boardObjects('sticky', { x: 40, y: 40, width: 240, height: 240 }, 'zh-CN')
    for (const n of created.nodes) doc.nodes[n.id] = n
    doc.pages[0].children = [created.root]
    const editor = makeEditor(doc)
    editor.select([created.root])

    await act(async () => {
      root.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[created.root]} />)
    })

    const palette = mount.querySelector<HTMLElement>('[data-testid="sticky-color-palette"]')
    expect(palette).not.toBeNull()
    const swatches = [...(palette?.querySelectorAll<HTMLButtonElement>('button[data-color]') ?? [])]
    expect(swatches.length).toBe(figjamStickyPalette.length)
    expect(swatches.find(btn => btn.dataset.color === figjamStickyDefaultFill)?.getAttribute('aria-pressed')).toBe('true')

    const pinkSwatch = swatches.find(btn => btn.dataset.color === '#FFA8DB')
    expect(pinkSwatch).toBeDefined()
    await act(async () => { pinkSwatch?.click() })
    expect(editor.state.doc.nodes[created.root].fills[0].color).toBe('#FFA8DB')

    // Re-render reflects active state and undo restores default fill in one step.
    await act(async () => {
      root.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[created.root]} />)
    })
    expect(mount.querySelector('[data-testid="sticky-swatch-ffa8db"]')?.getAttribute('aria-pressed')).toBe('true')
    editor.undo()
    expect(editor.state.doc.nodes[created.root].fills[0].color).toBe(figjamStickyDefaultFill)

    // Locked sticky disables swatches and ignores clicks.
    editor.update([created.root], { locked: true }, '锁定便签')
    await act(async () => {
      root.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[created.root]} />)
    })
    const lockedPink = mount.querySelector<HTMLButtonElement>('[data-testid="sticky-swatch-ffa8db"]')
    expect(lockedPink?.disabled).toBe(true)
    await act(async () => { lockedPink?.click() })
    expect(editor.state.doc.nodes[created.root].fills[0].color).toBe(figjamStickyDefaultFill)
  })

  test('4.2 ⌃Enter / ⌘Enter next sticky note inherits previous custom color and width', async () => {
    const doc = blank('StickyInherit')
    doc.schemaVersion = 10
    const created = boardObjects('sticky', { x: 100, y: 100, width: 320, height: 240 }, 'zh-CN')
    const stickyRoot = created.nodes.find(n => n.id === created.root)
    expect(stickyRoot).toBeDefined()
    if (stickyRoot) stickyRoot.fills = [paint('#FFA8DB')]
    for (const n of created.nodes) doc.nodes[n.id] = n
    doc.pages[0].children = [created.root]

    const bounds = nextStickyNoteBounds(doc.nodes[created.root])
    expect(bounds).toEqual({ x: 100 + 320 + stickyNoteNextGap, y: 100, width: 320, height: 240 })

    const sibling = nextStickyNoteObjects(doc.nodes[created.root], 'zh-CN')
    const siblingRoot = sibling.nodes.find(n => n.id === sibling.root)
    const siblingText = sibling.nodes.find(n => n.kind === 'text')
    expect(siblingRoot?.width).toBe(320)
    expect(siblingRoot?.height).toBe(240)
    expect(siblingRoot?.fills[0].color).toBe('#FFA8DB')
    expect(siblingRoot?.fills[0].id).not.toBe(doc.nodes[created.root].fills[0].id)
    expect(siblingText?.width).toBe(288)

    // Exercise ⌃Enter inside CanvasTextEditor invoking the sibling creation callback.
    const editor = makeEditor(doc)
    editor.select([created.root])
    const bodyTextId = doc.nodes[created.root].children[0]
    let createdNextId: string | null = null
    await act(async () => {
      root.render(
        <CanvasTextEditor
          node={editor.state.doc.nodes[bodyTextId]}
          document={editor.state.doc}
          editor={editor}
          matrix={[1, 0, 0, 1, 116, 116]}
          onClose={vi.fn()}
          onPreview={vi.fn()}
          onPrimaryEnter={() => {
            const currentRoot = editor.state.doc.nodes[created.root]
            const next = nextStickyNoteObjects(currentRoot, 'zh-CN')
            editor.change('创建便签', draft => {
              for (const n of next.nodes) draft.nodes[n.id] = n
              draft.pages[0].children.push(next.root)
            }, [next.root])
            createdNextId = next.root
          }}
        />,
      )
    })
    const textarea = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
    expect(textarea).not.toBeNull()
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(createdNextId).not.toBeNull()
    const nextNode = createdNextId ? editor.state.doc.nodes[createdNextId] : undefined
    expect(nextNode?.width).toBe(320)
    expect(nextNode?.height).toBe(240)
    expect(nextNode?.fills[0].color).toBe('#FFA8DB')
    validateDocument(editor.state.doc)
  })

  test('4.3 Figma ⌘K searches and toggles 迷你地图 / Minimap', async () => {
    const editor = makeEditor(blank('FigmaMinimap'))
    const context = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }

    // Chinese query for minimap
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const zhEntries = commandSearchEntries(editor, context, 'zh-CN')
    const zhMatches = filterCommandSearch(zhEntries, '迷你地图')
    const zhMinimap = zhMatches.find(entry => entry.id === 'toggle-overview')
    expect(zhMinimap).toBeDefined()
    expect(zhMinimap?.disabled).toBe(false)

    // English query: Minimap
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const enEntries = commandSearchEntries(editor, context, 'en')
    const enMatches = filterCommandSearch(enEntries, 'Minimap')
    expect(enMatches.some(entry => entry.id === 'toggle-overview' && !entry.disabled)).toBe(true)

    // Executing the command toggles editor.state.showOverview cleanly in Figma mode.
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    expect(editor.state.showOverview).toBeFalsy()
    await runCommandSearch(editor, zhMinimap as NonNullable<typeof zhMinimap>, context)
    expect(editor.state.showOverview).toBe(true)
    await runCommandSearch(editor, zhMinimap as NonNullable<typeof zhMinimap>, context)
    expect(editor.state.showOverview).toBe(false)
  })
})
