// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { Inspector } from './Inspector'
import { VectorEditBar } from './VectorEditOverlay'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { editablePointNetwork } from './editable-network'
import { PageList } from './PageList'
import { SketchSmartLayoutEditor, applySketchSmartLayoutDirection, readSketchSmartLayoutLimits } from './SketchSmartLayoutEditor'
import { SketchSmartLayoutDialog } from './SketchSmartLayoutDialog'
import { chooseSmartLayout } from './sketch-smart-layout-menu'
import { Canvas } from './Canvas'
import { boardObjects, boardToolLabel } from './board-tools'
import { BoardPanel } from './BoardPanel'
import { SettingsDialog } from './SettingsDialog'
import { NudgeSettings } from './NudgeSettings'
import { nudgePreference } from './nudge-preference'
import { modalTabStops } from './modal-keyboard'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { VariablesWorkspace } from './VariablesWorkspace'
import { VariablesPanel } from './VariablesPanel'
import { createVariable, createVariableCollection } from './variable-editing'
import { AllAssetsExport } from './AllAssetsExport'
import { ExportRegionPicker } from './ExportRegionPicker'
import { FontFaceOptions } from './FontFaceOptions'
import { FontManagementPanel } from './FontManagementPanel'
import { documentFontChoices } from './font-management'
import { ExportLivePreview } from './ExportLivePreview'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import * as exportModule from './export'

const here = dirname(fileURLToPath(import.meta.url))
const css = (name: string) => readFileSync(join(here, name), 'utf8')

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

let mount: HTMLElement
let root: Root
let editor: Editor

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
  }
  Element.prototype.scrollIntoView = vi.fn()
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    })
  }
  interfacePreference.reset()
  nudgePreference.reset()
  closeLayerFind()
  vi.stubGlobal('Worker', class {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    terminate() {}
  })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  editor = new Editor(blank('Test Doc'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  mount.remove()
  document.body.innerHTML = ''
  closeLayerFind()
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    })
  }
  interfacePreference.reset()
  nudgePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ── #2811: Layer tree / Pages / Find & Replace & Vector edit interactions ──

test('#2811.1 Layers virtual scroll commits rename draft & clears renamingLayer without paralyzing drag-and-drop; unchanged Enter restores focus; Sketch type-filter ArrowRight is a no-op', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const d = blank('Virtual Layers')
  const ids: string[] = []
  for (let i = 0; i < 200; i++) {
    const f = node('frame', i * 10, 0, 100, 100)
    f.name = `Grid Frame ${i}`
    d.nodes[f.id] = f
    ids.push(f.id)
  }
  // Add a child to row 0 so Sketch type filter test has a parent with children.
  const child = node('rectangle', 5, 5, 20, 20)
  child.name = 'Inner Rect'
  d.nodes[child.id] = child
  d.nodes[ids[0]].children = [child.id]
  d.pages[0].children = ids
  editor.load(d)

  await act(async () => root.render(<Layers editor={editor} />))
  // Start renaming row 0 (top rendered row is ids[ids.length - 1] in reverse display order).
  const firstRow = mount.querySelector<HTMLElement>('[role="treeitem"]')!
  const firstId = firstRow.dataset.layerId!
  await act(async () => { editor.set({ renamingLayer: firstId }) })
  const renameInput = mount.querySelector<HTMLInputElement>('.layer-rename input')!
  expect(renameInput).toBeTruthy()

  // Type dirty draft and scroll virtual list to scrollTop = 4000 so firstId unmounts.
  await act(async () => { setInputValue(renameInput, 'Unsaved Dirty Draft') })
  const listEl = mount.querySelector<HTMLElement>('.layer-list')!
  await act(async () => {
    listEl.scrollTop = 4000
    listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  // Draft must be saved, renamingLayer cleared (not blocking drag-and-drop), and scrolling back must not resurrect input.
  expect(editor.state.doc.nodes[firstId].name).toBe('Unsaved Dirty Draft')
  expect(editor.state.renamingLayer).toBeNull()
  await act(async () => {
    listEl.scrollTop = 0
    listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  expect(mount.querySelector('.layer-rename input')).toBeNull()
  expect(mount.querySelector(`[data-testid="layer-${firstId}"]`)?.textContent).toContain('Unsaved Dirty Draft')

  // Unchanged Enter must restore focus rather than leaving BODY focused.
  await act(async () => { editor.set({ renamingLayer: firstId }) })
  const input2 = mount.querySelector<HTMLInputElement>('.layer-rename input')!
  input2.focus()
  await act(async () => {
    input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  expect(editor.state.renamingLayer).toBeNull()
  expect(document.activeElement).not.toBe(document.body)

  // Sketch type filter active: ArrowRight on flat row does not flip aria-expanded.
  const filterBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Filter layers"]')
  if (filterBtn) {
    await act(async () => { filterBtn.click() })
    const shapeFilter = [...mount.querySelectorAll('label')].find(l => l.textContent?.includes('Shape'))?.querySelector('input')
    if (shapeFilter) {
      await act(async () => { shapeFilter.click() })
      const row = mount.querySelector<HTMLElement>('[role="treeitem"]')
      if (row) {
        expect(row.getAttribute('aria-expanded')).toBeNull()
        await act(async () => {
          row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
        })
        expect(row.getAttribute('aria-expanded')).toBeNull()
      }
    }
  }
})

test('#2811.2 LayerFindPanel replace mode keeps type filters accessible, auto-selects first match, flags locked layers, and closes across layout switches', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const d = blank('Find Replace')
  const lockedFrame = node('frame', 0, 0, 200, 100); lockedFrame.locked = true
  const lockedText = node('text', 10, 10, 100, 20); lockedText.text = 'Hello Locked'; lockedText.name = 'Hello Locked'
  lockedFrame.children = [lockedText.id]
  const freeText = node('text', 10, 140, 100, 20); freeText.text = 'Hello Free'; freeText.name = 'Hello Free'
  d.nodes[lockedFrame.id] = lockedFrame
  d.nodes[lockedText.id] = lockedText
  d.nodes[freeText.id] = freeText
  d.pages[0].children = [freeText.id, lockedFrame.id]
  editor.load(d)
  editor.clearSelection()

  await act(async () => root.render(<LayerFindPanel editor={editor} generation={1} refocus={0} />))
  await act(async () => { mount.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click() })
  const replaceModeBtn = mount.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!
  await act(async () => { replaceModeBtn.click() })

  // The find/replace type filter stays available in replace mode (#6090).
  const filterTypesBtn = [...mount.querySelectorAll<HTMLButtonElement>('.layer-find-toolbar button')].find(b => b.getAttribute('aria-controls') === 'layer-find-types')!
  expect(filterTypesBtn.disabled).toBe(false)

  // Typing query with empty selection auto-selects first match in replace mode.
  const searchInput = mount.querySelector<HTMLInputElement>('.layer-search input')!
  await act(async () => { setInputValue(searchInput, 'Hello') })
  expect(editor.state.selection).toHaveLength(1)

  // Selecting the inherited-locked text disables Replace button and shows locked notice.
  await act(async () => { editor.select([lockedText.id]) })
  const replaceOneBtn = mount.querySelector<HTMLButtonElement>('[data-find-action="replace"]')!
  expect(replaceOneBtn.disabled).toBe(true)
  expect(mount.querySelector('.layer-find-locked-notice')?.textContent).toContain('locked')

  // Selecting free text enables Replace button.
  await act(async () => { editor.select([freeText.id]) })
  expect(replaceOneBtn.disabled).toBe(false)

  // Cross-mode resurrection check: open find in Figma -> switch to Sketch -> switch back to Figma => stays closed.
  await act(async () => root.render(<Layers editor={editor} />))
  await act(async () => { requestLayerFind() })
  expect(mount.querySelector('[data-layer-find="open"]')).toBeTruthy()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(mount.querySelector('[data-layer-find="open"]')).toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(mount.querySelector('[data-layer-find="open"]')).toBeNull()
})

test('#2811.3 Vector bend/bucket/cut undo stays in vector edit; Sketch keeps SketchPointControls mounted with active indicator; FigmaVectorPointControls tooltips & multi-anchor copy', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const d = blank('Vector Edit')
  const rect = node('rectangle', 20, 20, 100, 100)
  d.nodes[rect.id] = rect
  d.pages[0].children = [rect.id]
  editor.load(d)
  editor.select([rect.id])
  editor.update([rect.id], { width: 120 }, 'Resize')
  editor.set({ tool: 'bend' })

  // Undo in Bend mode must keep user in Bend mode (not kick out to 'select').
  editor.undo()
  expect(editor.state.tool).toBe('bend')

  // FigmaVectorPointControls: English titles and multi-anchor selection copy.
  const rectNet = editablePointNetwork(editor.state.doc.nodes[rect.id], false)!
  const [firstVert, secondVert] = rectNet.vertices
  editor.set({ tool: 'vector', editingVertex: firstVert.id, editingVertices: [firstVert.id, secondVert.id] })
  await act(async () => root.render(<FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[rect.id]} styleScale={1} />))
  const modeButtons = [...mount.querySelectorAll<HTMLButtonElement>('[data-testid^="vector-point-mode-"]')]
  expect(modeButtons.map(b => b.title)).toEqual(['Corner', 'No mirroring', 'Mirror angle', 'Mirror angle and length'])
  expect(mount.querySelector('.vector-point-empty')?.textContent).toBe('2 anchors selected')

  // Sketch mode: switching to paint-bucket / cut keeps SketchPointControls mounted AND marks active tool pressed.
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  editor.set({ tool: 'vector' })
  await act(async () => root.render(
    <>
      <Inspector editor={editor} />
      <VectorEditBar mode="sketch" editor={editor} node={editor.state.doc.nodes[rect.id]} tool={editor.state.tool} locale="en" />
    </>,
  ))
  const paintBtn = mount.querySelector<HTMLButtonElement>('[data-testid="vector-tool-paint"]')!
  await act(async () => { paintBtn.click() })
  expect(editor.state.tool).toBe('paint-bucket')
  await act(async () => root.render(
    <>
      <Inspector editor={editor} />
      <VectorEditBar mode="sketch" editor={editor} node={editor.state.doc.nodes[rect.id]} tool={editor.state.tool} locale="en" />
    </>,
  ))
  expect(mount.querySelector('[data-testid="sketch-point-controls"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="vector-tool-paint"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(mount.querySelector('[data-testid="vector-edit-paint-bucket"]')?.getAttribute('aria-pressed')).toBe('true')
})

test('#2811.4 PageList default Sketch height, Figma search minimum height, and delete-page focus restoration', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  editor.addPage()
  editor.addPage()
  await act(async () => root.render(<PageList editor={editor} onRename={() => {}} />))
  const sketchBody = mount.querySelector<HTMLElement>('.page-list-body')!
  expect(parseInt(sketchBody.style.height, 10)).toBeGreaterThanOrEqual(100)

  // Figma: pressing Home to shrink to minimum then opening search raises effective height so list isn't crushed.
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  await act(async () => root.render(<PageList key="figma-pages" editor={editor} onRename={() => {}} defaultExpanded />))
  const divider = mount.querySelector<HTMLElement>('.page-list-divider')!
  await act(async () => { divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })) })
  const searchBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Search pages"]')!
  await act(async () => { searchBtn.click() })
  expect(parseInt(mount.querySelector<HTMLElement>('.page-list-body')!.style.height, 10)).toBeGreaterThanOrEqual(108)

  // Delete page via context menu restores focus to a surviving page button rather than BODY.
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const row = mount.querySelector<HTMLElement>('.page-row')!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
  const deleteItem = document.body.querySelector<HTMLButtonElement>('[data-page-menu-action="delete"]')!
  await act(async () => {
    deleteItem.click()
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  expect(document.activeElement).not.toBe(document.body)
  expect(document.activeElement?.tagName).toBe('BUTTON')
})

// ── #2812: #2794 newly-merged UI regressions ──

test('#2812.1 SketchSmartLayoutEditor & Dialog: compact grid CSS, atomic undo, "0" preserved while typing, and minSize <= maxSize validation', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const stylesCss = css('styles.css')
  expect(stylesCss).toMatch(/\.sketch-smart-layout-limits\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)

  const d = blank('Smart Layout')
  const card = node('frame', 0, 0, 200, 120)
  d.nodes[card.id] = card
  d.pages[0].children = [card.id]
  applySketchSmartLayoutDirection(d, card, 'ltr')
  editor.load(d)
  editor.select([card.id])

  const renderEditor = () => act(async () => root.render(
    <SketchSmartLayoutEditor editor={editor} doc={editor.state.doc} node={editor.state.doc.nodes[card.id]} ids={[card.id]} />,
  ))
  await renderEditor()

  const minInput = mount.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')!
  const maxInput = mount.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-max-size"]')!

  // Typing "0" stays "0" while focused instead of clearing immediately.
  await act(async () => { minInput.focus(); setInputValue(minInput, '0') })
  expect(minInput.value).toBe('0')

  // Typing "1", "12", "123" must NOT create 3 undo entries; Enter commits 1 single undo entry.
  const versionBefore = editor.state.version
  await act(async () => { setInputValue(minInput, '1') })
  await act(async () => { setInputValue(minInput, '12') })
  await act(async () => { setInputValue(minInput, '123') })
  expect(editor.state.version).toBe(versionBefore)
  await act(async () => {
    minInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(editor.state.version).toBe(versionBefore + 1)
  expect(readSketchSmartLayoutLimits(editor.state.doc, editor.state.doc.nodes[card.id]).minSize).toBe(123)

  // Setting Min = 500, Max = 100 marks both aria-invalid and refuses commit.
  await renderEditor()
  await act(async () => { minInput.focus(); setInputValue(minInput, '500') })
  await act(async () => { maxInput.focus() })
  const vBeforeInvalid = editor.state.version
  await act(async () => { setInputValue(maxInput, '100') })
  expect(minInput.getAttribute('aria-invalid')).toBe('true')
  expect(maxInput.getAttribute('aria-invalid')).toBe('true')
  expect(mount.querySelector('[role="alert"]')?.textContent).toContain('Min Size')
  await act(async () => {
    maxInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(editor.state.version).toBe(vBeforeInvalid)

  // SketchSmartLayoutDialog also blocks min > max submission.
  const versionBeforeDialog = editor.state.version
  await act(async () => root.render(<SketchSmartLayoutDialog editor={editor} />))
  await act(async () => { chooseSmartLayout(editor) })
  const dMin = document.body.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-dialog-min-size"]')!
  const dMax = document.body.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-dialog-max-size"]')!
  await act(async () => { setInputValue(dMin, '500'); setInputValue(dMax, '100') })
  expect(dMin.getAttribute('aria-invalid')).toBe('true')
  expect(dMax.getAttribute('aria-invalid')).toBe('true')
  const submitBtn = document.body.querySelector<HTMLButtonElement>('.sketch-dialog-actions button[type="submit"]')!
  expect(submitBtn.disabled).toBe(true)
  expect(editor.state.version).toBe(versionBeforeDialog)
})

test('#2812.2 Inherited locked text-on-path layer does not render interactive TextPathHandlesSvg handles', async () => {
  const d = blank('Locked Text Path')
  d.schemaVersion = 40
  const parentFrame = node('frame', 0, 0, 300, 200)
  parentFrame.locked = true
  const textNode = node('text', 20, 20, 160, 40)
  textNode.locked = false
  textNode.text = 'Curved'
  textNode.textPath = {
    network: {
      vertices: [{ id: 'v0', x: 0, y: 20 }, { id: 'v1', x: 160, y: 20 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    },
    offset: 0,
    normal: 0,
    reverse: false,
  }
  parentFrame.children = [textNode.id]
  d.nodes[parentFrame.id] = parentFrame
  d.nodes[textNode.id] = textNode
  d.pages[0].children = [parentFrame.id]
  editor.load(d)
  editor.select([textNode.id])

  await act(async () => root.render(<Canvas editor={editor} />))
  expect(mount.querySelector('[data-testid="text-path-handles"]')).toBeNull()
})

test('#2812.3 Connector inspector UI, connector layer icon, and English default names for board objects & group', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })

  // English default names for connector/table/board objects & group.
  expect(boardToolLabel('connector-straight', 'en')).toBe('Straight connector')
  expect(boardToolLabel('connector-elbowed', 'en')).toBe('Elbow connector')
  const tbl = boardObjects('table', { x: 0, y: 0, width: 300, height: 180 }, 'en')
  expect(tbl.nodes.find(n => n.id === tbl.root)!.name).toBe('Table')
  expect(tbl.nodes.some(n => n.name === 'Cell 1,1')).toBe(true)

  const d = blank('Connector Doc')
  d.schemaVersion = 40
  const boxA = node('rectangle', 0, 0, 80, 60); boxA.name = 'Box A'
  const boxB = node('rectangle', 200, 0, 80, 60); boxB.name = 'Box B'
  const conn = node('vector', 80, 30, 120, 1)
  conn.name = 'Sample Connector'
  conn.connector = {
    from: { point: { x: 80, y: 30 }, nodeId: boxA.id, anchor: { x: 1, y: 0.5 } },
    to: { point: { x: 200, y: 30 }, nodeId: boxB.id, anchor: { x: 0, y: 0.5 } },
    style: 'straight',
  }
  d.nodes[boxA.id] = boxA
  d.nodes[boxB.id] = boxB
  d.nodes[conn.id] = conn
  d.pages[0].children = [boxA.id, boxB.id, conn.id]
  editor.load(d)

  // Group in English mode creates "Group" (not the zh-CN group label).
  editor.select([boxA.id, boxB.id])
  editor.group()
  const createdGroup = editor.state.doc.nodes[editor.state.selection[0]]
  expect(createdGroup.name).toBe('Group')
  editor.undo()

  // Connector displays Connector kind, connector layer icon, straight<->elbow switch, detach endpoint, and label edit.
  editor.select([conn.id])
  await act(async () => root.render(<><Layers editor={editor} /><Inspector editor={editor} /></>))
  expect(mount.querySelector('.inspector h2')?.textContent).toBe('Connector')
  expect(mount.querySelector(`[data-testid="layer-${conn.id}"] [data-layer-icon-kind="connector"]`)).toBeTruthy()
  expect(mount.querySelector('[data-testid="connector-inspector"]')).toBeTruthy()

  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="connector-style-elbow"]')!.click() })
  expect(editor.state.doc.nodes[conn.id].connector?.style).toBe('elbow')

  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="connector-detach-from"]')!.click() })
  expect(editor.state.doc.nodes[conn.id].connector?.from.nodeId).toBeUndefined()

  // BoardPanel in English shows "Table", "Rows", "Columns" even for a default Chinese-named table.
  const zhTable = boardObjects('table', { x: 0, y: 0, width: 300, height: 180 }, 'zh-CN')
  const td = blank('Table Doc')
  td.schemaVersion = 40
  for (const n of zhTable.nodes) td.nodes[n.id] = n
  td.pages[0].children = [zhTable.root]
  editor.load(td)
  await act(async () => root.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[zhTable.root]} />))
  expect(mount.querySelector('h3')?.textContent).toBe('Table')
  expect(mount.textContent).toContain('Rows')
  expect(mount.textContent).toContain('Columns')
})

// ── #2813: Settings / History / VariablesWorkspace interactions ──

test('#2813.1 SettingsDialog includes <summary> in Tab trap, NudgeSettings marks invalid fields individually and blocks Done on invalid draft', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const onClose = vi.fn()
  await act(async () => root.render(<SettingsDialog editor={editor} onClose={onClose} />))

  // Switch to Canvas tab -> verify <summary> is in modalTabStops and checkboxes/footer follow it.
  const canvasTab = [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === 'Canvas aids')!
  await act(async () => { canvasTab.click() })
  const dialog = document.body.querySelector<HTMLElement>('.settings-dialog')!
  const stops = modalTabStops(dialog)
  const summaryIndex = stops.findIndex(el => el.tagName === 'SUMMARY')
  expect(summaryIndex).toBeGreaterThan(-1)
  expect(stops.slice(summaryIndex + 1).some(el => el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox')).toBe(true)
  expect(stops.at(-1)?.textContent).toBe('Done')

  // Switch back to Input tab -> small = 0 (big = 10 valid) marks ONLY small invalid; Done is blocked on -99.
  const inputTab = [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === 'Input')!
  await act(async () => { inputTab.click() })
  const [smallInput, bigInput] = [...dialog.querySelectorAll<HTMLInputElement>('.nudge-settings input')]
  await act(async () => { smallInput.focus(); setInputValue(smallInput, '0'); smallInput.blur() })
  expect(smallInput.getAttribute('aria-invalid')).toBe('true')
  expect(bigInput.getAttribute('aria-invalid')).toBe('false')

  await act(async () => { smallInput.focus(); setInputValue(smallInput, '-99') })
  const doneBtn = [...dialog.querySelectorAll<HTMLButtonElement>('.settings-footer button')].find(b => b.textContent === 'Done')!
  await act(async () => { doneBtn.click() })
  expect(onClose).not.toHaveBeenCalled()
  expect(dialog.querySelector('.nudge-settings [role="alert"]')).toBeTruthy()

  // Standalone NudgeSettings per-field check.
  await act(async () => root.render(<NudgeSettings />))
  const [sIn, bIn] = [...mount.querySelectorAll<HTMLInputElement>('input')]
  await act(async () => { sIn.focus(); setInputValue(sIn, '0'); sIn.blur() })
  expect(sIn.getAttribute('aria-invalid')).toBe('true')
  expect(bIn.getAttribute('aria-invalid')).toBe('false')
})

test('#2813.2 DocumentHistoryDialog restore alertdialog captures focus, Escape & × respect dismiss, preview backdrop closes, and English diff omits full-width colon', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc1 = blank('Card Doc')
  const card1 = node('frame', 0, 0, 100, 100); card1.name = 'Primary Card v10'
  doc1.nodes[card1.id] = card1; doc1.pages[0].children = [card1.id]
  const doc2 = structuredClone(doc1)
  doc2.nodes[card1.id].name = 'Primary Card'

  const historyApi = await import('./document-history')
  vi.spyOn(historyApi, 'createDocumentHistory').mockReturnValue({
    route: 'browser',
    list: async () => ({
      entries: [
        { revision: 2, createdAt: 2000, summary: 'Save 2' },
        { revision: 1, createdAt: 1000, summary: 'Save 1' },
      ],
      hasMore: false,
    }),
    load: async (_id: string, rev: number) => ({ document: rev === 2 ? doc2 : doc1, revision: rev }),
    restore: async () => ({ document: doc1, revision: 3, adopted: true }),
  } as never)

  const onClose = vi.fn()
  await act(async () => root.render(
    <DocumentHistoryDialog
      documentId="doc-1"
      documentName="Card Doc"
      unsaved
      onLocalAdopt={() => true}
      onClose={onClose}
    />,
  ))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  // Click Restore version -> alertdialog appears and receives focus.
  const restoreBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Restore version 1"]')!
  await act(async () => { restoreBtn.click() })
  const alertDialog = mount.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(alertDialog).toBeTruthy()
  expect(alertDialog.contains(document.activeElement)).toBe(true)

  // Escape cancels alertdialog without closing DocumentHistoryDialog.
  await act(async () => {
    alertDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(mount.querySelector('[role="alertdialog"]')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()

  // Clicking × while alertdialog is pending cancels alertdialog instead of bypassing intercept.
  await act(async () => { restoreBtn.click() })
  expect(mount.querySelector('[role="alertdialog"]')).toBeTruthy()
  const closeX = mount.querySelector<HTMLButtonElement>('button[aria-label="Close version history"]')!
  await act(async () => { closeX.click() })
  expect(mount.querySelector('[role="alertdialog"]')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()

  // Compare with previous -> English diff line uses ": " (no fullwidth colon).
  const compareBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Compare version 2"]')!
  await act(async () => { compareBtn.click(); await Promise.resolve(); await Promise.resolve() })
  const diffList = mount.querySelector<HTMLElement>('section[aria-label="Version differences"] ul')!
  expect(diffList.textContent).toContain(': Primary Card v10 → Primary Card')
  expect(diffList.textContent).not.toContain('：')

  // Preview opens RevisionPreview and clicking .feature-backdrop closes it.
  const previewBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Preview version 2"]')!
  await act(async () => { previewBtn.click(); await Promise.resolve(); await Promise.resolve() })
  const previewBackdrop = mount.querySelector<HTMLElement>('.feature-backdrop')!
  expect(previewBackdrop).toBeTruthy()
  await act(async () => {
    previewBackdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
  })
  expect(mount.querySelector('.feature-backdrop')).toBeNull()
})

test('#2813.3 VariablesWorkspace & VariablesPanel: Esc hierarchy, visible/focused removal alertdialog, All scopes toggle & English naming + Enter submit', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const d = blank('Vars')
  d.schemaVersion = 40
  const cid = createVariableCollection(d, 'Brand', true, 'en')
  const vid = createVariable(d, cid, 'color', true, 'en')
  editor.load(d)

  const onClose = vi.fn()
  await act(async () => root.render(
    <VariablesWorkspace editor={editor} floating onToggleFloating={() => {}} onClose={onClose} />,
  ))

  // Escape in search input clears query & does NOT close workspace.
  const searchInput = mount.querySelector<HTMLInputElement>('.variables-search input[type="search"]')!
  await act(async () => { searchInput.focus(); setInputValue(searchInput, 'Col') })
  await act(async () => {
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(searchInput.value).toBe('')
  expect(onClose).not.toHaveBeenCalled()

  // Escape in type select does NOT close workspace.
  const typeSelect = mount.querySelector<HTMLButtonElement>('.variables-search button[role="combobox"]')!
  await act(async () => {
    typeSelect.focus()
    typeSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onClose).not.toHaveBeenCalled()

  // Click Delete -> .variables-removal appears as role="alertdialog" at top, scrolls into view & takes focus; Esc closes ONLY removal.
  const delBtn = mount.querySelector<HTMLButtonElement>(`button[aria-label="Delete variable ${editor.state.doc.designSystem!.variables[vid].name}"]`)!
  await act(async () => { delBtn.click() })
  const removal = mount.querySelector<HTMLElement>('.variables-removal')!
  expect(removal).toBeTruthy()
  expect(removal.getAttribute('role')).toBe('alertdialog')
  expect(removal.contains(document.activeElement)).toBe(true)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(mount.querySelector('.variables-removal')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()

  // All scopes checkbox: English aria-label, unchecking unchecks it, unchecking last scope restores All scopes.
  const allScopesBox = mount.querySelector<HTMLInputElement>(`input[aria-label="${editor.state.doc.designSystem!.variables[vid].name} All scopes"]`)!
  expect(allScopesBox).toBeTruthy()
  expect(allScopesBox.checked).toBe(true)
  await act(async () => { allScopesBox.click() })
  expect(allScopesBox.checked).toBe(false)
  const scopeBoxes = [...mount.querySelectorAll<HTMLInputElement>('.variables-scopes input[type="checkbox"]')].slice(1)
  expect(scopeBoxes.every(b => b.checked)).toBe(true)
  for (const box of scopeBoxes) {
    await act(async () => { box.click() })
  }
  // No checked scopes is an explicit empty list. Only the All checkbox
  // restores unrestricted use (VariablesPanel and token round-trip contract).
  expect(allScopesBox.checked).toBe(false)
  expect(editor.state.doc.designSystem!.variables[vid].scopes).toEqual([])
  await act(async () => { allScopesBox.click() })
  expect(editor.state.doc.designSystem!.variables[vid].scopes).toBeUndefined()
  expect(allScopesBox.checked).toBe(true)

  // Clicking + creates a collection immediately and Enter submits the inline rename input.
  const createColBtn = mount.querySelector<HTMLButtonElement>('[data-testid="variables-create-collection"]')!
  await act(async () => { createColBtn.click() })
  const colInput = mount.querySelector<HTMLInputElement>('[data-testid="variables-collection-inline-rename"]')!
  await act(async () => { setInputValue(colInput, 'Tokens') })
  await act(async () => { colInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(Object.values(editor.state.doc.designSystem!.collections).some(c => c.name === 'Tokens')).toBe(true)

  const modeInput = mount.querySelector<HTMLInputElement>('.variables-add-mode input')!
  await act(async () => { setInputValue(modeInput, 'Dark') })
  await act(async () => { modeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  const tokensCol = Object.values(editor.state.doc.designSystem!.collections).find(c => c.name === 'Tokens')!
  expect(tokensCol.modes).toContain('Dark')

  // Sketch English mode creates "Color" (not the zh-CN default) and English collection reference text.
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  await act(async () => root.render(<VariablesPanel editor={editor} />))
  const addColorBtn = [...mount.querySelectorAll<HTMLButtonElement>('.variables-add button')].find(b => b.textContent === '+ Color')!
  await act(async () => { addColorBtn.click() })
  const createdVarNames = Object.values(editor.state.doc.designSystem!.variables).map(v => v.name)
  expect(createdVarNames.some(n => n.includes('新color变量'))).toBe(false)
  const delColBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Delete collection')!
  await act(async () => { delColBtn.click() })
  expect(mount.querySelector('.variables-removal')?.textContent).toContain('Variable “')
  expect(mount.querySelector('.variables-removal')?.textContent).not.toContain('变量「')
})

// ── #2814: Batch / Region / PDF export & Font dropdown interactions ──

test('#2814.1 AllAssetsExport resets stale filter on scope switch, renders zero-match empty state, selects executable EPS in Select listed, and localizes zh-CN statuses', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const d = blank('Export Batch')
  d.schemaVersion = 40
  const p1 = d.pages[0]
  const p2 = { ...p1, id: '00000000-0000-4000-8000-000000000002', name: 'Page 2', children: [] as string[] }
  d.pages.push(p2)

  const hero = node('frame', 0, 0, 100, 100); hero.name = 'Hero Frame'
  hero.exportSettings = [
    { id: 'hero-png', format: 'png', scale: 1, suffix: '' },
    { id: 'hero-eps', format: 'eps' as never, scale: 1, suffix: '' },
  ]
  const banner = node('frame', 0, 0, 100, 100); banner.name = 'Banner'
  banner.exportSettings = [
    { id: 'banner-webp', format: 'webp', scale: 2, suffix: '@2x' },
  ]
  d.nodes[hero.id] = hero
  d.nodes[banner.id] = banner
  p1.children = [hero.id]
  p2.children = [banner.id]
  editor.load(d)

  const encode = async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), width: 100, height: 100 })
  await act(async () => root.render(<AllAssetsExport editor={editor} encode={encode} />))

  // Switch to Entire document -> filter WebP -> switch back to Current page (no WebP) => formatFilter resets to 'all' and lists Hero Frame!
  const docRadio = mount.querySelectorAll<HTMLInputElement>('input[name="all-assets-scope"]')[1]
  const pageRadio = mount.querySelectorAll<HTMLInputElement>('input[name="all-assets-scope"]')[0]
  await act(async () => { docRadio.click() })
  const fmtSelect = mount.querySelector<HTMLButtonElement>('button[aria-label="按格式筛选资产"]')!
  await act(async () => { fmtSelect.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="webp"]')!.click() })
  expect(fmtSelect.querySelector('.app-select-label')!.textContent).toBe('WebP')
  await act(async () => { pageRadio.click() })
  expect(fmtSelect.querySelector('.app-select-label')!.textContent).toBe('全部格式')
  expect(mount.querySelectorAll('.all-assets-task')).toHaveLength(2)

  // Select listed includes the executable vector EPS preset.
  const selectListed = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '勾选所列')!
  await act(async () => { selectListed.click() })
  expect(mount.textContent).toContain('已选 2 / 2 项预设')

  // Export selected -> result status uses localized zh-CN wording (not raw English "delivered").
  const exportBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '导出所选预设')!
  await act(async () => { exportBtn.click() })
  await vi.waitFor(() => expect(mount.querySelector('.all-assets-results')).toBeTruthy())
  expect(mount.querySelector('.all-assets-results')?.textContent).toContain('已生成')
  expect(mount.querySelector('.all-assets-results')?.textContent).not.toContain('delivered')

  // Zero-match search renders explicit empty state.
  const searchInput = mount.querySelector<HTMLInputElement>('input[aria-label="搜索全部资产"]')!
  await act(async () => { setInputValue(searchInput, 'zzzz-no-match') })
  expect(mount.querySelector('.all-assets-list .library-empty')?.textContent).toContain('没有匹配的导出预设')

  // Sticky actions CSS rule exists.
  expect(css('chrome-polish.css')).toMatch(/\.all-assets-actions\s*\{[^}]*position:\s*sticky/)
})

test('#2814.2 ExportRegionPicker isolates background, sits above header z:48, clears Sketch 52px topbar, and renders live W × H readout', async () => {
  const shell = document.createElement('div')
  const header = document.createElement('header')
  const preInert = document.createElement('aside')
  preInert.setAttribute('inert', 'original')
  const canvasHost = document.createElement('div')
  vi.spyOn(canvasHost, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => ({}) })
  shell.append(header, canvasHost, preInert)
  document.body.append(shell)
  const onPick = vi.fn()
  const onCancel = vi.fn()

  await act(async () => root.render(
    <ExportRegionPicker editor={editor} canvas={canvasHost} english onPick={onPick} onCancel={onCancel} />,
  ))
  const picker = canvasHost.querySelector<HTMLElement>('.export-region-picker')!
  expect(picker.getAttribute('aria-modal')).toBe('true')
  expect(header.getAttribute('inert')).toBe('')
  expect(preInert.getAttribute('inert')).toBe('')
  expect(document.activeElement).toBe(picker)

  vi.spyOn(picker, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => ({}) })
  picker.setPointerCapture = vi.fn()
  await act(async () => {
    const down = new MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 120, bubbles: true, cancelable: true })
    Object.defineProperty(down, 'isPrimary', { value: true })
    Object.defineProperty(down, 'pointerId', { value: 1 })
    picker.dispatchEvent(down)
    const move = new MouseEvent('pointermove', { button: 0, clientX: 387, clientY: 378, bubbles: true, cancelable: true })
    Object.defineProperty(move, 'pointerId', { value: 1 })
    picker.dispatchEvent(move)
  })
  expect(canvasHost.querySelector('[data-testid="export-region-size"]')?.textContent).toBe('287 × 258 px')
  expect(canvasHost.querySelector('.export-region-prompt')?.textContent).toContain('287 × 258 px')

  // CSS rules: picker z-index > header (48) and Sketch prompt top clears 52px topbar.
  expect(css('modal-system.css')).toMatch(/\.export-region-picker\s*\{\s*z-index:\s*60;/)
  expect(css('sketch-workspace.css')).toContain('.export-region-prompt { top: calc(var(--sketch-ruler-inset) + 12px); }')

  await act(async () => root.render(null))
  expect(header.hasAttribute('inert')).toBe(false)
  expect(preInert.getAttribute('inert')).toBe('original')
  shell.remove()
})

test('#2814.3 FontFaceOptions & FontManagementPanel preserve document font styles, fix singular/plural confirmation, and raise .labeled-select contrast', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const d = blank('Fonts')
  d.schemaVersion = 40
  const validFontBase64 = readFileSync(join(here, '../public/fonts/abeezee/ABeeZee-Regular.ttf')).toString('base64')
  d.fonts = {
    'doc-inter-regular': { family: 'Inter', style: 'Regular', postscript: 'Inter-Regular', data: validFontBase64 },
    'doc-inter-bold': { family: 'Inter', postscript: 'Inter-Bold', data: validFontBase64 },
  }
  const t = node('text', 0, 0, 100, 30)
  t.text = 'Hello'
  t.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  d.nodes[t.id] = t
  d.pages[0].children = [t.id]
  d.designSystem = emptySystem()
  d.designSystem.fontSources = { [t.id]: { style: 'MissingDisplay-Bold' } }
  editor.load(d)
  editor.select([t.id])

  const choices = documentFontChoices(d, 'en')
  expect(choices.map(c => `${c.family} · ${c.style}`)).toEqual([
    'Noto Sans SC · Built-in',
    'Inter · Regular',
    'Inter · Bold',
  ])

  await act(async () => root.render(
    <>
      <select aria-label="Face"><FontFaceOptions fonts={d.fonts} /></select>
      <FontManagementPanel editor={editor} includeNative={false} />
    </>,
  ))
  const faceOptions = [...mount.querySelectorAll('select[aria-label="Face"] optgroup[label="Document fonts"] option')].map(o => o.textContent)
  expect(faceOptions).toEqual(['Inter · Regular', 'Inter · Bold'])

  const targetTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="Target font"]')!
  expect(targetTrigger).not.toBeNull()
  expect(targetTrigger.getAttribute('role')).toBe('combobox')
  expect(mount.querySelector('select[aria-label="Target font"]')).toBeNull()
  await act(async () => targetTrigger.click())
  const targetMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Target font"]')!
  expect(targetMenu).not.toBeNull()
  const targetOptions = [...targetMenu.querySelectorAll('[role="option"]')].map(o => o.textContent)
  const fontChoices = [
    'Noto Sans SC · Built-in', 'Inter · Regular', 'Inter · Bold',
    ...['Regular', 'Medium', 'Bold', 'SemiBold', 'Italic', 'Medium Italic', 'SemiBold Italic', 'Bold Italic']
      .map(face => 'Poppins · ' + face),
    ...['Regular', 'Medium', 'SemiBold', 'Bold'].map(face => 'Inter · ' + face),
  ]
  expect(targetOptions).toEqual(['Noto Sans SC · Built-in', 'Inter · Regular', 'Inter · Bold'])
  await act(async () => targetTrigger.click())
  expect(mount.querySelector('select[aria-label="Replacement font for MissingDisplay-Bold"]')).toBeNull()
  const missingSelect = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Replacement font for MissingDisplay-Bold"]')!
  await act(async () => missingSelect.click())
  const missingMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Replacement font for MissingDisplay-Bold"]')!
  expect([...missingMenu.querySelectorAll('[role="option"]')].map(o => o.textContent)).toEqual(fontChoices)
  await act(async () => missingSelect.click())

  const replaceOne = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Replace this font')!
  await act(async () => { replaceOne.click(); await Promise.resolve() })
  expect(mount.querySelector('p[role="status"]')?.textContent).toBe('Confirmed 1 missing-font reference in 1 text layer.')

  expect(css('styles.css')).toMatch(/\.labeled-select\s*\{[^}]*color:\s*var\(--workspace-muted,\s*#5d6673\)/)
})

test('#2814.4 ExportLivePreview passes WebP quality, warns on oversized region, clears calculating text on error; ExportFramesPdfDialog Esc clears search first', async () => {
  const d = blank('Live Preview')
  const f1 = node('frame', 0, 0, 120, 80); f1.name = 'Hero'
  d.nodes[f1.id] = f1
  d.pages[0].children = [f1.id]
  editor.load(d)

  // 1) WebP quality is forwarded to exportImage.
  const exportImgSpy = vi.spyOn(exportModule, 'exportImage').mockResolvedValue({
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
    width: 120,
    height: 80,
  } as never)
  vi.stubGlobal('Worker', class {})
  await act(async () => root.render(
    <ExportLivePreview
      doc={d}
      pageId={d.pages[0].id}
      target={{ kind: 'page', padding: 0 }}
      scale={1}
      format="webp"
      quality={0.65}
      label={(_zh, en) => en}
    />,
  ))
  await vi.waitFor(() => expect(exportImgSpy).toHaveBeenCalled())
  expect(exportImgSpy.mock.calls[0][7]).toBe(0.65)
  exportImgSpy.mockRestore()

  // 2) Oversized custom region sets explicit note instead of silent checkerboard.
  await act(async () => root.render(
    <ExportLivePreview
      doc={d}
      pageId={d.pages[0].id}
      target={{ kind: 'slice', bounds: { x: 0, y: 0, width: 999999, height: 999999 } }}
      scale={1}
      format="png"
      label={(_zh, en) => en}
    />,
  ))
  await vi.waitFor(() => expect(mount.querySelector('.dialog-status-note')?.textContent).toContain('too large'))

  // 3) Error in rasterExportBounds replaces "Calculating output size…" with unavailable label.
  const boundsSpy = vi.spyOn(exportModule, 'rasterExportBounds').mockImplementation(() => { throw new Error('Invalid bounds') })
  await act(async () => root.render(
    <ExportLivePreview
      doc={d}
      pageId={d.pages[0].id}
      target={{ kind: 'page', padding: 0 }}
      scale={1}
      format="png"
      label={(_zh, en) => en}
    />,
  ))
  await vi.waitFor(() => expect(mount.querySelector('.dialog-status-note')?.textContent).toBe('Invalid bounds'))
  expect(mount.textContent).toContain('Output size unavailable')
  expect(mount.textContent).not.toContain('Calculating output size')
  boundsSpy.mockRestore()

  // 4) ExportFramesPdfDialog search input Escape clears query on first press, closes dialog on second press.
  interfacePreference.set({ locale: 'en' })
  const onClosePdf = vi.fn()
  await act(async () => root.render(<ExportFramesPdfDialog editor={editor} onClose={onClosePdf} />))
  const pdfSearch = document.body.querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => { pdfSearch.focus(); setInputValue(pdfSearch, 'Hero') })
  expect(pdfSearch.value).toBe('Hero')
  await act(async () => {
    pdfSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(pdfSearch.value).toBe('')
  expect(onClosePdf).not.toHaveBeenCalled()
  await act(async () => {
    pdfSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onClosePdf).toHaveBeenCalledOnce()
})
