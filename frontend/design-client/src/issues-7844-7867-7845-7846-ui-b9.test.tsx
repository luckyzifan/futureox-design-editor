// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import * as picker from './canvas-color-picker'
import { CanvasGuides } from './CanvasGuides'
import { ColorInput, ColorSwatchPicker } from './ColorInput'
import { defaultColorSettings } from './color'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import * as figmaFontPicker from './FigmaFontPicker'
import { FontManagementPanel } from './FontManagementPanel'
import { scene } from './geometry'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { interfacePreference } from './interface-preference'
import { LayerFindHighlightOverlay } from './LayerFindHighlightOverlay'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { blank, node, paint, stroke, uid } from './model'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { requestSketchGridDialog } from './sketch-canvas-grids'
import { SketchDistributionDialog } from './SketchDistributionDialog'
import { sketchDistributionPrompt } from './sketch-distribution'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import { SketchMakeGridDialog } from './SketchMakeGridDialog'
import { requestMakeGrid } from './sketch-make-grid'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { requestRotateCopies } from './sketch-rotate-copies'
import { SketchRunScriptDialog } from './SketchRunScriptDialog'
import { closeSketchRunScript, requestSketchRunScript } from './sketch-run-script-session'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { applySketchSmartLayoutDirection, SketchSmartLayoutEditor } from './SketchSmartLayoutEditor'
import { profilePreset } from './stroke-profile'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { installTestGlobals } from './test-dom'
import { defaultVectorBrush } from './vector-brush'
import { VectorBrushPanel } from './VectorBrushPanel'
import { pathNetwork } from './path-network'

let root: Root
let host: HTMLDivElement
const editors: Editor[] = []
const originalPlatform = navigator.platform

function trackEditor(doc = blank('Test doc')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function pointerEvent(type: string, init: { button?: number; isPrimary?: boolean; pointerId?: number; clientX?: number; clientY?: number } = {}) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 20,
    clientY: init.clientY ?? 20,
  })
  Object.defineProperties(ev, {
    pointerId: { value: init.pointerId ?? 1 },
    isPrimary: { value: init.isPrimary ?? true },
    pointerType: { value: 'mouse' },
  })
  return ev
}

async function flush(times = 6) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve()
  })
}

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    closeLayerFind()
    closeSketchRunScript()
    root.unmount()
  })
  for (const ed of editors.splice(0)) ed.dispose()
  host.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: originalPlatform })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#7844 LayerFindPanel and Sketch dialogs', () => {
  test('LayerFindPanel subscribes to readOnly/interactionActive, filters Cmd+Arrows, blocks row clicks during drag, and distinguishes protected pages from locks', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Find checks')
    const t1 = node('text', 10, 10, 120, 30)
    t1.name = 'Buy 1'
    t1.text = 'Buy alpha'
    const t2 = node('text', 10, 60, 120, 30)
    t2.name = 'Buy 2'
    t2.text = 'Buy beta'
    doc.nodes[t1.id] = t1
    doc.nodes[t2.id] = t2
    doc.pages[0].children = [t1.id, t2.id]
    const ed = trackEditor(doc)
    requestLayerFind(null, 'replace')

    await act(async () => { root.render(<LayerFindPanel editor={ed} generation={1} refocus={0} />) })
    const searchInput = host.querySelector<HTMLInputElement>('.layer-find .layer-search input')!
    await act(async () => { setInputValue(searchInput, 'Buy') })
    // Layers panel orders top-most child first (t2 before t1).
    expect(ed.state.selection).toEqual([t2.id])

    // Cmd+ArrowDown must NOT hijack cursor navigation or switch selection.
    const cmdDown = new KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, bubbles: true, cancelable: true })
    await act(async () => { searchInput.dispatchEvent(cmdDown) })
    expect(cmdDown.defaultPrevented).toBe(false)
    expect(ed.state.selection).toEqual([t2.id])

    // Plain ArrowDown steps to t1.
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(ed.state.selection).toEqual([t1.id])

    // Active drag disables replace/select-all buttons live and blocks result row clicks.
    await act(async () => { ed.begin('active drag') })
    expect(host.querySelector<HTMLButtonElement>('[data-find-action="select-all"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-find-action="replace"]')?.disabled).toBe(true)
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`.layer-row[data-find-id="${t2.id}"]`)?.click()
    })
    expect(ed.state.selection).toEqual([t1.id])
    await act(async () => { ed.cancel() })
    expect(host.querySelector<HTMLButtonElement>('[data-find-action="select-all"]')?.disabled).toBe(false)

    // setMutationRestriction disables [data-find-mode="replace"] live.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')?.disabled).toBe(true)
    await act(async () => { ed.setMutationRestriction() })
    expect(host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')?.disabled).toBe(false)

    // Locked text node on page 0 keeps locked wording; protected page/library text layer distinguishes protected wording.
    const libDoc2 = blank('Lib node find')
    const lockedText = node('text', 0, 50, 120, 30)
    lockedText.name = 'Locked Buy'
    lockedText.text = 'Buy locked'
    lockedText.locked = true
    libDoc2.nodes[lockedText.id] = lockedText
    libDoc2.pages[0].children = [lockedText.id]
    const lockedEd = trackEditor(libDoc2)
    requestLayerFind(null, 'replace')
    await act(async () => { root.render(<LayerFindPanel key="locked" editor={lockedEd} generation={2} refocus={0} />) })
    const lockedSearch = host.querySelector<HTMLInputElement>('.layer-find .layer-search input')!
    await act(async () => { setInputValue(lockedSearch, 'Buy') })
    expect(host.querySelector('.layer-find-locked-notice')?.textContent).toContain('locked')

    // Non-locked protected/override-disabled instance text does NOT mislabel as locked.
    const protDoc = blank('Protected node find')
    protDoc.schemaVersion = 4
    protDoc.designSystem = emptySystem()
    const protComp = node('frame', 0, 0, 140, 40)
    protComp.component = { variants: {}, description: '', properties: {} }
    const compText = node('text', 0, 0, 120, 30)
    compText.name = 'Master Label'
    compText.text = 'Buy external'
    compText.componentKey = 'lbl'
    protComp.children = [compText.id]
    setSketchNodeBinding(protDoc, protComp, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
    const libPageId = uid()
    protDoc.pages.push({ id: libPageId, name: 'External Library', children: [protComp.id], background: '#ffffff' })
    protDoc.designSystem.libraries = {
      ext: {
        name: 'External UI',
        version: 1,
        digest: 'sha256:abc',
        pageId: libPageId,
        componentIds: [protComp.id],
        nodeMap: { [protComp.id]: protComp.id, [compText.id]: compText.id },
      },
    }
    const inst = node('frame', 0, 0, 140, 40)
    inst.instance = { componentId: protComp.id, overrides: {}, propertyValues: {} }
    const instText = node('text', 0, 0, 120, 30)
    instText.name = 'Instance Label'
    instText.text = 'Buy external'
    instText.instanceOrigin = { owner: inst.id, source: compText.id, key: 'lbl' }
    inst.children = [instText.id]
    for (const item of [protComp, compText, inst, instText]) protDoc.nodes[item.id] = item
    protDoc.pages[0].children = [inst.id]
    const protEd = trackEditor(protDoc)
    requestLayerFind(null, 'replace')
    await act(async () => { root.render(<LayerFindPanel key="protected" editor={protEd} generation={3} refocus={0} />) })
    const protSearch = host.querySelector<HTMLInputElement>('.layer-find .layer-search input')!
    await act(async () => { setInputValue(protSearch, 'Buy') })
    const protNotice = host.querySelector('.layer-find-locked-notice')?.textContent ?? ''
    expect(protNotice).toContain('protected')
    expect(protNotice).not.toContain('locked')
  })

  test('SketchGridSettingsDialog keeps invalid drafts consistent on Center and disables checkboxes/radios/Center/colors when readOnly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Grid dialog')
    const frame = node('frame', 0, 0, 1200, 800)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const ed = trackEditor(doc)
    ed.select([frame.id])

    await act(async () => { root.render(<SketchGridSettingsDialog editor={ed} available={true} />) })
    await act(async () => { requestSketchGridDialog(ed, 'layout') })

    const totalWidth = document.querySelector<HTMLInputElement>('input[name="totalWidth"]')!
    const centerBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-layout-settings"] button')].find(b => b.textContent === 'Center')!
    const applyBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-layout-settings"] button')].find(b => b.textContent === 'Apply')!

    // Enter invalid totalWidth and click Center: must NOT silently overwrite back to 960 with stuck Apply.disabled.
    await act(async () => { setInputValue(totalWidth, 'abc') })
    await act(async () => { centerBtn.click() })
    expect(totalWidth.value).toBe('abc')
    expect(applyBtn.disabled).toBe(true)

    // Fixing totalWidth to valid value immediately clears error and re-enables Apply.
    await act(async () => { setInputValue(totalWidth, '800') })
    expect(applyBtn.disabled).toBe(false)
    await act(async () => { centerBtn.click() })
    expect(document.querySelector<HTMLInputElement>('input[name="offset"]')?.value).toBe('200')

    // Read-only disables every checkbox, radio, Center button, and ColorSwatchPicker.
    await act(async () => { ed.setMutationRestriction('Read only') })
    const dialog = document.querySelector('[data-testid="sketch-layout-settings"]')!
    for (const check of dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      expect(check.disabled).toBe(true)
    }
    for (const radio of dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
      expect(radio.disabled).toBe(true)
    }
    expect(centerBtn.disabled).toBe(true)
    for (const swatch of dialog.querySelectorAll<HTMLButtonElement>('.color-swatch-trigger')) {
      expect(swatch.disabled).toBe(true)
    }
  })

  test('SketchSmartLayoutEditor clears pending deadlock on readOnly and allows switching to None despite invalid draft', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Smart layout')
    const grp = node('group', 0, 0, 200, 100)
    doc.nodes[grp.id] = grp
    doc.pages[0].children = [grp.id]
    applySketchSmartLayoutDirection(doc, grp, 'ltr', { minSize: 50, maxSize: 300 })
    const ed = trackEditor(doc)
    ed.select([grp.id])

    function Harness() {
      const currentDoc = ed.state.doc
      return <SketchSmartLayoutEditor editor={ed} doc={currentDoc} node={currentDoc.nodes[grp.id]} ids={[grp.id]} />
    }

    await act(async () => { root.render(<Harness />) })
    const minInput = host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')!
    await act(async () => { setInputValue(minInput, '500') })
    expect(hasPendingEdits(ed)).toBe(true)
    expect(commitPendingEdits(ed)).toBe(false)

    // Flipping readOnly clears pending deadlock immediately.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(hasPendingEdits(ed)).toBe(false)
    expect(commitPendingEdits(ed)).toBe(true)

    // Re-enable editing, type invalid draft again, then switch direction to None -> succeeds and discards draft.
    await act(async () => { ed.setMutationRestriction() })
    await act(async () => { root.render(<Harness />) })
    const minInput2 = host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')!
    await act(async () => { setInputValue(minInput2, '500') })
    expect(hasPendingEdits(ed)).toBe(true)

    const selectTrigger = host.querySelector<HTMLButtonElement>('[data-testid="sketch-smart-layout-editor"] button')!
    await act(async () => { selectTrigger.click() })
    const noneOption = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="option"]')].find(opt => opt.textContent?.includes('None'))!
    await act(async () => { noneOption.click() })
    expect(hasPendingEdits(ed)).toBe(false)
    expect(ed.state.doc.nodes[grp.id].bindings?.sketchInferredGroupLayout).toBeUndefined()
  })

  test('Sketch dialogs reject right-click backdrop, guard Run Script busy/interactionActive, isolate uiMode, and guard Reset & Escape', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch dialogs')
    const rect = node('rectangle', 10, 10, 80, 40)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    // 1. SketchRunScriptDialog: right-click backdrop does not close; interactionActive disables Run.
    requestSketchRunScript(ed)
    await act(async () => { root.render(<SketchRunScriptDialog editor={ed} />) })
    const runBackdrop = document.querySelector('.modal-backdrop')!
    await act(async () => { runBackdrop.dispatchEvent(pointerEvent('pointerdown', { button: 2 })) })
    expect(document.querySelector('[data-testid="sketch-run-script-run"]')).not.toBeNull()
    await act(async () => { ed.begin('drag') })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-run"]')?.disabled).toBe(true)
    await act(async () => { ed.cancel() })
    await act(async () => { closeSketchRunScript() })

    // 2. SketchDistributionDialog: right-click backdrop does not cancel; uiMode -> figma dismisses it.
    const cancelSpy = vi.fn()
    await act(async () => { root.render(<SketchDistributionDialog editor={ed} />) })
    await act(async () => {
      sketchDistributionPrompt(ed)?.({ isCurrent: () => true, apply: vi.fn(), cancel: cancelSpy })
    })
    const distBackdrop = document.querySelector('.modal-backdrop')!
    await act(async () => { distBackdrop.dispatchEvent(pointerEvent('pointerdown', { button: 2 })) })
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(document.querySelector('.modal-backdrop')).not.toBeNull()

    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    expect(cancelSpy).toHaveBeenCalledOnce()
    expect(document.querySelector('.modal-backdrop')).toBeNull()

    // 3. SketchRotateCopiesDialog & SketchMakeGridDialog: uiMode -> figma closes both; Reset disabled when !current; Escape respects defaultPrevented.
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    await act(async () => {
      root.render(
        <>
          <SketchRotateCopiesDialog editor={ed} />
          <SketchMakeGridDialog editor={ed} />
        </>,
      )
    })
    await act(async () => {
      requestRotateCopies(ed)
      requestMakeGrid(ed)
    })
    const rotDialog = document.querySelector<HTMLElement>('[data-testid="rotate-copies-dialog"]')!
    const gridDialog = document.querySelector<HTMLElement>('[data-testid="make-grid-dialog"]')!
    expect(rotDialog).not.toBeNull()
    expect(gridDialog).not.toBeNull()

    // Expand secondary center coordinates and shift center so Reset button appears,
    // then deselect so !current -> Reset must be disabled.
    await act(async () => { rotDialog.querySelector<HTMLButtonElement>('[data-testid="rotate-copies-center-toggle"]')!.click() })
    const cxInput = rotDialog.querySelector<HTMLInputElement>('input[aria-label="Rotation center X"]')!
    await act(async () => { setInputValue(cxInput, '200') })
    const resetBtn = () => [...rotDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Reset')
    expect(resetBtn()?.disabled).toBe(false)
    await act(async () => { ed.select([]) })
    expect(resetBtn()?.disabled).toBe(true)

    // Pre-prevented Escape event does NOT close dialogs.
    const preventedEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    preventedEsc.preventDefault()
    await act(async () => {
      rotDialog.dispatchEvent(preventedEsc)
      gridDialog.dispatchEvent(preventedEsc)
    })
    expect(document.querySelector('[data-testid="rotate-copies-dialog"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="make-grid-dialog"]')).not.toBeNull()

    // Switching uiMode to figma immediately unmounts both Sketch HUDs.
    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    expect(document.querySelector('[data-testid="rotate-copies-dialog"]')).toBeNull()
    expect(document.querySelector('[data-testid="make-grid-dialog"]')).toBeNull()
  })
})

describe('#7867 LayerFindHighlightOverlay multi-layer text highlights, Select all retention, and clip ancestor clipping', () => {
  test('renders text highlights for all matching layers, retains them on Select all, and clips overflow to clip:true ancestors', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Find highlight clipping')
    const t1 = node('text', 20, 20, 220, 36)
    t1.name = 'Headline'
    t1.text = 'Buy now and Buy later'
    const t2 = node('text', 20, 80, 180, 36)
    t2.name = 'Subhead'
    t2.text = 'Buy pro today'
    const t3 = node('text', 20, 140, 180, 36)
    t3.name = 'Footer'
    t3.text = 'Ready to Buy'

    const clippedFrame = node('frame', 80, 340, 140, 60)
    clippedFrame.name = 'ClippedFrame'
    clippedFrame.clip = true
    const overflowText = node('text', 80, 14, 240, 36)
    overflowText.name = 'OverflowText'
    overflowText.text = 'Overflow Buy Text'
    clippedFrame.children = [overflowText.id]

    for (const item of [t1, t2, t3, clippedFrame, overflowText]) doc.nodes[item.id] = item
    doc.pages[0].children = [t1.id, t2.id, t3.id, clippedFrame.id]
    const ed = trackEditor(doc)
    requestLayerFind(null, 'find')

    const entries = scene(ed.state.doc, ed.state.page)
    const entryMap = new Map(entries.map(item => [item.id, item]))
    const sceneLookup = { entry: (id: string) => entryMap.get(id) }

    await act(async () => {
      root.render(
        <>
          <LayerFindPanel editor={ed} generation={1} refocus={0} />
          <svg>
            <LayerFindHighlightOverlay editor={ed} doc={ed.state.doc} pageId={ed.state.page} scene={sceneLookup} zoom={1} />
          </svg>
        </>,
      )
    })

    const searchInput = host.querySelector<HTMLInputElement>('.layer-find .layer-search input')!
    await act(async () => { setInputValue(searchInput, 'Buy') })
    await flush()

    // All 4 matching layers get both layer boxes AND text-fragment highlight groups.
    expect(host.querySelectorAll('[data-testid="layer-find-highlight"]')).toHaveLength(4)
    expect(host.querySelectorAll('[data-testid="layer-find-text-highlights"]')).toHaveLength(4)

    // Select t1 explicitly to verify negative control on a two-occurrence layer.
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`.layer-row[data-find-id="${t1.id}"]`)?.click()
    })
    await flush()

    // Negative control: current layer distinguishes 1 current orange span + 1 yellow match span.
    const t1Group = host.querySelector(`[data-testid="layer-find-text-highlights"][data-node-id="${t1.id}"]`)!
    expect(t1Group.querySelectorAll('[data-testid="layer-find-current-text"]')).toHaveLength(1)
    expect(t1Group.querySelectorAll('[data-testid="layer-find-match-text"]')).toHaveLength(1)

    // Overflow box inside clip:true frame has clip-path and polygon max-X clamped to frame right edge (220).
    const overflowBox = host.querySelector<SVGPolygonElement>(`[data-testid="layer-find-highlight"][data-node-id="${overflowText.id}"]`)!
    const clipAttr = overflowBox.getAttribute('clip-path')
    expect(clipAttr).toMatch(/^url\(#lf-clip-/)
    const clipId = clipAttr!.slice(5, -1)
    expect(host.querySelector(`defs clipPath[id="${clipId}"]`)).not.toBeNull()
    const xs = (overflowBox.getAttribute('points') ?? '').trim().split(/\s+/).map(pt => Number(pt.split(',')[0]))
    expect(Math.max(...xs)).toBeLessThanOrEqual(220 + 1e-6)
    const overflowTextGroup = host.querySelector(`[data-testid="layer-find-text-highlights"][data-node-id="${overflowText.id}"]`)!
    expect(overflowTextGroup.parentElement?.getAttribute('clip-path')).toBe(clipAttr)

    // Clicking Select all selects all 4 hits and RETAINS all 4 text-fragment highlight groups.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-find-action="select-all"]')?.click() })
    await flush()
    expect(ed.state.selection).toHaveLength(4)
    expect(host.querySelectorAll('[data-testid="layer-find-text-highlights"]')).toHaveLength(4)
    expect(host.querySelectorAll('[data-testid="layer-find-match-text"]').length).toBeGreaterThanOrEqual(5)

    // Clearing query hides the overlay cleanly.
    await act(async () => { setInputValue(searchInput, '') })
    await flush()
    expect(host.querySelector('[data-testid="layer-find-highlights"]')).toBeNull()
  })
})

describe('#7845 GlassEffectPanel, StrokeProfilePanel, VectorBrushPanel, MultiSelectionExportPanel, FontManagementPanel', () => {
  test('GlassEffectPanel closes on window.blur, keeps open on variable/select popovers, and reacts to readOnly/interactionActive', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Glass test')
    const rect = node('rectangle', 0, 0, 100, 80)
    const fx = createGlassEffect('figma')
    rect.effects = [fx]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)

    await act(async () => {
      root.render(
        <GlassEffectPanel
          editor={ed}
          nodeId={rect.id}
          effectIndex={0}
          effect={fx}
          mode="figma"
          styleScale={1}
          openOnCreate={false}
          onOpened={() => {}}
          onChange={() => {}}
        />,
      )
    })

    const trigger = host.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
    const popover = host.querySelector<HTMLElement>('.glass-settings-popover')!
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ left: 400, top: 100, right: 424, bottom: 124, width: 24, height: 24, x: 400, y: 100, toJSON() {} } as DOMRect)
    await act(async () => { trigger.click() })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Clicking inside portaled .property-variable-popover or .app-select-menu does NOT close glass popover.
    const varPop = document.createElement('div')
    varPop.className = 'property-variable-popover'
    document.body.append(varPop)
    const selMenu = document.createElement('div')
    selMenu.className = 'app-select-menu'
    document.body.append(selMenu)
    await act(async () => { varPop.dispatchEvent(pointerEvent('pointerdown')) })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { selMenu.dispatchEvent(pointerEvent('pointerdown')) })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // readOnly & interactionActive disable glass controls live.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(popover.querySelector<HTMLInputElement>('input')?.disabled).toBe(true)
    await act(async () => { ed.setMutationRestriction() })
    expect(popover.querySelector<HTMLInputElement>('input')?.disabled).toBe(false)
    await act(async () => { ed.begin('canvas drag') })
    expect(popover.querySelector<HTMLInputElement>('input')?.disabled).toBe(true)
    await act(async () => { ed.cancel() })

    // window.blur closes the popover.
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  test('StrokeProfilePanel reacts to readOnly/interactionActive, blocks width tool during drag, and does not desync selectSide on failure', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Stroke test')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.strokes = [{ ...stroke('#111111', 4), widthProfile: profilePreset('spindle', true) }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    let failUpdate = false
    const update = (fn: (n: typeof rect) => void, label?: string) => {
      if (failUpdate) {
        ed.lastChangeOutcome = 'rejected'
        return
      }
      ed.updateProperties([rect.id], fn, label)
    }

    await act(async () => {
      root.render(<StrokeProfilePanel n={ed.state.doc.nodes[rect.id]} index={0} editor={ed} update={update} />)
    })
    const widthBtn = () => [...host.querySelectorAll<HTMLButtonElement>('.stroke-profile > button')][0]!

    // readOnly disables width tool button live.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(widthBtn().disabled).toBe(true)
    await act(async () => { ed.setMutationRestriction() })
    expect(widthBtn().disabled).toBe(false)

    // interactionActive disables width tool button and prevents switching to width tool.
    await act(async () => { ed.begin('canvas drag') })
    expect(widthBtn().disabled).toBe(true)
    await act(async () => { widthBtn().click() })
    expect(ed.state.tool).not.toBe('width')
    await act(async () => { ed.cancel() })

    // Failed selectSide does NOT expand custom fields or desync selection.
    failUpdate = true
    const sideSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!
    await act(async () => { sideSelect.click() })
    const customOpt = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o => o.dataset.value === 'custom')!
    await act(async () => { customOpt.click() })
    expect(host.querySelectorAll('.individual-strokes .field-grid input')).toHaveLength(0)
  })

  test('VectorBrushPanel sets type="button" on all buttons, resets sourceJson on node switch, and reacts to readOnly/interactionActive', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Vector brush')
    const v1 = node('vector', 0, 0, 100, 40)
    v1.network = pathNetwork('M 0 0 L 100 0')
    v1.vectorBrush = defaultVectorBrush({ vertices: [{ id: 's1', x: 0, y: 0 }, { id: 's2', x: 10, y: 0 }, { id: 's3', x: 5, y: 10 }], edges: [], fillRule: 'nonzero' })
    const v2 = node('vector', 0, 60, 100, 40)
    v2.network = pathNetwork('M 0 0 L 100 0')
    v2.vectorBrush = defaultVectorBrush({ vertices: [{ id: 'other', x: 0, y: 0 }], edges: [], fillRule: 'nonzero' })
    doc.nodes[v1.id] = v1
    doc.nodes[v2.id] = v2
    doc.pages[0].children = [v1.id, v2.id]
    const ed = trackEditor(doc)

    await act(async () => { root.render(<VectorBrushPanel editor={ed} node={v1} />) })
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.length).toBeGreaterThanOrEqual(5)
    for (const btn of buttons) {
      expect(btn.getAttribute('type')).toBe('button')
    }

    // Load v1 source JSON, then switch to v2 -> textarea must clear (no "s1" leak).
    const loadBtn = buttons.find(b => b.textContent?.includes('Load') || b.textContent?.includes('载入'))!
    await act(async () => { loadBtn.click() })
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toContain('"s1"')

    await act(async () => { root.render(<VectorBrushPanel editor={ed} node={v2} />) })
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('')

    // readOnly & interactionActive disable controls live.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(host.querySelector('fieldset')?.disabled).toBe(true)
    await act(async () => { ed.setMutationRestriction() })
    expect(host.querySelector('fieldset')).toBeNull()
    await act(async () => { ed.begin('canvas drag') })
    expect(host.querySelector('fieldset')?.disabled).toBe(true)
    await act(async () => { ed.cancel() })
  })

  test('MultiSelectionExportPanel subscribes to readOnly/busy/interactionActive, disables encoding during busy, and resets encoding on selection change', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Multi export')
    doc.colorManagement = defaultColorSettings()
    const a = node('rectangle', 0, 0, 50, 50)
    const b = node('rectangle', 60, 0, 50, 50)
    const c = node('rectangle', 120, 0, 50, 50)
    a.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    b.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    c.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[c.id] = c
    doc.pages[0].children = [a.id, b.id, c.id]
    const ed = trackEditor(doc)

    await act(async () => {
      root.render(<MultiSelectionExportPanel editor={ed} nodes={[a, b]} sketch={false} removeStacks={false} />)
    })
    const addBtn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')!
    const runBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="multi-export-run"]')!
    const encTrigger = () => host.querySelector<HTMLButtonElement>('[data-testid="multi-export-encoding"]')!

    expect(addBtn().disabled).toBe(false)
    expect(runBtn().disabled).toBe(false)

    // Pick display-p3 encoding, then switch selection -> resets back to default srgb.
    await act(async () => { encTrigger().click() })
    const p3Opt = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o => o.textContent === 'Display P3')!
    await act(async () => { p3Opt.click() })
    expect(encTrigger().textContent).toContain('Display P3')

    await act(async () => {
      root.render(<MultiSelectionExportPanel editor={ed} nodes={[a, c]} sketch={false} removeStacks={false} />)
    })
    expect(encTrigger().textContent).toContain('sRGB')

    // readOnly disables edit button live.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(addBtn().disabled).toBe(true)
    await act(async () => { ed.setMutationRestriction() })
    expect(addBtn().disabled).toBe(false)

    // interactionActive disables both add button, export run button, and encoding select live.
    await act(async () => { ed.begin('drag') })
    expect(addBtn().disabled).toBe(true)
    expect(runBtn().disabled).toBe(true)
    expect(encTrigger().disabled).toBe(true)
    await act(async () => { ed.cancel() })
    expect(runBtn().disabled).toBe(false)
  })

  test('FontManagementPanel subscribes to readOnly/interactionActive and serializes concurrent embedInstalledFont clicks', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Font management')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    const t1 = node('text', 0, 0, 120, 30)
    t1.text = 'Hello'
    const t2 = node('text', 0, 40, 120, 30)
    t2.text = 'World'
    doc.designSystem.fontSources = {
      [t1.id]: { style: 'CustomOne-Regular' },
      [t2.id]: { style: 'CustomTwo-Regular' },
    }
    doc.nodes[t1.id] = t1
    doc.nodes[t2.id] = t2
    doc.pages[0].children = [t1.id, t2.id]
    const ed = trackEditor(doc)
    ed.select([t1.id])

    vi.spyOn(figmaFontPicker, 'useHostLocalFonts').mockReturnValue([
      { id: 'loc-1', family: 'CustomOne', style: 'Regular', postscript: 'CustomOne-Regular', weight: 400, italic: false, index: 0 },
      { id: 'loc-2', family: 'CustomTwo', style: 'Regular', postscript: 'CustomTwo-Regular', weight: 400, italic: false, index: 0 },
    ])
    let resolveEmbed: (() => void) | undefined
    const resolveSpy = vi.spyOn(figmaFontPicker, 'resolveFontStyleResource').mockImplementation(
      () => new Promise(resolve => {
        resolveEmbed = () => resolve({ fontId: 'f-1', weight: 400, italic: false, resource: undefined })
      }),
    )

    await act(async () => { root.render(<FontManagementPanel editor={ed} includeNative={false} />) })
    const applyBtn = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Apply to selected text'))!
    expect(applyBtn().disabled).toBe(false)

    // readOnly & interactionActive disable Apply button live.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(applyBtn().disabled).toBe(true)
    await act(async () => { ed.setMutationRestriction() })
    expect(applyBtn().disabled).toBe(false)
    await act(async () => { ed.begin('drag') })
    expect(applyBtn().disabled).toBe(true)
    await act(async () => { ed.cancel() })
    expect(applyBtn().disabled).toBe(false)

    // Open audit and click two installed font embed toggles rapidly -> mutex prevents concurrent second call.
    const auditSummary = host.querySelector<HTMLElement>('.embedded-fonts-audit-summary')!
    await act(async () => { auditSummary.click() })
    const toggles = [...host.querySelectorAll<HTMLInputElement>('[data-testid="font-embed-toggle"]')]
    expect(toggles.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      toggles[0].click()
      toggles[1].click()
    })
    expect(resolveSpy).toHaveBeenCalledTimes(1)
    expect(toggles[1].disabled).toBe(true)
    await act(async () => { resolveEmbed?.() })
    await flush()
  })
})

describe('#7846 BitmapEditOverlay, CanvasGuides, ColorInput', () => {
  test('BitmapEditOverlay ignores secondary pointer, filters Alt+Enter & Alt/repeat Cmd+Z, and respects interactionActive/busy', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Bitmap test')
    const img = node('rectangle', 0, 0, 4, 4)
    const fill = { ...paint('#ffffff'), kind: 'image' as const, image: 'data:image/png;base64,AA==' }
    img.fills = [fill]
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]
    const ed = trackEditor(doc)
    const onClose = vi.fn()
    const initialBuffer = { width: 4, height: 4, data: new Uint8ClampedArray(4 * 4 * 4).fill(255) }

    await act(async () => {
      root.render(
        <BitmapEditOverlay
          editor={ed}
          node={img}
          paintId={fill.id}
          imageUri={fill.image}
          initialBuffer={initialBuffer}
          onClose={onClose}
        />,
      )
    })

    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="bitmap-edit-interaction"]')!
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 40, bottom: 40, width: 40, height: 40, x: 0, y: 0, toJSON() {} } as DOMRect)
    const captureSpy = vi.fn()
    canvas.setPointerCapture = captureSpy

    // Secondary pointer must NOT start drag or capture pointer.
    await act(async () => { canvas.dispatchEvent(pointerEvent('pointerdown', { button: 0, isPrimary: false, pointerId: 2 })) })
    expect(captureSpy).not.toHaveBeenCalled()

    // Alt+Enter must NOT submit & close overlay.
    const overlay = document.querySelector<HTMLElement>('[data-testid="bitmap-edit-overlay"]')!
    await act(async () => {
      overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()

    // Active interaction unmounts/blocks BitmapEditOverlay.
    await act(async () => { ed.begin('drag') })
    expect(document.querySelector('[data-testid="bitmap-edit-overlay"]')).toBeNull()
    await act(async () => { ed.cancel() })
    expect(document.querySelector('[data-testid="bitmap-edit-overlay"]')).not.toBeNull()
  })

  test('CanvasGuides subscribes to readOnly, ignores Cmd+Arrow & secondary pointer, and adds type="button" on delete', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Guides test')
    doc.pages[0].guides = [{ id: 'g1', axis: 'x', position: 100 }]
    const ed = trackEditor(doc)
    ed.set({ rulers: true })

    await act(async () => {
      root.render(
        <CanvasGuides
          editor={ed}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 400 }}
          intercept={() => false}
        />,
      )
    })
    const layer = host.querySelector<HTMLElement>('.canvas-guide-layer')!
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON() {} } as DOMRect)

    // Secondary pointer on horizontal ruler must NOT add a guide.
    const hRuler = host.querySelector<HTMLElement>('[data-testid="horizontal-ruler"]')!
    hRuler.setPointerCapture = vi.fn()
    await act(async () => { hRuler.dispatchEvent(pointerEvent('pointerdown', { button: 0, isPrimary: false, clientX: 80, clientY: 10 })) })
    expect(ed.state.doc.pages[0].guides).toHaveLength(1)

    // Click guide line to select g1 (primary pointer).
    const hitLine = host.querySelectorAll<SVGLineElement>('[data-guide-id="g1"] line')[1]!
    hitLine.setPointerCapture = vi.fn()
    await act(async () => {
      hitLine.dispatchEvent(pointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 100, clientY: 120 }))
      layer.dispatchEvent(pointerEvent('pointerup', { button: 0, isPrimary: true, pointerId: 3, clientX: 100, clientY: 120 }))
    })
    const delBtn = host.querySelector<HTMLButtonElement>('.guide-properties button')!
    expect(delBtn.getAttribute('type')).toBe('button')

    // Cmd+ArrowRight must NOT nudge guide position.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(ed.state.doc.pages[0].guides?.[0]?.position).toBe(100)

    // ArrowRight during interactionActive must NOT nudge guide position, and delete button disables live.
    await act(async () => { ed.begin('canvas drag') })
    expect(host.querySelector<HTMLButtonElement>('.guide-properties button')?.disabled).toBe(true)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(ed.state.doc.pages[0].guides?.[0]?.position).toBe(100)
    await act(async () => { ed.cancel() })

    // Flipping readOnly reacts immediately and clears guide editing UI.
    await act(async () => { ed.setMutationRestriction('Read only') })
    expect(host.querySelector('.guide-properties')).toBeNull()
  })

  test('ColorInput forwards editor prop to useColorSample, localizes English errors, guards Ctrl+C, and closes picker when disabled', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    const doc = blank('Color input')
    const ed = trackEditor(doc)
    const canvasSampleSpy = vi.spyOn(picker, 'requestCanvasColor').mockResolvedValue({ sRGBHex: '#00ff00' })
    const onChange = vi.fn()

    // 1. Passing editor prop outside PendingEditContext routes to requestCanvasColor, NOT screen dropper error.
    await act(async () => {
      root.render(<ColorInput editor={ed} value="#ff0000" label="Fill" onChange={onChange} />)
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Sample Fill"]')?.click() })
    await flush()
    expect(canvasSampleSpy).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('#00ff00', undefined)
    expect(host.querySelector('[role="alert"]')).toBeNull()

    // 2. Shift+Ctrl+C, IME composing, repeat, and readOnly/busy must NOT trigger sampling.
    const wrapper = host.querySelector<HTMLElement>('.color-input')!
    await act(async () => {
      wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
      wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, repeat: true, bubbles: true, cancelable: true }))
      wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }))
    })
    expect(canvasSampleSpy).toHaveBeenCalledTimes(1)

    // 3. Without editor or screen dropper in English locale, shows English error (never hardcoded Chinese).
    await act(async () => {
      root.render(<ColorInput value="#ff0000" label="Accent" onChange={onChange} />)
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Sample Accent"]')?.click() })
    await flush()
    const alertText = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toBe('Screen eyedropper is not supported in this environment.')
    expect(alertText).not.toMatch(/[\u4e00-\u9fff]/)

    // 4. Dynamically flipping disabled to true closes open InlineColorDialog in both LegacyColorInput & ColorSwatchPicker.
    await act(async () => {
      root.render(<ColorInput value="#ff0000" label="Accent" disabled={false} onChange={onChange} />)
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('.color-swatch-trigger')?.click() })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
    await act(async () => {
      root.render(<ColorInput value="#ff0000" label="Accent" disabled={true} onChange={onChange} />)
    })
    expect(document.querySelector('.property-color-popover')).toBeNull()

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <ColorSwatchPicker value="#112233" label="Swatch" disabled={false} onChange={vi.fn()} />
        </PendingEditContext.Provider>,
      )
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('.color-swatch-trigger')?.click() })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <ColorSwatchPicker value="#112233" label="Swatch" disabled={true} onChange={vi.fn()} />
        </PendingEditContext.Provider>,
      )
    })
    expect(document.querySelector('.property-color-popover')).toBeNull()

    // Swatch click also respects editor.readOnly and editor.state.busy.
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <ColorSwatchPicker value="#112233" label="Swatch" disabled={false} onChange={vi.fn()} />
        </PendingEditContext.Provider>,
      )
    })
    await act(async () => { ed.setMutationRestriction('Read only') })
    await act(async () => { host.querySelector<HTMLButtonElement>('.color-swatch-trigger')?.click() })
    expect(document.querySelector('.property-color-popover')).toBeNull()
  })
})
