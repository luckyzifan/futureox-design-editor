// @vitest-environment jsdom
// #6753: Sketch context menu completeness, Hotspot / Symbol Instance / instance
// child / Slice mutation guards, lock/ancestor-lock & busy gating, Data submenu
// truthfulness, checked state indicators, and English ancestor-unlock wording.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { canvasContextItems } from './canvas-menu-model'
import { createMain, insertInstance } from './components'
import { imageAiReason } from './design-ai/image-ai-actions'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint } from './model'
import { operationStatusText } from './operation-status-messages'
import { detachSketchData, populateSketchData, refreshSketchData } from './sketch-data'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { documentThumbnailId } from './sketch-thumbnail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const sketchContext = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

async function renderMenu(
  editor: Editor,
  options: { origin?: 'canvas' | 'empty-canvas' | 'layers'; worldPoint?: { x: number; y: number }; onEditText?: (id: string) => void } = {},
) {
  await act(async () => {
    root!.render(
      <CanvasContextMenu
        editor={editor}
        x={40}
        y={40}
        worldPoint={options.worldPoint ?? { x: 0, y: 0 }}
        origin={options.origin ?? (editor.state.selection.length ? 'canvas' : 'empty-canvas')}
        onClose={() => {}}
        onEditText={options.onEditText}
      />,
    )
  })
  return document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
}

async function openSubmenu(menu: HTMLElement, group: string) {
  const trigger = menu.querySelector<HTMLButtonElement>(`[data-menu-group="${group}"]`)
  expect(trigger, `missing submenu trigger ${group}`).not.toBeNull()
  await act(async () => { trigger!.click() })
  return document.querySelector<HTMLElement>('.canvas-context-submenu')!
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
})

test('6753 defect 1: all 5 formerly dropped commands and 100% of built Sketch context items are rendered and reachable', async () => {
  const doc = blank('Menu completeness')
  const frame = node('frame', 20, 20, 240, 160)
  frame.name = 'Artboard'
  const child = node('rectangle', 20, 20, 80, 60)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = track(new Editor(doc))
  editor.select([frame.id])

  const built = canvasContextItems(editor, sketchContext, 'sketch', 'canvas')
  for (const required of [
    'sketch-copy-layer-id',
    'sketch-container-section',
    'select-all-force',
    'select-all-top-level',
    'select-inverse',
  ] as const) {
    expect(built.some(item => item.command === required), `built missing ${required}`).toBe(true)
  }

  const menu = await renderMenu(editor)
  const copySub = await openSubmenu(menu, 'copy')
  expect(copySub.querySelector('[data-menu-command="sketch-copy-layer-id"]')).not.toBeNull()
  const groupSub = await openSubmenu(menu, 'group')
  expect(groupSub.querySelector('[data-menu-command="sketch-container-section"]')).not.toBeNull()
  const layersSub = await openSubmenu(menu, 'layers')
  for (const cmd of ['select-all-force', 'select-all-top-level', 'select-inverse']) {
    expect(layersSub.querySelector(`[data-menu-command="${cmd}"]`), cmd).not.toBeNull()
  }

  // Collect every command reachable in root + all rendered submenus.
  const reachable = new Set<string>()
  for (const el of menu.querySelectorAll<HTMLElement>('[data-menu-command]')) {
    if (el.dataset.menuCommand) reachable.add(el.dataset.menuCommand)
  }
  const branchGroups = [...menu.querySelectorAll<HTMLButtonElement>('[data-menu-group]')]
    .map(button => button.dataset.menuGroup!)
    .filter(group => !['pages', 'plugins', 'data'].includes(group))
  for (const group of branchGroups) {
    const sub = await openSubmenu(menu, group)
    for (const el of sub.querySelectorAll<HTMLElement>('[data-menu-command]')) {
      if (el.dataset.menuCommand) reachable.add(el.dataset.menuCommand)
    }
  }
  if (menu.querySelector('[data-page-picker]')) reachable.add('move-to-page')

  const dropped = built.map(item => item.command).filter(cmd => !reachable.has(cmd))
  expect(dropped).toEqual([])
})

test('6753 defect 2a: Hotspot layers (frame and rectangle) block destructive ungroup/flatten/component/layout/mask/thumbnail/start actions', async () => {
  const doc = blank('Hotspot guards')
  const frameHotspot = node('frame', 20, 20, 120, 80)
  frameHotspot.name = 'Imported Hotspot'
  setSketchNodeBinding(doc, frameHotspot, 'sketchSourceHotspot', 'true')
  const rectHotspot = node('rectangle', 200, 20, 120, 80)
  doc.nodes = { [frameHotspot.id]: frameHotspot, [rectHotspot.id]: rectHotspot }
  authorSketchHotspot(doc, rectHotspot)
  doc.pages[0].children = [frameHotspot.id, rectHotspot.id]
  const editor = track(new Editor(doc))

  for (const hotspotId of [frameHotspot.id, rectHotspot.id]) {
    editor.select([hotspotId])
    const items = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
    for (const cmd of [
      'ungroup', 'flatten', 'flatten-to-bitmap', 'create-component', 'auto-layout',
      'mask-selection', 'ignore-underlying-mask', 'sketch-container-section',
      'rotate-copies', 'edit-selection', 'outline-stroke',
    ] as const) {
      const item = items.get(cmd)
      if (item) expect(item.disabled, `${hotspotId}:${cmd}`).toBe(true)
    }
    expect(items.has('sketch-set-thumbnail')).toBe(false)
    expect(items.has('set-prototype-start')).toBe(false)
    expect(items.has('convert-vector')).toBe(false)
    expect(items.has('set-tool-cut')).toBe(false)

    // Direct dispatch must NEVER delete or corrupt the hotspot.
    for (const cmd of [
      'ungroup', 'flatten', 'create-component', 'auto-layout', 'mask-selection',
      'ignore-underlying-mask', 'convert-vector', 'set-prototype-start',
      'sketch-set-thumbnail', 'set-tool-cut', 'edit-selection',
    ] as const) {
      await dispatchEditorCommand(editor, cmd)
    }
    const after = editor.state.doc.nodes[hotspotId]
    expect(after, `hotspot ${hotspotId} must survive`).toBeTruthy()
    expect(isSketchHotspot(editor.state.doc, after)).toBe(true)
    expect(after.mask).toBe(false)
    expect(after.maskChain).toBeUndefined()
    expect(after.layout).toBeUndefined()
    expect(after.component).toBeUndefined()
    expect(documentThumbnailId(editor.state.doc)).toBeUndefined()
    expect(editor.state.doc.prototype?.startNode).not.toBe(hotspotId)
    expect(editor.state.tool).toBe('select')
  }
})

test('6753 defect 2b & 2c: Symbol Instance blocks Start/Stack/SelectChildren/unresized OriginalSize and instance child blocks 12+ actions with English errors', async () => {
  const doc = blank('Symbol & child guards')
  const shape = node('rectangle', 0, 0, 80, 40)
  shape.name = 'Body'
  const label = node('text', 8, 8, 64, 24)
  label.text = 'Go'
  doc.nodes = { [shape.id]: shape, [label.id]: label }
  doc.pages[0].children = [shape.id, label.id]
  const masterId = createMain(doc, [shape.id, label.id], doc.pages[0].id)
  const instId = insertInstance(doc, masterId, doc.pages[0].id, { x: 200, y: 40 })
  const editor = track(new Editor(doc))

  // Symbol instance root checks
  editor.select([instId])
  const instItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  expect(instItems.has('set-prototype-start')).toBe(false)
  expect(instItems.get('auto-layout')?.disabled).toBe(true)
  expect(instItems.get('select-children')?.disabled).toBe(true)
  expect(instItems.has('resize-to-original-size')).toBe(false)

  await dispatchEditorCommand(editor, 'auto-layout')
  await dispatchEditorCommand(editor, 'set-prototype-start')
  expect(editor.authoredDocument.nodes[instId].layout).toBeUndefined()
  expect(editor.authoredDocument.nodes[instId].instance?.overrides?.$root?.layout).toBeUndefined()
  expect(editor.authoredDocument.prototype?.startNode).toBeUndefined()

  // Resizing an instance SHOULD expose resize-to-original-size.
  editor.update([instId], target => { target.width = 160 }, 'Resize instance')
  const resizedItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  expect(resizedItems.get('resize-to-original-size')?.disabled).toBe(false)

  // Materialized instance child checks (in English locale to catch Chinese error leaks).
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const childId = editor.state.doc.nodes[instId].children.find(id => editor.state.doc.nodes[id]?.kind === 'rectangle')!
  expect(editor.state.doc.nodes[childId].instanceOrigin).toBeTruthy()
  editor.select([childId])
  const childItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  for (const cmd of [
    'cut', 'delete', 'duplicate', 'duplicate-behind', 'duplicate-without-interactions',
    'bring-forward', 'send-backward', 'sketch-move-up', 'sketch-move-to-top',
    'flatten', 'convert-vector', 'auto-layout', 'create-component', 'mask-selection',
    'flip-horizontal', 'rotate-90-left', 'set-tool-scale', 'fit-pixel-bounds',
    'round-to-pixel', 'align-left', 'edit-selection',
  ] as const) {
    const item = childItems.get(cmd)
    if (item) expect(item.disabled, `instance child ${cmd}`).toBe(true)
  }
  expect(childItems.has('set-tool-cut')).toBe(false)

  await dispatchEditorCommand(editor, 'set-tool-cut')
  expect(editor.state.tool).toBe('select')

  await dispatchEditorCommand(editor, 'flatten')
  const presentedFlattenMessage = operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')
  expect(presentedFlattenMessage).toBe('Slices and components cannot be flattened.')
  expect(presentedFlattenMessage).not.toMatch(/[\u4e00-\u9fff]/)
})

test('6753 defect 2d: Slice blocks ignore-underlying-mask, rotate-copies, make-grid, auto-layout, and create-component', async () => {
  const doc = blank('Slice guards')
  const slice = node('slice', 10, 10, 100, 100)
  doc.nodes = { [slice.id]: slice }
  doc.pages[0].children = [slice.id]
  const editor = track(new Editor(doc))
  editor.select([slice.id])

  const items = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  for (const cmd of ['ignore-underlying-mask', 'rotate-copies', 'make-grid', 'auto-layout', 'create-component', 'mask-selection'] as const) {
    expect(items.get(cmd)?.disabled, `slice ${cmd}`).toBe(true)
  }

  await dispatchEditorCommand(editor, 'ignore-underlying-mask')
  await dispatchEditorCommand(editor, 'auto-layout')
  await dispatchEditorCommand(editor, 'create-component')
  expect(editor.state.doc.nodes[slice.id].maskChain).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([slice.id])
})

test('6753 defect 3: lock/ancestor-lock, busy gating, Data submenu truthfulness, checked states, and English ancestor unlock wording', async () => {
  const doc = blank('Lock busy data')
  doc.schemaVersion = 4
  const stack = node('frame', 20, 20, 300, 200)
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const lockedChild = node('rectangle', 0, 0, 60, 40)
  lockedChild.locked = true
  const unlockedChild = node('rectangle', 80, 0, 60, 40)
  unlockedChild.sizing = { ...defaultSizing(), absolute: true }
  unlockedChild.maskChain = 'break'
  const text = node('text', 20, 240, 140, 30)
  text.text = 'Hello world'
  const img = node('rectangle', 200, 240, 80, 80)
  img.fills = [{ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==' }]
  img.locked = true
  stack.children = [lockedChild.id, unlockedChild.id]
  doc.nodes = { [stack.id]: stack, [lockedChild.id]: lockedChild, [unlockedChild.id]: unlockedChild, [text.id]: text, [img.id]: img }
  doc.pages[0].children = [stack.id, text.id, img.id]
  const editor = track(new Editor(doc))

  // 1. Checked states on unlocked stack child (absolute + ignore-underlying-mask).
  editor.select([unlockedChild.id])
  const stackChildMenu = await renderMenu(editor)
  const ignoreStackBtn = stackChildMenu.querySelector<HTMLButtonElement>('[data-menu-command="sketch-ignore-stack"]')!
  expect(ignoreStackBtn.getAttribute('role')).toBe('menuitemcheckbox')
  expect(ignoreStackBtn.getAttribute('aria-checked')).toBe('true')
  const moreSub = await openSubmenu(stackChildMenu, 'more')
  const ignoreMaskBtn = moreSub.querySelector<HTMLButtonElement>('[data-menu-command="ignore-underlying-mask"]')!
  expect(ignoreMaskBtn.getAttribute('role')).toBe('menuitemcheckbox')
  expect(ignoreMaskBtn.getAttribute('aria-checked')).toBe('true')

  // 2. Locked stack child blocks all 6 align commands, scissors, edit-selection, and Data submenu.
  await act(async () => { editor.select([lockedChild.id]) })
  const lockedItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  for (const alignCmd of ['align-left', 'align-horizontal-center', 'align-right', 'align-top', 'align-vertical-center', 'align-bottom'] as const) {
    expect(lockedItems.get(alignCmd)?.disabled, `locked ${alignCmd}`).toBe(true)
  }
  expect(lockedItems.has('set-tool-cut')).toBe(false)
  expect(lockedItems.get('edit-selection')?.disabled).toBe(true)
  await dispatchEditorCommand(editor, 'set-tool-cut')
  await dispatchEditorCommand(editor, 'edit-selection')
  expect(editor.state.tool).toBe('select')

  const lockedMenu = await renderMenu(editor)
  const lockedData = await openSubmenu(lockedMenu, 'data')
  const dataButtons = [...lockedData.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')]
  expect(dataButtons.length).toBeGreaterThanOrEqual(8)
  for (const button of dataButtons) {
    expect(button.disabled, button.dataset.menuCommand).toBe(true)
  }

  // 3. Locked stack ancestor blocks alignment, disables scissors & edit-selection, AND preserves English "Unlock layers and ancestors".
  await act(async () => {
    editor.update([stack.id], target => { target.locked = true }, 'Lock stack')
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    editor.select([unlockedChild.id])
  })
  const ancestorLockedItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  for (const alignCmd of ['align-left', 'align-horizontal-center', 'align-right', 'align-top', 'align-vertical-center', 'align-bottom'] as const) {
    expect(ancestorLockedItems.get(alignCmd)?.disabled, `ancestor-locked ${alignCmd}`).toBe(true)
  }
  expect(ancestorLockedItems.has('set-tool-cut')).toBe(false)
  expect(ancestorLockedItems.get('edit-selection')?.disabled).toBe(true)
  await dispatchEditorCommand(editor, 'set-tool-cut')
  expect(editor.state.tool).toBe('select')
  expect(ancestorLockedItems.get('unlock-selection')?.label).toBe('Unlock layers and ancestors')

  // English Sketch Data errors never leak Chinese.
  const locked = 'Selection contains a locked layer and cannot be updated with data'
  expect(() => populateSketchData(editor, { datasetId: 'builtin-names', locale: 'en' })).toThrow(locked)
  expect(() => detachSketchData(editor, 'en')).toThrow(locked)
  expect(() => refreshSketchData(editor, [unlockedChild.id], 1, 'en')).toThrow(locked)

  // 4. imageAiReason rejects locked image layers.
  await act(async () => { editor.select([img.id]) })
  expect(imageAiReason(editor, 'en')).toMatch(/locked/i)

  // 5. Sketch empty-canvas menu omits Data > (#8153), while Data submenu on an unbound canvas selection
  // disables Refresh/Disconnect and populates the selected text layer truthfully.
  await act(async () => { editor.clearSelection() })
  const emptyMenu = await renderMenu(editor, { origin: 'empty-canvas', worldPoint: { x: 420, y: 310 } })
  expect(emptyMenu.querySelector('[data-menu-group="data"]')).toBeNull()

  await act(async () => { editor.select([text.id]) })
  const textMenu = await renderMenu(editor, { origin: 'canvas' })
  const textData = await openSubmenu(textMenu, 'data')
  expect(textData.querySelector<HTMLButtonElement>('[data-menu-command="sketch-refresh-data"]')?.disabled).toBe(true)
  expect(textData.querySelector<HTMLButtonElement>('[data-menu-command="sketch-detach-data"]')?.disabled).toBe(true)
  const namesBtn = textData.querySelector<HTMLButtonElement>('[data-menu-command="sketch-data:builtin-names"]')!
  expect(namesBtn.disabled).toBe(false)
  await act(async () => { namesBtn.click() })
  expect(editor.state.doc.nodes[text.id].text).not.toBe('Hello world')

  // 6. editor.state.busy === true disables Edit text, all AI items, and all Sketch submenu triggers.
  await act(async () => {
    editor.select([text.id])
    editor.set({ busy: true })
  })
  const busyMenu = await renderMenu(editor, { onEditText: () => {} })
  const enabledDuringBusy = [...busyMenu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]')].filter(btn => !btn.disabled)
  expect(enabledDuringBusy.map(btn => btn.dataset.menuCommand ?? btn.dataset.menuGroup ?? btn.textContent)).toEqual([])
})
