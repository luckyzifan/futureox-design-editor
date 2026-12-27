// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClip, type AnimationClip } from './animation'
import {
  AnimationPlayback,
  createClipBakeSource,
  createKernelClipBakeSource,
  startOrchestratedPlayback,
} from './animation-orchestrator'
import { applyOutlinePlan, runOutlineCommand, type OutlineHost } from './commands/outline-command'
import { emptySystem } from './design-system'
import { EasingControls } from './EasingControls'
import { Editor } from './engine'
import {
  detachSharedStyleField,
  FigmaMultiSharedStylePicker,
  FigmaSharedStylePicker,
} from './FigmaSharedStylePicker'
import {
  cancelImageCropEdit,
  clearPlaceImageQueue,
  closeImageCrop,
  consumeNextPlaceImage,
  enqueuePlaceImages,
  imageCropEditOwned,
  placeImageSnapshot,
  previewImageCrop,
  resizeCropBounds,
  restorePlaceImageItem,
} from './image-editing'
import { interfacePreference } from './interface-preference'
import { createAnimationBakeSession, kernelBakeRevision } from './kernel/bake-session'
import { initializeKernelModule } from './kernel/module'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import {
  blank,
  defaultLayout,
  defaultLayoutGrid,
  defaultSizing,
  node,
  paint,
  stroke,
  type DesignDocument,
  type Matrix,
} from './model'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { commitPendingEdits, registerPendingEdit } from './pending-edits'
import {
  bakeRepeatsBlockReason,
  bakeRepeatsInDocument,
  defaultRepeat,
  executeBakeSelectionRepeats,
  hasRepeats,
  validateRepeatDocument,
} from './repeat-transforms'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import {
  editSketchStack,
  sketchStackArrowPlan,
  sketchStackMenuState,
} from './sketch-stack-commands'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

const editors: Editor[] = []
const mounts: Array<{ host: HTMLDivElement; root: Root }> = []
let wasmInitialized = false

async function ensureWasmReady() {
  if (wasmInitialized) return
  const wasmPath = resolve(process.cwd(), 'src/generated/design-kernel/design_kernel_bg.wasm')
  const bytes = new Uint8Array(readFileSync(wasmPath))
  await initializeKernelModule(bytes)
  wasmInitialized = true
}

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mountNode(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(element)
  })
  mounts.push({ host, root })
  return { host, root }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

afterEach(async () => {
  while (mounts.length) {
    const entry = mounts.pop()
    if (!entry) break
    await act(async () => {
      entry.root.unmount()
    })
    entry.host.remove()
  }
  for (const editor of editors.splice(0)) {
    cancelImageCropEdit(editor)
    editor.dispose()
  }
  closeImageCrop()
  clearPlaceImageQueue()
  interfacePreference.reset()
  document.body.replaceChildren()
})

// ---------------------------------------------------------------------------
// Issue #8204 (R84-G1): UI Inspector & Style/Find/Layout Panels
// ---------------------------------------------------------------------------
describe('#8204 R84-G1 UI Inspector & Style/Find/Layout Panels', () => {
  test('1. EasingControls guards editor readOnly/busy/interactionActive, stops slider arrow propagation & no-ops at bounds, and only swallows Escape with active draft', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Easing #8204')
    const editor = trackEditor(doc)
    const onChange = vi.fn()
    const parentKeyDown = vi.fn()

    const { host } = await mountNode(
      <div onKeyDown={parentKeyDown}>
        <EasingControls
          editor={editor}
          value={{ kind: 'cubic', x1: 0, y1: -10, x2: 1, y2: 10 }}
          onChange={onChange}
        />
      </div>,
    )

    const p1 = host.querySelector<SVGCircleElement>('[data-testid="easing-handle-p1"]')!
    const p2 = host.querySelector<SVGCircleElement>('[data-testid="easing-handle-p2"]')!
    expect(p1.getAttribute('aria-disabled')).toBeNull()

    // Clamped bounds emit no-op without calling onChange and do NOT bubble Arrow keys to ancestor canvas handlers.
    await act(async () => {
      p1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      p1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      p2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      p2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(parentKeyDown).not.toHaveBeenCalled()

    // In-bounds Arrow key still emits onChange and stops propagation.
    await act(async () => {
      p1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'cubic', x1: 0.05, y1: -10, x2: 1, y2: 10 })
    expect(parentKeyDown).not.toHaveBeenCalled()

    // Escape on clean EasingNumberInput bubbles to parent popover/dialog; Escape with active draft swallows once.
    const x1Input = host.querySelector<HTMLInputElement>('input[aria-label="Control point X1"]')!
    expect(x1Input).not.toBeNull()
    await act(async () => {
      x1Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(parentKeyDown).toHaveBeenCalledTimes(1)

    await act(async () => {
      setInputValue(x1Input, '0.35')
    })
    await act(async () => {
      x1Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    // Swallowed while reverting draft.
    expect(parentKeyDown).toHaveBeenCalledTimes(1)
    expect(x1Input.value).toBe('0')

    // Second Escape (now clean) bubbles cleanly.
    await act(async () => {
      x1Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(parentKeyDown).toHaveBeenCalledTimes(2)

    // editor.readOnly disables sliders reactively.
    await act(async () => {
      editor.setMutationRestriction('Read only')
    })
    expect(p1.getAttribute('aria-disabled')).toBe('true')
    expect(p1.getAttribute('tabindex')).toBe('-1')
    expect(x1Input.disabled).toBe(true)

    await act(async () => {
      editor.setMutationRestriction(undefined)
    })
    expect(p1.getAttribute('aria-disabled')).toBeNull()

    // Active editor transaction disables sliders reactively.
    await act(async () => {
      editor.begin('canvas-drag')
    })
    expect(p1.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      editor.cancel()
    })
    expect(p1.getAttribute('aria-disabled')).toBeNull()

    // editor.state.busy disables sliders reactively.
    await act(async () => {
      editor.set({ busy: true })
    })
    expect(p1.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      editor.set({ busy: false })
    })
    expect(p1.getAttribute('aria-disabled')).toBeNull()
  })

  test('2. FigmaSharedStylePicker preserves layoutGrids bindings, activates multi pill via keyboard, blocks mutations during drag/busy, and commits pending edits on detach', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Shared Style #8204')
    doc.schemaVersion = 12
    const sys = (doc.designSystem = emptySystem())
    sys.collections.gridCol = { name: 'Grid', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.gridCol = 'Default'
    sys.variables.colsVar = { name: 'Cols', kind: 'number', collection: 'gridCol', values: { Default: 12 } }
    sys.variables.gutterVar = { name: 'Gutter', kind: 'number', collection: 'gridCol', values: { Default: 16 } }
    sys.styles.paint1 = { name: 'Brand/Blue', kind: 'paint', value: [paint('#2563eb')] }

    const frame = node('frame', 0, 0, 400, 300)
    frame.name = 'GridFrame'
    frame.layoutGrids = [{ ...defaultLayoutGrid(), count: 12, gutter: 16, alignment: 'stretch' }]
    frame.bindings = {
      'layoutGrids.0.count': 'colsVar',
      'layoutGrids.0.gutterSize': 'gutterVar',
    }
    const r1 = node('rectangle', 0, 0, 80, 80)
    const r2 = node('rectangle', 100, 0, 80, 80)
    r1.fills = [paint('#2563eb')]
    r2.fills = [paint('#2563eb')]
    r1.styleRefs = { fills: 'paint1' }
    r2.styleRefs = { fills: 'paint1' }
    doc.nodes = { [frame.id]: frame, [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [frame.id, r1.id, r2.id]

    const editor = trackEditor(doc)
    editor.select([frame.id])

    function GridHarness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <FigmaSharedStylePicker editor={editor} node={snap.doc.nodes[frame.id]} field="layoutGrids" />
    }
    await mountNode(<GridHarness />)

    // 2a. Creating a shared grid style preserves layoutGrids.* bindings.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-layoutGrids"]')?.click()
    })
    const createInput = document.querySelector<HTMLInputElement>('.figma-shared-style-create input')!
    const createBtn = document.querySelector<HTMLButtonElement>('[data-testid="shared-style-create-btn"]')!
    await act(async () => {
      setInputValue(createInput, 'Desktop 12-Col')
    })
    await act(async () => {
      createBtn.click()
    })
    const gridStyleId = editor.authoredDocument.nodes[frame.id].styleRefs?.layoutGrids
    expect(gridStyleId).toBeTruthy()
    const createdGridStyle = gridStyleId ? editor.authoredDocument.designSystem?.styles[gridStyleId] : undefined
    expect(createdGridStyle?.kind).toBe('grid')
    // Rust kernel style_binding_allowed currently restricts style.bindings to paint/text/effect;
    // creating a grid style must still succeed against the kernel AND preserve the frame's live layoutGrids.* bindings.
    expect(editor.authoredDocument.nodes[frame.id].bindings).toEqual({
      'layoutGrids.0.count': 'colsVar',
      'layoutGrids.0.gutterSize': 'gutterVar',
    })

    // 2b. Multi-selection linked style pill opens popover on Enter and Space.
    function MultiHarness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return (
        <FigmaMultiSharedStylePicker
          editor={editor}
          nodes={[snap.doc.nodes[r1.id], snap.doc.nodes[r2.id]]}
          field="fills"
        />
      )
    }
    const { host: multiHost } = await mountNode(<MultiHarness />)
    const pillName = multiHost.querySelector<HTMLElement>('[data-testid="linked-style-fills"] .figma-shared-style-name')!
    expect(pillName).not.toBeNull()
    await act(async () => {
      pillName.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.figma-shared-style-popover')).not.toBeNull()

    // 2c. Delete/rename/bind mutations are blocked during active editor transaction.
    const deleteBtn = document.querySelector<HTMLButtonElement>('[data-testid="shared-style-delete-paint1"]')!
    expect(deleteBtn).not.toBeNull()
    await act(async () => {
      editor.begin('canvas-drag')
      deleteBtn.click()
    })
    expect(editor.authoredDocument.designSystem?.styles.paint1).toBeDefined()
    expect(document.querySelector('.figma-shared-style-popover')).toBeNull()
    expect(multiHost.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.disabled).toBe(true)
    await act(async () => {
      editor.cancel()
    })
    expect(multiHost.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.disabled).toBe(false)

    // Space also activates the multi-selection style pill.
    await act(async () => {
      pillName.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.figma-shared-style-popover')).not.toBeNull()
    await act(async () => {
      pillName.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.figma-shared-style-popover')).toBeNull()

    // 2d. detachSharedStyleField commits pending inspector edits first (and aborts if commit returns false).
    const vetoCommit = vi.fn(() => false)
    const unregisterVeto = registerPendingEdit(editor, {
      dirty: () => true,
      ownsTarget: () => false,
      commit: vetoCommit,
    })
    await act(async () => {
      detachSharedStyleField(editor, r1.id, 'fills')
    })
    expect(vetoCommit).toHaveBeenCalledTimes(1)
    expect(editor.authoredDocument.nodes[r1.id].styleRefs?.fills).toBe('paint1')
    unregisterVeto()

    const flushCommit = vi.fn(() => true)
    const unregisterFlush = registerPendingEdit(editor, {
      dirty: () => true,
      ownsTarget: () => false,
      commit: flushCommit,
    })
    await act(async () => {
      detachSharedStyleField(editor, r1.id, 'fills')
    })
    expect(flushCommit).toHaveBeenCalledTimes(1)
    expect(editor.authoredDocument.nodes[r1.id].styleRefs?.fills).toBeUndefined()
    unregisterFlush()
  })

  test('3. SelectionColorsPanel blocks selection mutation and disables Sketch combined opacity slider during active transaction', async () => {
    interfacePreference.set({
      uiMode: 'sketch',
      locale: 'en',
      sketchSelectionColorsCombineOpacity: true,
      sketchSelectionColorsAutoCollapse: false,
    })
    const doc = blank('SelectionColors #8204')
    const r1 = node('rectangle', 0, 0, 60, 60)
    const r2 = node('rectangle', 80, 0, 60, 60)
    r1.fills = [paint('#ef4444')]
    r2.fills = [paint('#3b82f6')]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    const editor = trackEditor(doc)
    editor.select([r1.id, r2.id])

    const { host } = await mountNode(<SelectionColorsPanel editor={editor} />)
    const selectBtn = host.querySelector<HTMLButtonElement>('.selection-color-select')!
    const slider = host.querySelector<HTMLElement>('.sketch-selection-opacity-slider')!
    expect(selectBtn).not.toBeNull()
    expect(slider).not.toBeNull()
    expect(selectBtn.disabled).toBe(false)
    expect(slider.getAttribute('aria-disabled')).toBeNull()

    // Start an unrelated drag-move transaction.
    await act(async () => {
      editor.begin('drag-move')
    })
    expect(selectBtn.disabled).toBe(true)
    expect(slider.getAttribute('aria-disabled')).toBe('true')

    // Even direct clicks or keyboard arrows must not mutate selection or opacity mid-transaction.
    await act(async () => {
      selectBtn.click()
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(editor.state.selection).toEqual([r1.id, r2.id])
    expect(editor.state.doc.nodes[r1.id].fills[0].opacity).toBe(1)

    await act(async () => {
      editor.cancel()
    })
    expect(selectBtn.disabled).toBe(false)
    expect(slider.getAttribute('aria-disabled')).toBeNull()
  })

  test('4. LayerFindPanel blocks Enter replace on locked hit, keeps mode toggle visible in collapsed Figma Replace mode, and handles non-Latin Cmd/Ctrl+F', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('LayerFind #8204')
    const t1 = node('text', 0, 0, 120, 30)
    t1.name = 'LockedTitle'
    t1.text = 'Hello World'
    t1.locked = true
    doc.nodes[t1.id] = t1
    doc.pages[0].children = [t1.id]
    const editor = trackEditor(doc)

    requestLayerFind(null, 'replace')
    const { host } = await mountNode(<LayerFindPanel editor={editor} generation={1} refocus={0} />)
    const searchInput = host.querySelector<HTMLInputElement>('.windows-find-bar input')!
    const replaceInput = host.querySelector<HTMLInputElement>('.layer-find-replace input')!
    expect(searchInput).not.toBeNull()
    expect(replaceInput).not.toBeNull()

    await act(async () => {
      setInputValue(searchInput, 'Hello')
      setInputValue(replaceInput, 'Goodbye')
    })
    const replaceBtn = host.querySelector<HTMLButtonElement>('[data-find-action="replace"]')!
    expect(replaceBtn.disabled).toBe(true)
    const noticeBefore = host.querySelector('.layer-find-locked-notice')?.textContent
    expect(noticeBefore).toContain('locked')

    // Pressing Enter in replaceInput on locked target must NOT invoke replaceMatches or alter the notice.
    await act(async () => {
      replaceInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[t1.id].text).toBe('Hello World')
    expect(host.querySelector('.layer-find-locked-notice')?.textContent).toBe(noticeBefore)

    // Collapsing options drawer in Figma Replace mode must keep Find/Replace mode switcher visible so user is never trapped.
    const optionsToggle = host.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!
    expect(optionsToggle.getAttribute('aria-expanded')).toBe('true')
    await act(async () => {
      optionsToggle.click()
    })
    expect(optionsToggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('.layer-find-scope-group')).toBeNull()
    const findModeBtn = host.querySelector<HTMLButtonElement>('.layer-find-mode-group [data-find-mode="find"]')!
    expect(findModeBtn).not.toBeNull()
    await act(async () => {
      findModeBtn.click()
    })
    expect(host.querySelector('.layer-find-replace')).toBeNull()

    // Non-Latin keyboard layout Cmd/Ctrl+F (key: 'а', code: 'KeyF') focuses & selects search input.
    const panel = host.querySelector<HTMLElement>('.layer-find')!
    const selectSpy = vi.spyOn(searchInput, 'select')
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'а', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(selectSpy).toHaveBeenCalledTimes(1)
    closeLayerFind(false)
  })

  test('5. MultiSelectionLayoutControls registers all 6 DraftInputs with editor and preserves mixed constraint ARIA & per-target Shift transitions', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('MultiLayout #8204')
    doc.schemaVersion = 38

    // 5a. Auto-layout grid parent with 2 children for Min/Max + Grid Start DraftInputs.
    const grid = node('frame', 0, 0, 400, 300)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 4 }
    const g1 = node('rectangle', 0, 0, 80, 40)
    g1.sizing = { ...defaultSizing(), minWidth: 10, minHeight: 12, maxWidth: 200, maxHeight: 180, columnStart: 1, rowStart: 1 }
    const g2 = node('rectangle', 100, 0, 80, 40)
    g2.sizing = { ...defaultSizing(), minWidth: 20, minHeight: 12, maxWidth: 220, maxHeight: 180, columnStart: 2, rowStart: 1 }
    grid.children = [g1.id, g2.id]

    // 5b. Plain frame with 2 children having mixed horizontal constraints ('start' vs 'end').
    const frame = node('frame', 500, 0, 300, 200)
    const c1 = node('rectangle', 10, 20, 40, 30)
    c1.constraints = { horizontal: 'start', vertical: 'center' }
    const c2 = node('rectangle', 180, 20, 40, 30)
    c2.constraints = { horizontal: 'end', vertical: 'start' }
    frame.children = [c1.id, c2.id]

    doc.nodes = { [grid.id]: grid, [g1.id]: g1, [g2.id]: g2, [frame.id]: frame, [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [grid.id, frame.id]
    const editor = trackEditor(doc)
    editor.select([g1.id, g2.id])

    function LayoutHarness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      const nodes = snap.selection.map(id => snap.doc.nodes[id]).filter(Boolean)
      return <MultiSelectionLayoutControls editor={editor} nodes={nodes} />
    }
    const { host } = await mountNode(<LayoutHarness />)

    // Type into Min W, Min H, Max W, Max H, Column Start, Row Start and flush via commitPendingEdits(editor).
    const minW = host.querySelector<HTMLInputElement>('input[aria-label="Minimum width"]')!
    const minH = host.querySelector<HTMLInputElement>('input[aria-label="Minimum height"]')!
    const maxW = host.querySelector<HTMLInputElement>('input[aria-label="Maximum width"]')!
    const maxH = host.querySelector<HTMLInputElement>('input[aria-label="Maximum height"]')!
    const colStart = host.querySelector<HTMLInputElement>('[data-testid="grid-child-placement"] input[aria-label="Column start"]')!
    const rowStart = host.querySelector<HTMLInputElement>('[data-testid="grid-child-placement"] input[aria-label="Row start"]')!
    expect([minW, minH, maxW, maxH, colStart, rowStart].every(Boolean)).toBe(true)

    await act(async () => {
      setInputValue(minW, '42')
      setInputValue(minH, '24')
      setInputValue(maxW, '320')
      setInputValue(maxH, '240')
      setInputValue(colStart, '3')
      setInputValue(rowStart, '2')
    })
    await act(async () => {
      expect(commitPendingEdits(editor)).toBe(true)
    })
    for (const id of [g1.id, g2.id]) {
      expect(editor.state.doc.nodes[id].sizing?.minWidth).toBe(42)
      expect(editor.state.doc.nodes[id].sizing?.minHeight).toBe(24)
      expect(editor.state.doc.nodes[id].sizing?.maxWidth).toBe(320)
      expect(editor.state.doc.nodes[id].sizing?.maxHeight).toBe(240)
      expect(editor.state.doc.nodes[id].sizing?.columnStart).toBe(3)
      expect(editor.state.doc.nodes[id].sizing?.rowStart).toBe(2)
    }

    // Switch selection to mixed constraints children inside plain frame.
    await act(async () => {
      editor.select([c1.id, c2.id])
    })
    const leftBtn = host.querySelector<HTMLButtonElement>('.constraint-box .edge-left')!
    const rightBtn = host.querySelector<HTMLButtonElement>('.constraint-box .edge-right')!
    const vCenterBtn = host.querySelector<HTMLButtonElement>('[data-testid="constraint-center-vertical"]')!
    const centerBtn = host.querySelector<HTMLButtonElement>('.constraint-box .edge-center')!
    expect(leftBtn.getAttribute('aria-pressed')).toBe('mixed')
    expect(rightBtn.getAttribute('aria-pressed')).toBe('mixed')
    expect(vCenterBtn.getAttribute('aria-pressed')).toBe('mixed')
    expect(centerBtn.getAttribute('aria-pressed')).toBe('mixed')

    // Shift-clicking Left keeps c1 at 'start' and stretches c2 ('end' + Shift-Left -> 'stretch') instead of coercing both to 'start'.
    await act(async () => {
      leftBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))
    })
    expect(editor.state.doc.nodes[c1.id].constraints?.horizontal).toBe('start')
    expect(editor.state.doc.nodes[c2.id].constraints?.horizontal).toBe('stretch')
  })
})

// ---------------------------------------------------------------------------
// Issue #8205 (R84-G2): Canvas Editing Semantics
// ---------------------------------------------------------------------------
describe('#8205 R84-G2 Canvas Editing Semantics', () => {
  test('1. animation-orchestrator aligns real Rust WASM bake roots, clamps endScrub, validates motion.audio, and fails closed on negative duration', async () => {
    await ensureWasmReady()
    const doc = blank('Anim #8205')
    const pageId = doc.pages[0].id
    const frame = node('frame', 0, 0, 300, 200)
    const rect = node('rectangle', 20, 20, 80, 60)
    frame.children = [rect.id]
    doc.nodes = { [frame.id]: frame, [rect.id]: rect }
    doc.pages[0].children = [frame.id]
    const clip = createClip(doc, pageId, [rect.id])
    doc.animations = [clip]

    // 1a. Real Rust WASM bake uses top-level frame ID rather than pageId.
    const localSource = createClipBakeSource(() => true)
    const kernelSource = createKernelClipBakeSource(() => true)
    expect(localSource.bake(doc, clip.id, pageId)).not.toBeNull()
    expect(kernelSource.bake(doc, clip.id, pageId)).not.toBeNull()

    // Prove kernelSource baked against frame.id (not pageId): holding an in-flight WASM session on (frame.id, frame.id) causes BakeConflict -> null.
    const liveSession = createAnimationBakeSession()!
    expect(liveSession).not.toBeNull()
    try {
      const json = JSON.stringify(doc)
      liveSession.bake(json, json, frame.id, frame.id, kernelBakeRevision(doc))
      expect(() => liveSession.sample_json(0.5)).not.toThrow()
      expect(kernelSource.bake(doc, clip.id, pageId)).toBeNull()
    } finally {
      liveSession.free()
    }
    // After release, kernelSource succeeds again.
    expect(kernelSource.bake(doc, clip.id, pageId)).not.toBeNull()

    // 1b. endScrub clamps targetTime on repeat === 'once' (matching seek).
    const samples: number[] = []
    const pb = new AnimationPlayback({
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      onSample: ev => samples.push(ev.timeMs),
    })
    pb.start(0)
    pb.beginScrub()
    expect(pb.endScrub(5000)).toBe(true)
    expect(pb.timeMs).toBe(1000)
    expect(samples.at(-1)).toBe(1000)

    // 1c. createClipBakeSource validates motion.audio fields and fails closed on bad clips.
    const makeAudioDoc = (audio: unknown[]) => {
      const d = blank('Audio #8205')
      const pId = d.pages[0].id
      const audioClip = {
        id: 'audio-clip',
        name: 'Audio',
        pageId: pId,
        durationMs: 1000,
        delayMs: 0,
        repeat: 'once',
        tracks: [],
        motion: { audio },
      } as unknown as AnimationClip
      d.animations = [audioClip]
      return { d, pId }
    }
    const badNegStart = makeAudioDoc([{ id: 'a1', assetId: 'as1', name: 'x', startMs: -10, offsetMs: 0, durationMs: 500, volume: 1, muted: false }])
    expect(localSource.bake(badNegStart.d, 'audio-clip', badNegStart.pId)).toBeNull()
    const badNanDur = makeAudioDoc([{ id: 'a1', assetId: 'as1', name: 'x', startMs: 0, offsetMs: 0, durationMs: Number.NaN, volume: 1, muted: false }])
    expect(localSource.bake(badNanDur.d, 'audio-clip', badNanDur.pId)).toBeNull()
    const badEmptySrc = makeAudioDoc([{ src: '', startMs: 0, durationMs: 500 }])
    expect(localSource.bake(badEmptySrc.d, 'audio-clip', badEmptySrc.pId)).toBeNull()
    const validAudio = makeAudioDoc([{ id: 'a1', assetId: 'as1', name: 'ok.wav', startMs: 0, offsetMs: 0, durationMs: 500, volume: 1, muted: false }])
    expect(localSource.bake(validAudio.d, 'audio-clip', validAudio.pId)).not.toBeNull()

    // 1d. startOrchestratedPlayback fails closed (playback === null) on negative durationMs.
    const negClip = structuredClone(clip)
    negClip.id = 'neg-clip'
    negClip.durationMs = -500
    doc.animations = [negClip]
    const started = startOrchestratedPlayback(doc, { clipId: negClip.id, pageId }, { bakeSource: localSource })
    expect(started.gate).toMatchObject({ implementation: 'legacy', fallbackReason: 'materialization_failed' })
    expect(started.bake).toBeNull()
    expect(started.playback).toBeNull()
  })

  test('2. repeat-transforms validates orphaned repeats, catches bake errors in executeBakeSelectionRepeats, and blocks direct repeats on component/componentSet', () => {
    // 2a. Corrupt orphaned repeat node caught by validateRepeatDocument.
    const orphanDoc = blank('Orphan Repeat #8205')
    const orphan = node('rectangle', 0, 0, 40, 40)
    orphan.repeat = { ...defaultRepeat(orphan), count: -5, translation: { x: Number.NaN, y: 0 } }
    orphanDoc.nodes[orphan.id] = orphan
    // Deliberately NOT added to orphanDoc.pages[0].children
    expect(hasRepeats(orphanDoc)).toBe(true)
    expect(() => validateRepeatDocument(orphanDoc)).toThrow()

    // 2b. executeBakeSelectionRepeats catches invalid/over-budget throws and notifies + returns rejected.
    const overDoc = blank('OverBudget Repeat #8205')
    const rect = node('rectangle', 0, 0, 50, 50)
    overDoc.nodes[rect.id] = rect
    overDoc.pages[0].children = [rect.id]
    const fakeEditor = {
      readOnly: false,
      interactionActive: false,
      state: {
        doc: {
          ...overDoc,
          nodes: {
            [rect.id]: { ...rect, repeat: { ...defaultRepeat(rect), count: 999999 } },
          },
        },
        version: 7,
        page: overDoc.pages[0].id,
        busy: false,
      },
      topSelection: () => [rect.id],
      change: vi.fn(() => ({ status: 'committed', revision: 8 })),
      notify: vi.fn(),
    }
    const overResult = executeBakeSelectionRepeats(fakeEditor, [rect.id])
    expect(overResult).toMatchObject({ status: 'rejected', revision: 7 })
    expect(fakeEditor.notify).toHaveBeenCalledTimes(1)
    expect(fakeEditor.change).not.toHaveBeenCalled()

    // 2c. Standalone component and componentSet with direct repeat are blocked.
    const compDoc = blank('Component Repeat #8205')
    const comp = node('frame', 0, 0, 100, 60)
    comp.component = { variants: {}, properties: {} }
    comp.repeat = defaultRepeat(comp)
    const compSet = node('frame', 200, 0, 200, 120)
    compSet.componentSet = true
    compSet.repeat = defaultRepeat(compSet)
    const normalComp = node('frame', 500, 0, 100, 60)
    normalComp.component = { variants: {}, properties: {} }
    const innerRect = node('rectangle', 10, 10, 20, 20)
    innerRect.repeat = defaultRepeat(innerRect)
    normalComp.children = [innerRect.id]
    compDoc.nodes = { [comp.id]: comp, [compSet.id]: compSet, [normalComp.id]: normalComp, [innerRect.id]: innerRect }
    compDoc.pages[0].children = [comp.id, compSet.id, normalComp.id]

    expect(bakeRepeatsBlockReason(compDoc, [comp.id])).toBe('component')
    expect(bakeRepeatsBlockReason(compDoc, [compSet.id])).toBe('component')
    expect(bakeRepeatsInDocument(compDoc, [comp.id])).toEqual([])
    expect(compDoc.pages[0].children).toContain(comp.id)
    expect(compDoc.nodes[comp.id].component).toBeDefined()
    // A regular child inside a component master (no direct repeat on the component) is still bakeable.
    expect(bakeRepeatsBlockReason(compDoc, [innerRect.id])).toBeNull()
  })

  test('3. sketch-stack-commands rejects non-arrow keys, omits stale wrapAlignment when wrap is false, commits pending edits, and survives dangling child IDs', () => {
    const doc = blank('SketchStack #8205')
    const stack = node('frame', 0, 0, 200, 200)
    stack.layout = { ...defaultLayout(), mode: 'vertical', wrap: false }
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 0, 50, 40, 40)
    stack.children = [a.id, b.id]
    doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
    doc.pages[0].children = [stack.id]
    const editor = trackEditor(doc)

    // 3a. Non-arrow keys return undefined (never fall through as ArrowUp reorder).
    editor.select([b.id])
    expect(sketchStackArrowPlan(editor, 'KeyA', false)).toBeUndefined()
    expect(sketchStackArrowPlan(editor, 'Enter', false)).toBeUndefined()
    expect(sketchStackArrowPlan(editor, 'ArrowUp', false)?.get(stack.id)).toEqual([b.id, a.id])

    // 3b. sketchStackMenuState reports wrapAlignment: undefined when wrap === false.
    editor.select([stack.id])
    expect(sketchStackMenuState(editor).wrap).toBe(false)
    expect(sketchStackMenuState(editor).wrapAlignment).toBeUndefined()

    // 3c. editSketchStack flushes pending edits before mutating stack layout.
    const veto = vi.fn(() => false)
    const unregVeto = registerPendingEdit(editor, { dirty: () => true, ownsTarget: () => false, commit: veto })
    editSketchStack(editor, 'sketch-stack-wrap')
    expect(veto).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.nodes[stack.id].layout?.wrap).toBe(false)
    unregVeto()

    const flush = vi.fn(() => true)
    const unregFlush = registerPendingEdit(editor, { dirty: () => true, ownsTarget: () => false, commit: flush })
    editSketchStack(editor, 'sketch-stack-wrap')
    expect(flush).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.nodes[stack.id].layout?.wrap).toBe(true)
    expect(sketchStackMenuState(editor).wrapAlignment).toBe('start')
    unregFlush()

    // 3d. Dangling child IDs in parent.children never throw TypeError in stack or grid plans.
    const corruptDoc = blank('Dangling Stack #8205')
    const corruptStack = node('frame', 0, 0, 200, 200)
    corruptStack.layout = { ...defaultLayout(), mode: 'vertical' }
    const child = node('rectangle', 0, 0, 40, 40)
    corruptStack.children = ['missing-child-id', child.id]
    const corruptGrid = node('frame', 300, 0, 200, 200)
    corruptGrid.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    const gChild = node('rectangle', 0, 0, 40, 40)
    corruptGrid.children = ['missing-grid-child', gChild.id]
    corruptDoc.nodes = { [corruptStack.id]: corruptStack, [child.id]: child, [corruptGrid.id]: corruptGrid, [gChild.id]: gChild }
    corruptDoc.pages[0].children = [corruptStack.id, corruptGrid.id]
    const fakeEd = (sel: string[]) => ({
      state: { doc: corruptDoc, busy: false, page: corruptDoc.pages[0].id, selection: sel },
      readOnly: false,
      interactionActive: false,
      parentMap: () => new Map([[child.id, corruptStack.id], [gChild.id, corruptGrid.id]]),
      topSelection: () => sel,
    } as unknown as Editor)
    expect(() => sketchStackArrowPlan(fakeEd([child.id]), 'ArrowUp', false)).not.toThrow()
    expect(() => sketchStackArrowPlan(fakeEd([gChild.id]), 'ArrowRight', false)).not.toThrow()
  })

  test('4. outline-command rejects NaN vectorBrush width, strips vectorBrush/dynamicStroke/pathOffset from cloned fill, and clears sketchLayerStyleOverridden on outline-source', async () => {
    // 4a. NaN brush width is rejected without calling host.runGeometry.
    const nanDoc = blank('NaN Brush #8205')
    const nanVec = node('vector', 0, 0, 100, 100)
    nanVec.fills = [paint('#111111')]
    nanVec.strokes = []
    nanVec.vectorBrush = { kind: 'calligraphy', width: Number.NaN, angle: 0, roundness: 1 } as unknown as typeof nanVec.vectorBrush
    nanDoc.nodes[nanVec.id] = nanVec
    nanDoc.pages[0].children = [nanVec.id]
    const runGeometrySpy = vi.fn(async () => [])
    const notifySpy = vi.fn()
    const nanHost: OutlineHost = {
      doc: () => nanDoc,
      selection: () => [nanVec.id],
      page: () => nanDoc.pages[0].id,
      disposed: () => false,
      epoch: () => 1,
      busy: () => {},
      idle: () => {},
      notify: notifySpy,
      runGeometry: runGeometrySpy,
      commit: vi.fn(),
    }
    await runOutlineCommand(nanHost)
    expect(runGeometrySpy).not.toHaveBeenCalled()
    expect(notifySpy).toHaveBeenCalledTimes(1)

    // 4b. Cloned fill node strips vectorBrush, dynamicStroke, and pathOffset.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const brushDoc = blank('Brush Fill Strip #8205')
    const vec = node('rectangle', 0, 0, 100, 100)
    vec.fills = [paint('#22c55e')]
    vec.strokes = []
    vec.vectorBrush = { kind: 'calligraphy', width: 8, angle: 0, roundness: 1 } as unknown as typeof vec.vectorBrush
    vec.dynamicStroke = { mode: 'wiggle', amplitude: 2, frequency: 1, seed: 1 } as unknown as typeof vec.dynamicStroke
    vec.pathOffset = { offset: 4, join: 'round' } as unknown as typeof vec.pathOffset
    brushDoc.nodes[vec.id] = vec
    brushDoc.pages[0].children = [vec.id]
    let committedDoc: DesignDocument | undefined
    const brushHost: OutlineHost = {
      doc: () => brushDoc,
      selection: () => [vec.id],
      page: () => brushDoc.pages[0].id,
      disposed: () => false,
      epoch: () => 1,
      busy: () => {},
      idle: () => {},
      notify: () => {},
      runGeometry: async () => [[[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 10 }, { x: 0, y: 10 }]]],
      commit: (_label, mutate) => {
        const draft = structuredClone(brushDoc)
        mutate(draft)
        committedDoc = draft
      },
    }
    await runOutlineCommand(brushHost)
    expect(committedDoc).toBeDefined()
    const fillClone = Object.values(committedDoc!.nodes).find(n => n.name.includes('Fill') || n.name.includes('填充'))
    expect(fillClone).toBeDefined()
    expect(fillClone?.vectorBrush).toBeUndefined()
    expect(fillClone?.dynamicStroke).toBeUndefined()
    expect(fillClone?.pathOffset).toBeUndefined()

    // 4c. applyOutlinePlan ('outline-source') clears sketchLayerStyleOverridden when removing styleRefs.strokes.
    const frameDoc = blank('Outline Source Overridden #8205')
    const frame = node('frame', 0, 0, 120, 80)
    frame.strokes = [stroke('#000000', 2)]
    frame.styleRefs = { strokes: 's-stroke' }
    frame.sketchLayerStyleOverridden = true
    frameDoc.nodes[frame.id] = frame
    frameDoc.pages[0].children = [frame.id]
    const outlineNode = node('vector', 0, 0, 120, 80)
    applyOutlinePlan(frameDoc, {
      mutations: [{ kind: 'outline-source', sourceId: frame.id, outlines: [outlineNode] }],
      additions: [outlineNode],
      textPlans: new Map(),
      selection: [outlineNode.id],
    })
    expect(frameDoc.nodes[frame.id].styleRefs).toBeUndefined()
    expect(frameDoc.nodes[frame.id].sketchLayerStyleOverridden).toBeUndefined()
  })

  test('5. image-editing avoids stranding transactions on no-op previewImageCrop, blocks hidden image fills, fixes restorePlaceImageItem on last & duplicate-URI items, and sanitizes NaN crop bounds', () => {
    const doc = blank('ImageEditing #8205')
    const rect = node('rectangle', 0, 0, 200, 120)
    const t0: Matrix = [1, 0, 0, 1, 0, 0]
    rect.fills = [
      { ...paint('#ffffff'), id: 'img-vis', kind: 'image', image: PNG_1X1, fit: 'cover', visible: true, transform: t0 },
      { ...paint('#ffffff'), id: 'img-hid', kind: 'image', image: PNG_1X1, fit: 'cover', visible: false },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)

    // 5a. No-op previewImageCrop must NOT open/strand an editor transaction.
    expect(previewImageCrop(editor, rect.id, 'img-vis', [1, 0, 0, 1, 0, 0])).toBe(true)
    expect(imageCropEditOwned()).toBe(false)
    expect(editor.interactionActive).toBe(false)

    // 5b. Hidden image fill must NOT be mutated and must NOT open a transaction.
    expect(previewImageCrop(editor, rect.id, 'img-hid', [1, 0, 0, 1, 0.25, 0.25])).toBe(false)
    expect(imageCropEditOwned()).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc.nodes[rect.id].fills[1].transform).toBeUndefined()

    // 5c. restorePlaceImageItem succeeds for duplicate-URI batches AND for the final consumed item.
    const dupA = { uri: PNG_1X1, width: 100, height: 100, name: 'dup-1.png' }
    const dupB = { uri: PNG_1X1, width: 100, height: 100, name: 'dup-2.png' }
    expect(enqueuePlaceImages(editor, [dupA, dupB])).toBe(true)
    const consumed1 = consumeNextPlaceImage()!
    expect(consumed1).toBe(dupA)
    // Duplicate-URI item dupB is still queued, yet restoring dupA must succeed!
    expect(restorePlaceImageItem(placeImageSnapshot(), dupA)).toBe(true)
    expect(placeImageSnapshot().items).toEqual([dupA, dupB])
    // Double-restoring without another consume fails closed.
    expect(restorePlaceImageItem(placeImageSnapshot(), dupA)).toBe(false)

    // Consume both items so total becomes 0, then undo the final item.
    expect(consumeNextPlaceImage()).toBe(dupA)
    const preFinalSnap = placeImageSnapshot()
    expect(consumeNextPlaceImage()).toBe(dupB)
    expect(placeImageSnapshot().items).toEqual([])
    expect(placeImageSnapshot().total).toBe(0)
    expect(restorePlaceImageItem(placeImageSnapshot(), dupB)).toBe(true)
    expect(placeImageSnapshot().items).toEqual([dupB])
    expect(placeImageSnapshot().total).toBe(2)

    // Also works when caller passes the pre-consume snapshot (as ImageCropAndPlaceOverlay holds).
    expect(consumeNextPlaceImage()).toBe(dupB)
    expect(restorePlaceImageItem(preFinalSnap, dupB)).toBe(false) // preFinalSnap is from an earlier step
    const snapBeforeFinal = placeImageSnapshot()
    expect(restorePlaceImageItem(snapBeforeFinal, dupB)).toBe(true)

    // Explicitly clearing queue prevents restoration.
    clearPlaceImageQueue()
    expect(restorePlaceImageItem(placeImageSnapshot(), dupB)).toBe(false)

    // 5d. resizeCropBounds never propagates NaN from invalid start bounds or node dimensions.
    const cleaned = resizeCropBounds(
      { x: Number.NaN, y: Number.NaN, width: Number.NaN, height: 40 },
      'se',
      10,
      10,
      200,
      120,
    )
    expect(Object.values(cleaned).every(Number.isFinite)).toBe(true)
    expect(cleaned).toEqual({ x: 0, y: 0, width: 200, height: 40 })

    const cleanedZero = resizeCropBounds(
      { x: Number.NaN, y: 10, width: 50, height: Number.NaN },
      'move',
      Number.NaN,
      0,
      Number.NaN,
      100,
    )
    expect(Object.values(cleanedZero).every(Number.isFinite)).toBe(true)
  })
})
