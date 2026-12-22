// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { BoardPanel } from './BoardPanel'
import { CommandSearch } from './CommandSearch'
import { CanvasTextEditor } from './TextEditor'
import { boardObjects, figjamStickyPalette, nextStickyNoteBounds } from './board-tools'
import { commandSearchEntries } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { modalTabStops } from './modal-keyboard'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, identity, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { copyProperties, pasteProperties, readProperties } from './property-clipboard'
import { querySelection } from './selection-queries'
import { shortcutPreference } from './shortcut-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null
const editors: Editor[] = []
const originalClipboard = navigator.clipboard

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(await readFile(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm'))),
    font: new Uint8Array(await readFile(resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf'))),
  })
})

afterEach(() => {
  if (root) {
    act(() => { root!.unmount() })
    root = null
  }
  container?.remove()
  container = null
  closeCommandSearch()
  editors.splice(0).forEach(editor => editor.dispose())
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard })
  interfacePreference.reset()
  shortcutPreference.reset()
})

function mount(element: React.ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => { root!.render(element) })
  return container
}

function mockWebClipboard(initialText = '') {
  let text = initialText
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (next: string) => { text = next },
      readText: async () => text,
    },
  })
  return {
    get: () => text,
    set: (next: string) => { text = next },
  }
}

describe('#5125 Special Paste (Opt+Cmd+V / Shift+Cmd+R)', () => {
  test('pasteProperties omits empty bindings/styleRefs so Select same properties matches source and target', () => {
    const doc = blank('paste-props')
    const a = node('rectangle', 0, 0, 80, 60)
    a.fills = [paint('#ff0000')]
    const b = node('rectangle', 100, 0, 80, 60)
    b.fills = [paint('#00ff00')]
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]

    const packetText = copyProperties(doc, a.id, 'all')
    const packet = readProperties(packetText)
    pasteProperties(doc, [b.id], packet)

    expect(doc.nodes[b.id].bindings).toBeUndefined()
    expect(doc.nodes[b.id].styleRefs).toBeUndefined()
    const matched = querySelection(doc, doc.pages[0].id, [b.id], 'properties', 'figma')
    expect(new Set(matched)).toEqual(new Set([a.id, b.id]))
  })

  test('Shift+Cmd+R rejects property clipboard and Opt+Cmd+V does not fall back to stale in-memory copy after plain text overwrite', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const clip = mockWebClipboard()
    const doc = blank('clipboard-isolation')
    const red = node('rectangle', 0, 0, 60, 60)
    red.fills = [paint('#ff0000')]
    const green = node('rectangle', 100, 0, 60, 60)
    green.fills = [paint('#00ff00')]
    const green2 = node('rectangle', 200, 0, 60, 60)
    green2.fills = [paint('#00ff00')]
    doc.nodes[red.id] = red
    doc.nodes[green.id] = green
    doc.nodes[green2.id] = green2
    doc.pages[0].children = [red.id, green.id, green2.id]

    const editor = new Editor(doc)
    editors.push(editor)

    // 1. Copy properties of red, then run Shift+Cmd+R (paste-to-replace) on green: must NOT hijack green fill!
    editor.select([red.id])
    await dispatchEditorCommand(editor, 'copy-properties')
    editor.select([green.id])
    await dispatchEditorCommand(editor, 'paste-to-replace')
    expect(editor.state.doc.nodes[green.id].fills[0].color).toBe('#00ff00')
    expect(editor.state.message).toContain('粘贴替换')

    // 2. Copy red layer (populates in-memory copiedPackets), overwrite OS clipboard with plain text, then Opt+Cmd+V on green2: must NOT paint green2 red!
    editor.select([red.id])
    await dispatchEditorCommand(editor, 'copy')
    clip.set('unrelated')
    editor.select([green2.id])
    await dispatchEditorCommand(editor, 'paste-properties')
    expect(editor.state.doc.nodes[green2.id].fills[0].color).toBe('#00ff00')
  })

  test('Shift+Cmd+R preserves Auto Layout Hug and Auto-Width Text sizing + wrap=false', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    mockWebClipboard()
    const doc = blank('replace-hug')
    const hugPill = node('frame', 0, 0, 48, 40)
    hugPill.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 12, 8, 12], gap: 8 }
    hugPill.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const pillChild = node('rectangle', 0, 0, 24, 24)
    hugPill.children = [pillChild.id]

    const autoText = node('text', 0, 100, 80, 24)
    autoText.text = 'Hello world'
    autoText.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    autoText.textStyle = { ...defaultTextStyle(), wrap: false }

    const placeholder1 = node('rectangle', 200, 0, 100, 50)
    const placeholder2 = node('rectangle', 200, 100, 100, 50)

    doc.nodes[hugPill.id] = hugPill
    doc.nodes[pillChild.id] = pillChild
    doc.nodes[autoText.id] = autoText
    doc.nodes[placeholder1.id] = placeholder1
    doc.nodes[placeholder2.id] = placeholder2
    doc.pages[0].children = [hugPill.id, autoText.id, placeholder1.id, placeholder2.id]

    const editor = new Editor(doc)
    editors.push(editor)

    editor.select([hugPill.id])
    await dispatchEditorCommand(editor, 'copy')
    editor.select([placeholder1.id])
    await dispatchEditorCommand(editor, 'paste-to-replace')
    const replacedPill = editor.state.doc.nodes[editor.state.selection[0]]
    expect(replacedPill.sizing?.width).toBe('hug')
    expect(replacedPill.sizing?.height).toBe('hug')

    editor.select([autoText.id])
    await dispatchEditorCommand(editor, 'copy')
    editor.select([placeholder2.id])
    await dispatchEditorCommand(editor, 'paste-to-replace')
    const replacedText = editor.state.doc.nodes[editor.state.selection[0]]
    expect(replacedText.kind).toBe('text')
    expect(replacedText.sizing?.width).toBe('hug')
    expect(replacedText.sizing?.height).toBe('hug')
    expect(replacedText.textStyle?.wrap).toBe(false)
  })
})

describe('#5125 Select Same Variant & Locked Layer Same-Property Selection', () => {
  test('select-variant matches instances with differing property overrides and isolates component sets', () => {
    const doc = blank('variants')
    const btnSet = node('frame', 0, 0, 200, 80)
    btnSet.componentSet = true
    const btnDefault = node('frame', 0, 0, 80, 40)
    btnDefault.component = { variants: { State: 'Default' }, properties: { label: { kind: 'text', name: 'Label', defaultValue: 'OK', targetKey: 'label-node' } } }
    btnSet.children = [btnDefault.id]

    const badgeSet = node('frame', 300, 0, 200, 80)
    badgeSet.componentSet = true
    const badgeDefault = node('frame', 0, 0, 80, 40)
    badgeDefault.component = { variants: { State: 'Default' }, properties: {} }
    badgeSet.children = [badgeDefault.id]

    const inst1 = node('frame', 0, 120, 80, 40)
    inst1.instance = { componentId: btnDefault.id, overrides: {}, propertyValues: { label: 'OK' } }
    const inst2 = node('frame', 100, 120, 80, 40)
    inst2.instance = { componentId: btnDefault.id, overrides: {}, propertyValues: { label: 'Cancel' } }

    doc.nodes = {
      [btnSet.id]: btnSet,
      [btnDefault.id]: btnDefault,
      [badgeSet.id]: badgeSet,
      [badgeDefault.id]: badgeDefault,
      [inst1.id]: inst1,
      [inst2.id]: inst2,
    }
    doc.pages[0].children = [btnSet.id, badgeSet.id, inst1.id, inst2.id]

    // Instances pointing to the same variant match despite differing propertyValues
    const matchedInsts = querySelection(doc, doc.pages[0].id, [inst1.id], 'variant', 'figma')
    expect(new Set(matchedInsts)).toEqual(new Set([inst1.id, inst2.id]))

    // Main variant does NOT cross-select an unrelated component set sharing { State: 'Default' }
    const matchedMain = querySelection(doc, doc.pages[0].id, [btnDefault.id], 'variant', 'figma')
    expect(matchedMain).toEqual([btnDefault.id])
  })

  test('locked layer running select-fill retains itself instead of clearing selection to []', () => {
    const doc = blank('locked-select-fill')
    const lockedUnique = node('rectangle', 0, 0, 80, 60)
    lockedUnique.fills = [paint('#123456')]
    lockedUnique.locked = true
    const other = node('rectangle', 100, 0, 80, 60)
    other.fills = [paint('#abcdef')]
    doc.nodes[lockedUnique.id] = lockedUnique
    doc.nodes[other.id] = other
    doc.pages[0].children = [lockedUnique.id, other.id]

    const result = querySelection(doc, doc.pages[0].id, [lockedUnique.id], 'fill', 'figma')
    expect(result).toEqual([lockedUnique.id])
  })
})

describe('#5125 Accessibility Toggles', () => {
  test('a11y-ignore-text-shortcuts prevents Cmd+[ from reordering layers while editing text', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', figmaIgnoreTextShortcuts: true })
    shortcutPreference.set('figma-like')
    const doc = blank('a11y-text')
    const back = node('rectangle', 0, 0, 120, 80)
    const front = node('text', 10, 10, 100, 30)
    front.text = 'FrontText'
    doc.nodes[back.id] = back
    doc.nodes[front.id] = front
    doc.pages[0].children = [back.id, front.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([front.id])

    const view = mount(
      <CanvasTextEditor
        editor={editor}
        document={editor.state.doc}
        node={front}
        matrix={identity()}
        onPreview={() => {}}
        onClose={() => {}}
      />,
    )
    const textarea = view.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    act(() => {
      textarea.focus()
      textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: '[',
        code: 'BracketLeft',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(editor.state.doc.pages[0].children).toEqual([back.id, front.id])
  })

  test('a11y-simplify-actions-focus removes the close button from CommandSearch tab stops', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', figmaSimplifyActionsFocus: true })
    const doc = blank('a11y-cmd')
    const editor = new Editor(doc)
    editors.push(editor)

    mount(<CommandSearch editor={editor} />)
    act(() => { requestCommandSearch() })
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="关闭命令搜索"]')!
    expect(closeBtn).not.toBeNull()
    expect(closeBtn.tabIndex).toBe(-1)
    expect(modalTabStops(dialog)).not.toContain(closeBtn)
  })
})

describe('#5125 Sticky Notes & Minimap in Figma Command Search', () => {
  test('BoardPanel renders figjamStickyPalette swatches and nextStickyNoteBounds preserves custom width', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('sticky-panel')
    doc.schemaVersion = 10
    const created = boardObjects('sticky', { x: 40, y: 40, width: 320, height: 240 }, 'zh-CN')
    for (const item of created.nodes) doc.nodes[item.id] = item
    doc.pages[0].children = [created.root]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([created.root])

    const view = mount(
      <PendingEditContext.Provider value={editor}>
        <BoardPanel editor={editor} node={editor.state.doc.nodes[created.root]} />
      </PendingEditContext.Provider>,
    )

    const swatches = view.querySelectorAll<HTMLButtonElement>('[data-testid="sticky-color-swatch"]')
    expect(swatches.length).toBe(figjamStickyPalette.length)

    const pinkSwatch = view.querySelector<HTMLButtonElement>('[data-testid="sticky-color-swatch"][data-color="#FFA8DB"]')!
    expect(pinkSwatch).not.toBeNull()
    act(() => { pinkSwatch.click() })
    expect(editor.state.doc.nodes[created.root].fills[0].color).toBe('#FFA8DB')

    const nextBounds = nextStickyNoteBounds(editor.state.doc.nodes[created.root])
    expect(nextBounds.width).toBe(320)
    expect(nextBounds.x).toBe(40 + 320 + 24)
  })

  test('Minimap (toggle-overview) is searchable in Figma Command Search', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('minimap-cmd')
    const editor = new Editor(doc)
    editors.push(editor)

    const entries = commandSearchEntries(editor, {
      profile: 'figma-like',
      platform: 'mac',
      desktop: true,
      uiMode: 'figma',
    }, 'zh-CN')
    const minimap = entries.find(e => e.action.kind === 'command' && e.action.command === 'toggle-overview')
    expect(minimap).toBeDefined()
    expect(minimap?.label).toContain('迷你地图')
    expect(minimap?.disabled).toBeFalsy()
  })
})
