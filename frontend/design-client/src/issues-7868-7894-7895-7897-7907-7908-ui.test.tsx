// @vitest-environment jsdom
// Real React/DOM + Editor/WASM regression tests for #7868, #7894, #7895, #7897, #7907, #7908.
// jsdom is not evidence of real-GPU Electron rendering.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, defaultLayoutGrid, defaultSizing, node, paint } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import {
  ASSET_PREVIEW_CACHE_LIMIT,
  assetPreviewKey,
  clearAssetPreviewCache,
  rememberAssetPreview,
  retainAssetPreview,
  stylePreviewKey,
} from './SketchAssetPreview'
import { writeSharedStyleContext } from './sketch-shared-context'
import { defaultSketchFade, writeSharedStyleFade } from './sketch-shared-fade'
import { styleSpecimen } from './sketch-shared-style'
import {
  hasUprightFrameAppearanceMirror,
  mirrorAutoLayoutNode,
  mirrorUprightFrameAppearance,
} from './figma-flip'
import { SketchFrameTemplates, SketchTemplateBrowser } from './SketchTemplateBrowser'
import { findSketchTemplatePreviewFrame, sketchTemplatePreview } from './sketch-template-preview'
import { querySelection } from './selection-queries'
import { SketchCornerControls } from './SketchCornerControls'
import { MultiSelectionCornerControls } from './MultiSelectionShapeControls'
import { SketchFadeSection } from './SketchFadeSection'
import { propertyUnitReader } from './property-units'
import { ShapeBuilderDialog } from './ShapeBuilderDialog'
import { MemoryUsageDialog } from './MemoryUsageDialog'
import { BatchRenameDialog } from './BatchRenameDialog'
import { closeBatchRename } from './batch-rename-session'
import { dispatchEditorCommand } from './editor-commands'
import { workspaceLayoutHosts } from './WorkspaceLayoutHosts'
import { AppMenuBar } from './AppMenuBar'
import { MenuSelect } from './MenuSelect'
import { EffectsAddMenu } from './EffectsAddMenu'
import { EditableContextMenuHost } from './EditableContextMenuHost'
import { DraftInput } from './DraftInput'
import { ActionContextMenu } from './ActionContextMenu'
import { LockedSelectionChrome } from './CanvasChromePrimitives'
import { ImportNotice, importWarningText } from './ImportNotice'
import { useSourceOpening } from './source-opening-preview'
import { SharedTooltipHost } from './shared-tooltip'
import { AngleDial } from './AngleDial'
import { DraftSlider } from './NumericDraftControl'
import { AppSelect } from './AppSelect'
import { AppSuggestionInput } from './AppSuggestionInput'
import { VariablePicker } from './VariablePicker'
import { MixedNumberField } from './MixedNumberField'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { NewFromTemplateDialog } from './NewFromTemplateDialog'
import { FramePresetPanel } from './FramePresetPanel'
import { NudgeSettings } from './NudgeSettings'
import { nudgePreference } from './nudge-preference'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

function trackEditor(editor: Editor) {
  editors.push(editor)
  return editor
}

function keyDown(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

function pointerEvent(target: EventTarget, type: string, init: MouseEventInit & { pointerId?: number; isPrimary?: boolean } = {}) {
  const { pointerId, isPrimary, ...mouseInit } = init
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...mouseInit })
  if (pointerId !== undefined) Object.defineProperty(event, 'pointerId', { value: pointerId, configurable: true })
  if (isPrimary !== undefined) Object.defineProperty(event, 'isPrimary', { value: isPrimary, configurable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}

function setInputValue(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset()
  nudgePreference.reset()
  clearAssetPreviewCache()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of editors.splice(0)) {
    closeBatchRename(editor)
    editor.dispose()
  }
  closeShortcutReference(false)
  clearAssetPreviewCache()
  interfacePreference.reset()
  nudgePreference.reset()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#7868 SketchAssetPreview cache keys and reference-counted LRU', () => {
  test('assetPreviewKey invalidates on descendant edits, nested component edits, and paint sourceNodeId edits while ignoring unrelated siblings', () => {
    const doc = blank('Symbol preview 7868')
    const sym = node('frame', 0, 0, 140, 44)
    sym.name = 'Button / Primary'
    sym.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 140, 44)
    bg.name = 'Background'
    bg.fills = [paint('#2563eb')]
    const label = node('text', 12, 10, 116, 24)
    label.name = 'Label'
    label.text = 'Submit'
    sym.children = [bg.id, label.id]

    const nestedSource = node('frame', 200, 0, 24, 24)
    nestedSource.component = { variants: {}, properties: {} }
    const iconShape = node('rectangle', 2, 2, 20, 20)
    iconShape.fills = [paint('#111111')]
    nestedSource.children = [iconShape.id]

    const nestedInst = node('frame', 4, 4, 24, 24)
    nestedInst.instance = { componentId: nestedSource.id, overrides: {}, propertyValues: {} }
    sym.children.push(nestedInst.id)

    const patternTile = node('rectangle', 300, 0, 16, 16)
    patternTile.fills = [paint('#00aa00')]
    const patFill = paint('#000000')
    patFill.kind = 'pattern'
    patFill.sourceNodeId = patternTile.id
    bg.fills.push(patFill)

    const unrelated = node('rectangle', 500, 0, 40, 40)
    doc.nodes = {
      [sym.id]: sym,
      [bg.id]: bg,
      [label.id]: label,
      [nestedSource.id]: nestedSource,
      [iconShape.id]: iconShape,
      [nestedInst.id]: nestedInst,
      [patternTile.id]: patternTile,
      [unrelated.id]: unrelated,
    }
    doc.pages[0].children = [sym.id, nestedSource.id, patternTile.id, unrelated.id]

    const editor = trackEditor(new Editor(doc))
    const beforeDoc = editor.state.doc
    const beforeKey = assetPreviewKey(beforeDoc, sym.id)

    // Unrelated sibling edit keeps key identical.
    editor.change('edit unrelated', draft => {
      draft.nodes[unrelated.id].fills = [paint('#999999')]
    })
    expect(assetPreviewKey(editor.state.doc, sym.id)).toBe(beforeKey)

    // Descendant edit preserves parent reference (CoW) yet invalidates assetPreviewKey.
    const preChildDoc = editor.state.doc
    editor.change('r99-s3-edit-child', draft => {
      draft.nodes[bg.id].fills[0].color = '#ef4444'
      draft.nodes[label.id].text = 'Delete'
    })
    expect(editor.state.doc.nodes[sym.id]).toBe(preChildDoc.nodes[sym.id])
    const afterChildKey = assetPreviewKey(editor.state.doc, sym.id)
    expect(afterChildKey).not.toBe(beforeKey)

    // Nested component child edit invalidates symbol preview key.
    editor.change('edit nested icon', draft => {
      draft.nodes[iconShape.id].fills = [paint('#ffffff')]
    })
    const afterNestedKey = assetPreviewKey(editor.state.doc, sym.id)
    expect(afterNestedKey).not.toBe(afterChildKey)

    // Pattern sourceNodeId target edit invalidates symbol preview key.
    editor.change('edit pattern tile', draft => {
      draft.nodes[patternTile.id].fills = [paint('#ff00ff')]
    })
    expect(assetPreviewKey(editor.state.doc, sym.id)).not.toBe(afterNestedKey)
  })

  test('stylePreviewKey invalidates on sharedStyleContext, sharedStyleFades, sketchSourceFonts, and bound variables/modes', () => {
    const doc = blank('Style preview 7868')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.variables.v1 = { name: 'Accent', collection: 'c1', kind: 'color', values: { Light: '#112233', Dark: '#445566' } }
    doc.designSystem.activeModes = { c1: 'Light' }
    doc.designSystem.styles.s1 = {
      name: 'Surface',
      kind: 'paint',
      value: [paint('#2563eb')],
      bindings: { 'fills.0.color': 'v1' },
    }
    const editor = trackEditor(new Editor(doc))

    const k0 = stylePreviewKey(editor.state.doc, 's1')
    editor.change('context', draft => {
      writeSharedStyleContext(draft, 's1', { opacity: 0.35, blend: 'multiply' })
    })
    const specimenCtx = styleSpecimen(editor.state.doc, 's1')
    expect(specimenCtx.doc.nodes[specimenCtx.id].opacity).toBeCloseTo(0.35)
    expect(specimenCtx.doc.nodes[specimenCtx.id].blend).toBe('multiply')
    const k1 = stylePreviewKey(editor.state.doc, 's1')
    expect(k1).not.toBe(k0)

    editor.change('fade', draft => {
      writeSharedStyleFade(draft, 's1', defaultSketchFade())
    })
    const specimenFade = styleSpecimen(editor.state.doc, 's1')
    expect(specimenFade.doc.nodes[specimenFade.id].sketchFade?.enabled).toBe(true)
    const k2 = stylePreviewKey(editor.state.doc, 's1')
    expect(k2).not.toBe(k1)

    editor.change('source fonts', draft => {
      const containers = (draft.designSystem!.sketchContainers ??= {}) as Record<string, unknown>
      containers.sketchSourceFonts = { s1: 'SFPro-Bold' }
    })
    const k3 = stylePreviewKey(editor.state.doc, 's1')
    expect(k3).not.toBe(k2)

    editor.change('active mode', draft => {
      draft.designSystem!.activeModes = { c1: 'Dark' }
    })
    expect(stylePreviewKey(editor.state.doc, 's1')).not.toBe(k3)
  })

  test('retained preview entries are not revoked during >64 LRU eviction until released', () => {
    let seq = 0
    const revoked: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:r99-thumb-${++seq}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(url) })

    const blob = new Blob(['x'])
    const firstUrl = rememberAssetPreview('item-0', blob)
    expect(firstUrl).toBe('blob:r99-thumb-1')
    const held: Array<{ url: string; release: () => void }> = []
    held.push(retainAssetPreview('item-0')!)

    // Retain all 65 entries to force eviction of a retained entry.
    for (let i = 1; i <= ASSET_PREVIEW_CACHE_LIMIT; i++) {
      rememberAssetPreview(`item-${i}`, blob)
      held.push(retainAssetPreview(`item-${i}`)!)
    }
    expect(revoked).toEqual([])

    // Releasing the evicted first entry revokes its URL once; second release is a no-op.
    held[0].release()
    expect(revoked).toEqual(['blob:r99-thumb-1'])
    held[0].release()
    expect(revoked).toEqual(['blob:r99-thumb-1'])

    for (let i = 1; i < held.length; i++) held[i].release()
  })
})

describe('#7894 flip, templates, selection-queries, corners, and Sketch fade', () => {
  test('figma-flip skips absolute child alignSelf on cross-axis flip and ignores dormant transform on solid paints', () => {
    const doc = blank('Flip 7894')
    const frame = node('frame', 0, 0, 200, 100)
    frame.layout = {
      mode: 'horizontal',
      gap: 8,
      lineGap: 0,
      padding: [0, 0, 0, 0],
      align: 'start',
      justify: 'start',
      wrap: false,
      columns: 2,
      fillRows: false,
    }
    const flowChild = node('rectangle', 0, 0, 40, 40)
    flowChild.sizing = { ...defaultSizing(), alignSelf: 'start', absolute: false }
    const absChild = node('rectangle', 10, 10, 40, 40)
    absChild.sizing = { ...defaultSizing(), alignSelf: 'start', absolute: true }
    frame.children = [flowChild.id, absChild.id]
    doc.nodes = { [frame.id]: frame, [flowChild.id]: flowChild, [absChild.id]: absChild }
    doc.pages[0].children = [frame.id]

    expect(mirrorAutoLayoutNode(frame, 'vertical', doc)).toBe(true)
    expect(flowChild.sizing.alignSelf).toBe('end')
    expect(absChild.sizing.alignSelf).toBe('start')

    const solidWithDormantTransform = node('frame', 0, 0, 100, 100)
    solidWithDormantTransform.fills = [{ ...paint('#223344'), transform: [1, 0, 0, 1, 0, 0] }]
    expect(hasUprightFrameAppearanceMirror(solidWithDormantTransform, 'horizontal')).toBe(false)
    expect(mirrorUprightFrameAppearance(solidWithDormantTransform, 'horizontal')).toBe(false)
    expect(solidWithDormantTransform.fills[0].transform).toEqual([1, 0, 0, 1, 0, 0])
  })

  test('SketchFrameTemplates reacts to dynamic readOnly and ignores modified/IME ArrowDown; hidden Previews container is skipped and fallback uses top visible fill', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Templates 7894')
    const tpl = node('frame', 0, 0, 320, 200)
    tpl.name = 'Card Template'
    tpl.sketchTemplate = true
    const hiddenPreviews = node('group', 0, 0, 320, 200)
    hiddenPreviews.name = 'Previews'
    hiddenPreviews.visible = false
    const hiddenChildPreview = node('frame', 0, 0, 320, 200)
    hiddenChildPreview.name = 'Card Template'
    hiddenChildPreview.visible = true
    hiddenPreviews.children = [hiddenChildPreview.id]
    doc.nodes = { [tpl.id]: tpl, [hiddenPreviews.id]: hiddenPreviews, [hiddenChildPreview.id]: hiddenChildPreview }
    doc.pages[0].children = [tpl.id, hiddenPreviews.id]

    expect(findSketchTemplatePreviewFrame(doc, tpl)).toBeUndefined()

    // Visible preview frame with stacked fills -> fallback preview uses topmost visible fill.
    hiddenPreviews.visible = true
    hiddenChildPreview.fills = [paint('#111111'), paint('#ff0055'), { ...paint('#00ff00'), visible: false }]
    const found = findSketchTemplatePreviewFrame(doc, tpl)
    expect(found?.node.id).toBe(hiddenChildPreview.id)
    // Exercise fallback SVG path by placing a preview with empty/forced fallback via unsupported export or checking color presence.
    const preview = sketchTemplatePreview(doc, tpl)
    expect(preview).toBeDefined()
    expect(decodeURIComponent(preview!.url)).toContain('#ff0055')

    const editor = trackEditor(new Editor(doc))
    act(() => root.render(<>
      <SketchFrameTemplates editor={editor} />
      <SketchTemplateBrowser editor={editor} graphic={false}><span /></SketchTemplateBrowser>
    </>))

    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search frame presets"]')!
    const firstPreset = host.querySelector<HTMLButtonElement>('.sketch-frame-template-list button')!
    expect(firstPreset.disabled).toBe(false)

    search.focus()
    keyDown(search, 'ArrowDown', { metaKey: true })
    expect(document.activeElement).toBe(search)
    keyDown(search, 'ArrowDown', { isComposing: true, keyCode: 229 })
    expect(document.activeElement).toBe(search)
    keyDown(search, 'ArrowDown')
    expect(document.activeElement).toBe(firstPreset)

    act(() => editor.setMutationRestriction('只读'))
    expect(firstPreset.disabled).toBe(true)
  })

  test('selection-queries matches visually identical linear gradients despite different dormant paint.color', () => {
    const doc = blank('Gradients 7894')
    const r1 = node('rectangle', 0, 0, 100, 100)
    const r2 = node('rectangle', 140, 0, 100, 100)
    const stops = [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }]
    r1.fills = [{ ...paint('#818cf8'), kind: 'linear', angle: 90, stops }]
    r2.fills = [{ ...paint('#ff0000'), kind: 'linear', angle: 90, stops }]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]

    expect(querySelection(doc, doc.pages[0].id, [r1.id], 'fill')).toEqual([r1.id, r2.id])
    expect(querySelection(doc, doc.pages[0].id, [r1.id], 'properties')).toEqual([r1.id, r2.id])
  })

  test('SketchCornerControls and MultiSelectionCornerControls clear stale cornerStyle, ignore Cmd+Escape, and block smoothing without smooth slots', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Corners 7894')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.radii = [12, 8, 8, 8]
    rect.cornerStyle = 'angled'
    rect.smoothing = 0
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]

    const update = (fn: (target: typeof rect) => void) => { fn(rect) }
    act(() => root.render(<SketchCornerControls node={rect} update={update} unitScale={1} />))

    // Open per-corner context menu on corner 0 and switch to Rounded -> clears stale cornerStyle.
    const cornerInput = host.querySelector<HTMLInputElement>('.sketch-corner-values input')!
    act(() => {
      cornerInput.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    })
    const roundedItem = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Rounded"]')!
    act(() => roundedItem.click())
    expect(rect.cornerStyles).toEqual(['rounded', 'angled', 'angled', 'angled'])
    expect(rect.cornerStyle).toBeUndefined()

    // Cmd+Escape must not close corner settings panel.
    const smoothRect = node('rectangle', 0, 0, 100, 100)
    smoothRect.smoothing = 0.6
    act(() => root.render(<SketchCornerControls node={smoothRect} update={() => {}} unitScale={1} />))
    const settingsBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Corner settings"]')!
    act(() => settingsBtn.click())
    expect(settingsBtn.getAttribute('aria-expanded')).toBe('true')
    keyDown(settingsBtn, 'Escape', { metaKey: true })
    expect(settingsBtn.getAttribute('aria-expanded')).toBe('true')
    keyDown(settingsBtn, 'Escape')
    expect(settingsBtn.getAttribute('aria-expanded')).toBe('false')

    // MultiSelectionCornerControls: choosing Auto clears cornerStyle; non-smooth cornerStyles cannot write smoothing.
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('rectangle', 100, 0, 80, 80)
    a.cornerStyle = 'angled'
    b.cornerStyle = 'angled'
    const multiDoc = blank('Multi corners')
    multiDoc.nodes = { [a.id]: a, [b.id]: b }
    multiDoc.pages[0].children = [a.id, b.id]
    const units = propertyUnitReader(multiDoc)
    const renderMulti = () => act(() => root.render(
      <MultiSelectionCornerControls
        nodes={[a, b]}
        sketch
        tr={s => s}
        readUnits={units}
        leadingField={null}
        update={(_, fn) => { fn(a, units); fn(b, units) }}
      />,
    ))
    renderMulti()
    const styleTrigger = host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Corner style"]')!
    act(() => styleTrigger.click())
    const autoOpt = document.querySelector<HTMLButtonElement>('[role="option"][data-value="auto"]')!
    act(() => autoOpt.click())
    expect(a.autoCorners).toBe(true)
    expect(a.cornerStyle).toBeUndefined()

    delete a.autoCorners
    delete b.autoCorners
    a.cornerStyles = ['angled', 'rounded', 'rounded', 'rounded']
    b.cornerStyles = ['angled', 'rounded', 'rounded', 'rounded']
    a.smoothing = 0
    b.smoothing = 0
    renderMulti()
    const smoothInput = host.querySelector<HTMLInputElement>('[data-testid="multi-corner-smoothing"] input')!
    expect(smoothInput.disabled).toBe(true)
    setInputValue(smoothInput, '60')
    keyDown(smoothInput, 'Enter')
    expect(a.smoothing).toBe(0)
    expect(b.smoothing).toBe(0)
  })

  test('SketchFadeSection subscribes to readOnly, releases pointer capture on pointerup, and ignores Cmd+Escape', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Fade 7894')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.sketchFade = defaultSketchFade()
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(new Editor(doc))
    editor.set({ sketchFadeEdit: { id: rect.id, stop: 0 } })

    act(() => root.render(
      <SketchFadeSection
        editor={editor}
        node={editor.state.doc.nodes[rect.id]}
        doc={editor.state.doc}
        update={(fn, label) => editor.updateProperties([rect.id], fn, label)}
      />,
    ))

    const popup = document.querySelector<HTMLElement>('.sketch-fade-popup')!
    expect(popup).not.toBeNull()

    // Cmd+Escape must not close fade popup.
    keyDown(popup, 'Escape', { metaKey: true })
    expect(document.querySelector('.sketch-fade-popup')).not.toBeNull()
    expect(editor.state.sketchFadeEdit).toBeDefined()

    // Stop thumb pointerup releases pointer capture.
    const thumb = popup.querySelector<HTMLButtonElement>('.gradient-stop-thumb')!
    const captured = new Set<number>()
    const releaseSpy = vi.fn((id: number) => { captured.delete(id) })
    thumb.setPointerCapture = vi.fn((id: number) => { captured.add(id) })
    thumb.hasPointerCapture = vi.fn((id: number) => captured.has(id))
    thumb.releasePointerCapture = releaseSpy
    pointerEvent(thumb, 'pointerdown', { button: 0, pointerId: 7, isPrimary: true })
    expect(captured.has(7)).toBe(true)
    pointerEvent(thumb, 'pointerup', { button: 0, pointerId: 7, isPrimary: true })
    expect(releaseSpy).toHaveBeenCalledWith(7)
    expect(captured.has(7)).toBe(false)

    // Dynamic readOnly closes popup and clears editor.state.sketchFadeEdit.
    act(() => editor.setMutationRestriction('只读'))
    expect(document.querySelector('.sketch-fade-popup')).toBeNull()
    expect(editor.state.sketchFadeEdit).toBeUndefined()
  })
})

describe('#7895 ShapeBuilder, MemoryUsage, BatchRename, menus, and shared input controls', () => {
  test('ShapeBuilderDialog restores merge mode after Alt drag and releases pointer capture & status count on dynamic readOnly', () => {
    const doc = blank('Shape 7895')
    const a = node('rectangle', 0, 0, 100, 100)
    const b = node('rectangle', 50, 0, 100, 100)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = trackEditor(new Editor(doc))
    editor.select([a.id, b.id])

    act(() => root.render(<ShapeBuilderDialog editor={editor} onClose={vi.fn()} />))
    const svg = document.querySelector<SVGSVGElement>('.shape-builder-dialog svg')!
    const [vx, vy, width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number)
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}),
    })
    const captured = new Set<number>()
    const releaseSpy = vi.fn((id: number) => { captured.delete(id) })
    svg.setPointerCapture = vi.fn((id: number) => { captured.add(id) })
    svg.hasPointerCapture = vi.fn((id: number) => captured.has(id))
    svg.releasePointerCapture = releaseSpy

    const combobox = () => document.querySelector<HTMLButtonElement>('.shape-builder-dialog [role="combobox"]')!
    expect(combobox().dataset.value).toBe('merge')

    // Alt-drag switches to erase temporarily and restores merge when Alt & mouse release.
    pointerEvent(svg, 'pointerdown', { button: 0, pointerId: 3, isPrimary: true, altKey: true, clientX: 20 - vx, clientY: 50 - vy })
    expect(combobox().dataset.value).toBe('erase')
    pointerEvent(svg, 'pointerup', { button: 0, pointerId: 3, isPrimary: true, altKey: false, clientX: 20 - vx, clientY: 50 - vy })
    expect(combobox().dataset.value).toBe('merge')

    // Dynamic readOnly mid-drag releases SVG pointer capture and clears status selection count.
    pointerEvent(svg, 'pointerdown', { button: 0, pointerId: 9, isPrimary: true, clientX: 20 - vx, clientY: 50 - vy })
    expect(captured.has(9)).toBe(true)
    act(() => editor.setMutationRestriction('只读'))
    expect(releaseSpy).toHaveBeenCalledWith(9)
    expect(document.querySelector('[role="status"]')?.textContent).not.toContain('1 / 0')
    expect(document.querySelector('[role="status"]')?.textContent).toContain('0 / 0')
  })

  test('MemoryUsageDialog uses semantic workspace accent and reports error when reclaimMemory fails', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = trackEditor(new Editor(blank('Memory 7895')))
    const reclaimMemory = vi.fn(async () => ({ status: 'error' as const, message: 'reclaim failed' }))
    const previous = (window as unknown as { coreDesktop?: unknown }).coreDesktop
    Object.assign(window, { coreDesktop: { version: 1, reclaimMemory } })
    try {
      act(() => root.render(<MemoryUsageDialog editor={editor} onClose={vi.fn()} />))
      const fillBar = document.querySelector<HTMLElement>('[role="progressbar"] > div')!
      expect(fillBar.style.background).toContain('var(--workspace-accent)')
      expect(fillBar.style.background).not.toContain('rgb(13, 153, 255)')
      expect(fillBar.style.background).not.toContain('#0d99ff')

      const reclaimBtn = document.querySelector<HTMLButtonElement>('[data-testid="memory-usage-reclaim"]')!
      await act(async () => { reclaimBtn.click(); await Promise.resolve() })
      const statusText = document.querySelector('[data-testid="memory-usage-status"]')?.textContent ?? ''
      expect(statusText).toContain('unavailable')
      expect(statusText).not.toContain('reclaimed')
    } finally {
      Object.assign(window, { coreDesktop: previous })
    }
  })

  test('BatchRenameDialog distinguishes dynamic readOnly from stale selection and prevents form submit on IME Enter', () => {
    const doc = blank('Rename 7895')
    const a = node('rectangle'), b = node('rectangle')
    a.name = 'One'; b.name = 'Two'
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = trackEditor(new Editor(doc))
    editor.select([a.id, b.id])

    act(() => root.render(<BatchRenameDialog editor={editor} />))
    act(() => { dispatchEditorCommand(editor, 'rename') })
    const dialog = document.querySelector<HTMLElement>('.batch-rename-dialog')!
    const renameInput = dialog.querySelector<HTMLInputElement>('input')!

    const enterEvent = keyDown(renameInput, 'Enter', { isComposing: true, keyCode: 229 })
    expect(enterEvent.defaultPrevented).toBe(true)

    act(() => editor.setMutationRestriction('只读'))
    const alertText = dialog.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toContain('只读')
    expect(alertText).not.toContain('选区已变化')
  })

  test('FileMenuPortal, AppMenuBar, MenuSelect, EffectsAddMenu, ActionContextMenu, DraftInput, and EditableContextMenuHost handle modifiers, focus, and plaintext-only', () => {
    // FileMenuPortal: right-click scrim & Cmd+Escape do not close.
    const closeFile = vi.fn()
    const FileMenu = workspaceLayoutHosts.figma.FileMenu
    act(() => root.render(<FileMenu anchor={null} close={closeFile}><button type="button">New</button></FileMenu>))
    const scrim = document.querySelector('.menu-scrim')!
    pointerEvent(scrim, 'pointerdown', { button: 2, isPrimary: true })
    expect(closeFile).not.toHaveBeenCalled()
    keyDown(document.activeElement!, 'Escape', { metaKey: true })
    expect(closeFile).not.toHaveBeenCalled()
    keyDown(document.activeElement!, 'Escape')
    expect(closeFile).toHaveBeenCalledOnce()

    // AppMenuBar: Cmd+Escape does not close open dropdown.
    act(() => root.render(<AppMenuBar uiMode="figma" locale="en" onCommand={vi.fn()} />))
    const menuTrigger = host.querySelector<HTMLButtonElement>('.app-menu-trigger')!
    act(() => menuTrigger.click())
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('true')
    keyDown(window, 'Escape', { metaKey: true })
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('true')
    keyDown(window, 'Escape')
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('false')

    // EffectsAddMenu: rerender with fresh items preserves focus on Blur; Cmd+Escape does not close.
    function EffectsHost() {
      const [tick, setTick] = useState(0)
      return <>
        <button type="button" data-testid="rerender" onClick={() => setTick(v => v + 1)}>{tick}</button>
        <EffectsAddMenu
          label="Add effect"
          items={[{ value: 'shadow', label: 'Shadow' }, { value: 'blur', label: 'Blur' }]}
          onChoose={vi.fn()}
        />
      </>
    }
    act(() => root.render(<EffectsHost />))
    const effectsBtn = host.querySelector<HTMLButtonElement>('.figma-effects-add-trigger')!
    act(() => effectsBtn.click())
    const menu = document.querySelector<HTMLElement>('.figma-effects-menu')!
    keyDown(menu, 'ArrowDown')
    const blurItem = menu.querySelector<HTMLButtonElement>('[data-effect-kind="blur"]')!
    expect(document.activeElement).toBe(blurItem)
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="rerender"]')!.click())
    expect(document.activeElement).toBe(blurItem)
    keyDown(blurItem, 'Escape', { metaKey: true })
    expect(document.querySelector('.figma-effects-menu')).not.toBeNull()
    keyDown(blurItem, 'Escape')
    expect(document.querySelector('.figma-effects-menu')).toBeNull()

    // EditableContextMenuHost: supports contenteditable="plaintext-only".
    act(() => root.render(<>
      <EditableContextMenuHost />
      <div data-testid="plain" contentEditable="plaintext-only" suppressContentEditableWarning>Hello</div>
    </>))
    const plain = host.querySelector<HTMLElement>('[data-testid="plain"]')!
    const ctxEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    act(() => { plain.dispatchEvent(ctxEvent) })
    expect(ctxEvent.defaultPrevented).toBe(true)
    expect(document.querySelector('.editable-context-menu')).not.toBeNull()

    // DraftInput: Cmd+Enter does not commit.
    const onCommit = vi.fn()
    act(() => root.render(<DraftInput aria-label="Title" value="Old" onCommit={onCommit} />))
    const draftInput = host.querySelector<HTMLInputElement>('input')!
    setInputValue(draftInput, 'New')
    keyDown(draftInput, 'Enter', { metaKey: true })
    expect(onCommit).not.toHaveBeenCalled()
    keyDown(draftInput, 'Enter')
    expect(onCommit).toHaveBeenCalledWith('New')

    // MenuSelect & ActionContextMenu: Cmd+Escape does not close.
    const onChange = vi.fn()
    act(() => root.render(<MenuSelect label="Align" value="a" options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} onChange={onChange} />))
    const msTrigger = host.querySelector<HTMLButtonElement>('.menu-select-trigger')!
    act(() => msTrigger.click())
    const msMenu = document.querySelector<HTMLElement>('.menu-select-menu')!
    keyDown(msMenu, 'Escape', { metaKey: true })
    expect(document.querySelector('.menu-select-menu')).not.toBeNull()
    keyDown(msMenu, 'Escape')
    expect(document.querySelector('.menu-select-menu')).toBeNull()

    const closeCtx = vi.fn()
    act(() => root.render(<ActionContextMenu point={{ x: 10, y: 10 }} label="Menu" onClose={closeCtx}><button type="button" role="menuitem">One</button></ActionContextMenu>))
    const acm = document.querySelector<HTMLElement>('[role="menu"]')!
    keyDown(acm, 'Escape', { metaKey: true })
    expect(closeCtx).not.toHaveBeenCalled()
    keyDown(acm, 'Escape')
    expect(closeCtx).toHaveBeenCalledOnce()
  })
})

describe('#7897 LockedSelectionChrome, ImportNotice, and useSourceOpening.focus', () => {
  test('LockedSelectionChrome ignores right-click and secondary pointer, unlocks on primary left-click', () => {
    const onUnlock = vi.fn()
    act(() => root.render(
      <svg>
        <LockedSelectionChrome
          mode="figma"
          corners={[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]}
          zoom={1}
          label="Unlock"
          onUnlock={onUnlock}
        />
      </svg>,
    ))
    const badge = host.querySelector('[data-testid="canvas-lock-badge"]')!
    pointerEvent(badge, 'pointerdown', { button: 2, isPrimary: true })
    pointerEvent(badge, 'pointerdown', { button: 0, isPrimary: false })
    expect(onUnlock).not.toHaveBeenCalled()
    pointerEvent(badge, 'pointerdown', { button: 0, isPrimary: true })
    expect(onUnlock).toHaveBeenCalledOnce()
  })

  test('ImportNotice renders duplicate warnings without React duplicate-key error and parses versioned unsupported_feature counts accurately', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    act(() => root.render(
      <ImportNotice
        warnings={['SVG 文本锚点需要检查', 'SVG 文本锚点需要检查']}
        onClose={vi.fn()}
      />,
    ))
    expect(host.querySelectorAll('li')).toHaveLength(2)
    expect(errSpy.mock.calls.flat().join(' ')).not.toContain('same key')

    expect(importWarningText('unsupported_feature: figma_code_layer (v2 5 nodes)', 'en'))
      .toContain('(5)')
    expect(importWarningText('unsupported_feature: figma_code_layer (v2: 5 nodes)', 'en'))
      .toContain('(5)')
  })

  test('useSourceOpening.focus preserves viewport, viewportDensity, and viewportAnchor on same page and clears on page switch', async () => {
    vi.useFakeTimers()
    const requests: Array<Record<string, unknown>> = []
    const bridge = {
      openingView: vi.fn(async (req: Record<string, unknown>) => {
        requests.push({ ...req })
        return {
          status: 'ok' as const,
          phase: 'available' as const,
          owner: { documentId: 'doc-1', sessionEpoch: 1 },
          revision: 0 as const,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          total: 0,
          offset: 0,
          items: [],
          pages: [],
          nextOffset: 0,
          cursor: 0,
          images: [],
          moreImages: false,
          finished: true,
          rendered: 0,
          cacheHit: false,
        }
      }),
    } as unknown as import('./desktop').LargeDocumentBridge
    let api!: ReturnType<typeof useSourceOpening>
    function Probe() {
      api = useSourceOpening(bridge, 1)
      return null
    }
    await act(async () => root.render(<Probe />))
    await act(async () => {
      api.setViewport({ x: 10, y: 20, width: 800, height: 600 }, 2, { x: 400, y: 300 })
      api.focus('page-1', 3, true)
      await vi.advanceTimersByTimeAsync(100)
    })
    const lastSamePage = requests.at(-1)!
    expect(lastSamePage.pageId).toBe('page-1')
    expect(lastSamePage.material).toBe(3)
    expect(lastSamePage.viewport).toEqual({ x: 10, y: 20, width: 800, height: 600 })
    expect(lastSamePage.viewportDensity).toBe(2)
    expect(lastSamePage.viewportAnchor).toEqual([400, 300])

    await act(async () => {
      api.focus('page-2', 1, false)
      await vi.advanceTimersByTimeAsync(100)
    })
    const afterPageSwitch = requests.at(-1)!
    expect(afterPageSwitch.pageId).toBe('page-2')
    expect(afterPageSwitch.viewport).toBeUndefined()
  })
})

describe('#7907 SharedTooltip, AngleDial, DraftSlider, AppSelect, AppSuggestionInput, VariablePicker, MixedNumberField, and PropertyVariableSlot', () => {
  test('SharedTooltipHost enforces 420ms delay on cold move, hides when moving to tipless button, and ignores Cmd+Escape', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() => root.render(<>
      <SharedTooltipHost />
      <button type="button" data-testid="a" title="Copy">A</button>
      <button type="button" data-testid="b">B</button>
      <button type="button" data-testid="c" title="Export">C</button>
    </>))
    const btnA = host.querySelector<HTMLButtonElement>('[data-testid="a"]')!
    const btnB = host.querySelector<HTMLButtonElement>('[data-testid="b"]')!
    const btnC = host.querySelector<HTMLButtonElement>('[data-testid="c"]')!

    // Cold move A -> C before 420ms must NOT immediately show C's tooltip.
    act(() => { btnA.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })) })
    act(() => { btnA.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: btnC })) })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(420) })
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Export')

    // Cmd+Escape must not hide tooltip.
    keyDown(btnC, 'Escape', { metaKey: true })
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Export')

    // Moving from visible tooltip on C to tipless button B must hide tooltip immediately.
    act(() => { btnC.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: btnB })) })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
  })

  test('AngleDial ignores idle pointermove with undefined pointerId and Cmd+Escape during drag; DraftSlider guards secondary pointer, releases capture, ignores Cmd+ArrowRight, and avoids NaN%', () => {
    const onAngle = vi.fn()
    act(() => root.render(<AngleDial value={0} onChange={onAngle} label="Angle" />))
    const dial = host.querySelector<SVGSVGElement>('.angle-dial')!
    vi.spyOn(dial, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 24, bottom: 24, width: 24, height: 24, toJSON: () => ({}),
    })

    // Idle pointermove with pointerId === undefined must NOT mutate angle.
    pointerEvent(dial, 'pointermove', { clientX: 12, clientY: 24 })
    expect(onAngle).not.toHaveBeenCalled()

    // Active drag ignores Cmd+Escape.
    pointerEvent(dial, 'pointerdown', { button: 0, isPrimary: true, pointerId: 4, clientX: 12, clientY: 24 })
    expect(onAngle).toHaveBeenCalledWith(90)
    onAngle.mockClear()
    keyDown(window, 'Escape', { metaKey: true })
    expect(onAngle).not.toHaveBeenCalled()
    keyDown(window, 'Escape')
    expect(onAngle).toHaveBeenCalledWith(0)

    // DraftSlider checks.
    const onSlide = vi.fn()
    act(() => root.render(<DraftSlider label="Range" value={10} min={0} max={100} step={1} onValue={onSlide} />))
    const slider = host.querySelector<HTMLDivElement>('[role="slider"]')!
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10, toJSON: () => ({}),
    })
    const captured = new Set<number>()
    const releaseSpy = vi.fn((id: number) => { captured.delete(id) })
    slider.setPointerCapture = vi.fn((id: number) => { captured.add(id) })
    slider.hasPointerCapture = vi.fn((id: number) => captured.has(id))
    slider.releasePointerCapture = releaseSpy

    // Secondary pointer blocked.
    pointerEvent(slider, 'pointerdown', { button: 0, isPrimary: false, pointerId: 2, clientX: 50 })
    expect(onSlide).not.toHaveBeenCalled()

    // Primary pointer drag releases capture on pointerup.
    pointerEvent(slider, 'pointerdown', { button: 0, isPrimary: true, pointerId: 5, clientX: 50 })
    expect(captured.has(5)).toBe(true)
    pointerEvent(slider, 'pointerup', { button: 0, isPrimary: true, pointerId: 5, clientX: 60 })
    expect(releaseSpy).toHaveBeenCalledWith(5)
    onSlide.mockClear()

    // Cmd+ArrowRight ignored.
    keyDown(slider, 'ArrowRight', { metaKey: true })
    expect(onSlide).not.toHaveBeenCalled()
    keyDown(slider, 'ArrowRight')
    expect(onSlide).toHaveBeenCalledWith('11')

    // min === max produces 0%, never NaN%.
    act(() => root.render(<DraftSlider label="Fixed" value={5} min={5} max={5} step={1} onValue={onSlide} />))
    const thumb = host.querySelector<HTMLSpanElement>('[role="slider"] span')!
    expect(thumb.style.left).toBe('0%')
    expect(thumb.style.left).not.toContain('NaN')
  })

  test('AppSelect, AppSuggestionInput, and VariablePicker respect modifiers, Shift+Home, and shrunk list active clamping', () => {
    // AppSelect: Cmd+Enter does not open; Cmd+Escape does not close.
    act(() => root.render(
      <AppSelect ariaLabel="Mode" value="a" options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} onChange={vi.fn()} />,
    ))
    const selectTrigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
    keyDown(selectTrigger, 'Enter', { metaKey: true })
    expect(selectTrigger.getAttribute('aria-expanded')).toBe('false')
    keyDown(selectTrigger, 'Enter')
    expect(selectTrigger.getAttribute('aria-expanded')).toBe('true')
    keyDown(selectTrigger, 'Escape', { metaKey: true })
    expect(selectTrigger.getAttribute('aria-expanded')).toBe('true')
    keyDown(selectTrigger, 'Escape')
    expect(selectTrigger.getAttribute('aria-expanded')).toBe('false')

    // AppSuggestionInput: Shift+Home does not hijack text selection; Cmd+Escape does not close.
    act(() => root.render(<AppSuggestionInput aria-label="Font" suggestions={['Inter', 'Roboto']} defaultValue="I" />))
    const input = host.querySelector<HTMLInputElement>('input')!
    act(() => input.click())
    expect(document.querySelector('.app-suggest-menu')).not.toBeNull()
    const shiftHome = keyDown(input, 'Home', { shiftKey: true })
    expect(shiftHome.defaultPrevented).toBe(false)
    keyDown(input, 'Escape', { metaKey: true })
    expect(document.querySelector('.app-suggest-menu')).not.toBeNull()

    // VariablePicker: shrinking list clamps active index so Enter picks remaining item; Cmd+Escape ignored.
    const onSelect = vi.fn(), onCancel = vi.fn()
    const three = [
      { id: 'v1', name: 'One', collectionId: 'c', collectionName: 'C' },
      { id: 'v2', name: 'Two', collectionId: 'c', collectionName: 'C' },
      { id: 'v3', name: 'Three', collectionId: 'c', collectionName: 'C' },
    ]
    act(() => root.render(
      <VariablePicker
        variables={three}
        selectedId="v3"
        searchLabel="Search"
        filterLabel="Collection"
        allLabel="All"
        listLabel="Variables"
        emptyLabel="Empty"
        onSelect={onSelect}
        onCancel={onCancel}
      />,
    ))
    act(() => root.render(
      <VariablePicker
        variables={[three[0]]}
        selectedId="v3"
        searchLabel="Search"
        filterLabel="Collection"
        allLabel="All"
        listLabel="Variables"
        emptyLabel="Empty"
        onSelect={onSelect}
        onCancel={onCancel}
      />,
    ))
    const pickerInput = host.querySelector<HTMLInputElement>('input[type="search"]')!
    keyDown(pickerInput, 'Escape', { metaKey: true })
    expect(onCancel).not.toHaveBeenCalled()
    keyDown(pickerInput, 'Enter')
    expect(onSelect).toHaveBeenCalledWith('v1')
  })

  test('MixedNumberField ignores Cmd+ArrowUp and Cmd+Escape during scrub; PropertyVariableSlot subscribes to dynamic readOnly', () => {
    const onExpression = vi.fn(), onChange = vi.fn()
    act(() => root.render(
      <MixedNumberField label="Width" value={undefined} bases={[10, 20]} onChange={onChange} onExpression={onExpression} />,
    ))
    const mixedInput = host.querySelector<HTMLInputElement>('input')!
    keyDown(mixedInput, 'ArrowUp', { metaKey: true })
    expect(onExpression).not.toHaveBeenCalled()
    keyDown(mixedInput, 'ArrowUp')
    expect(onExpression).toHaveBeenCalledWith('+=1')

    // Scrub ignores Cmd+Escape and IME Escape.
    onExpression.mockClear()
    const scrub = host.querySelector<HTMLElement>('.number-scrub')!
    pointerEvent(scrub, 'pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 0 })
    pointerEvent(scrub, 'pointermove', { button: 0, isPrimary: true, pointerId: 1, clientX: 5 })
    expect(onExpression).toHaveBeenCalledWith('+=5')
    onExpression.mockClear()
    keyDown(document, 'Escape', { metaKey: true })
    keyDown(document, 'Escape', { isComposing: true, keyCode: 229 })
    expect(onExpression).not.toHaveBeenCalled()
    keyDown(document, 'Escape')
    expect(onExpression).toHaveBeenCalledWith('-=5')

    // PropertyVariableSlot reacts to dynamic readOnly.
    const doc = blank('Vars 7907')
    doc.schemaVersion = 12
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Tokens', modes: ['Base'], defaultMode: 'Base' }
    doc.designSystem.variables.v1 = { name: 'Gap', collection: 'c1', kind: 'number', values: { Base: 12 } }
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(new Editor(doc))
    act(() => root.render(
      <PropertyVariableSlot
        editor={editor}
        nodeId={rect.id}
        path="cornerRadius"
        kinds={['number']}
        applyLabel="Apply"
        boundPrefix={{ zh: '变量', en: 'Var' }}
        unbindLabel="Unbind"
        searchLabel="Search"
        filterLabel="Filter"
        listLabel="List"
        emptyLabel="Empty"
      />,
    ))
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Apply"]')!
    act(() => trigger.click())
    expect(host.querySelector('.variable-picker')).not.toBeNull()
    act(() => editor.setMutationRestriction('只读'))
    expect(host.querySelector('.variable-picker')).toBeNull()
    expect(trigger.disabled).toBe(true)
  })
})

describe('#7908 NewFromTemplateDialog, FramePresetPanel, NudgeSettings, ShortcutReference, LayoutGuidePanel, and inspector popover Escape', () => {
  test('NewFromTemplateDialog and FramePresetPanel resist right-click backdrop, Cmd+Escape, and modified/IME search ArrowDown', () => {
    const closeTemplate = vi.fn()
    act(() => root.render(<NewFromTemplateDialog onClose={closeTemplate} onChoose={vi.fn(() => true)} />))
    const backdrop = document.querySelector('.frame-preset-backdrop')!
    pointerEvent(backdrop, 'pointerdown', { button: 2, isPrimary: true })
    expect(closeTemplate).not.toHaveBeenCalled()
    keyDown(document.body, 'Escape', { metaKey: true })
    expect(closeTemplate).not.toHaveBeenCalled()
    pointerEvent(backdrop, 'pointerdown', { button: 0, isPrimary: true })
    expect(closeTemplate).toHaveBeenCalledOnce()

    const closePreset = vi.fn()
    const editor = trackEditor(new Editor(blank('Presets 7908')))
    act(() => root.render(<FramePresetPanel editor={editor} onClose={closePreset} />))
    const presetBackdrop = document.querySelector('.frame-preset-backdrop')!
    pointerEvent(presetBackdrop, 'pointerdown', { button: 2, isPrimary: true })
    expect(closePreset).not.toHaveBeenCalled()

    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索画板预设"]')!
    search.focus()
    keyDown(search, 'ArrowDown', { metaKey: true })
    expect(document.activeElement).toBe(search)
    keyDown(search, 'ArrowDown', { isComposing: true, keyCode: 229 })
    expect(document.activeElement).toBe(search)
    keyDown(search, 'ArrowDown')
    expect(document.activeElement).toBe(document.querySelector('.frame-preset-list button'))
  })

  test('NudgeSettings ignores Cmd+Enter/Cmd+Escape and ShortcutReference ignores Cmd+Escape', () => {
    act(() => root.render(<NudgeSettings />))
    const smallInput = host.querySelectorAll<HTMLInputElement>('input')[0]
    setInputValue(smallInput, '2')
    keyDown(smallInput, 'Enter', { metaKey: true })
    expect(nudgePreference.getSnapshot().small).toBe(1)
    keyDown(smallInput, 'Enter')
    expect(nudgePreference.getSnapshot().small).toBe(2)

    setInputValue(smallInput, '4')
    keyDown(smallInput, 'Escape', { metaKey: true })
    expect(smallInput.value).toBe('4')
    keyDown(smallInput, 'Escape')
    expect(smallInput.value).toBe('2')

    requestShortcutReference(null)
    act(() => root.render(<ShortcutReference />))
    const dock = host.querySelector<HTMLElement>('.shortcut-reference')!
    keyDown(dock, 'Escape', { metaKey: true })
    expect(shortcutReferenceOpen()).toBe(true)
    keyDown(dock, 'Escape')
    expect(shortcutReferenceOpen()).toBe(false)
  })

  test('LayoutGuidePanel subscribes to dynamic readOnly and shouldYieldInspectorPopoverEscape yields on modified Escape', () => {
    expect(shouldYieldInspectorPopoverEscape(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true }))).toBe(true)
    expect(shouldYieldInspectorPopoverEscape(new KeyboardEvent('keydown', { key: 'Escape', ctrlKey: true }))).toBe(true)
    expect(shouldYieldInspectorPopoverEscape(new KeyboardEvent('keydown', { key: 'Escape', altKey: true }))).toBe(true)
    expect(shouldYieldInspectorPopoverEscape(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true }))).toBe(true)
    expect(shouldYieldInspectorPopoverEscape(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(false)

    const doc = blank('Guides 7908')
    const frame = node('frame', 0, 0, 320, 480)
    frame.layoutGrids = [defaultLayoutGrid()]
    doc.nodes = { [frame.id]: frame }
    doc.pages[0].children = [frame.id]
    const editor = trackEditor(new Editor(doc))

    act(() => root.render(
      <LayoutGuidePanel editor={editor} frame={editor.state.doc.nodes[frame.id]} ids={[frame.id]} compact />,
    ))
    const trigger = host.querySelector<HTMLButtonElement>('.layout-guide-trigger')!
    act(() => trigger.click())
    const popover = host.querySelector<HTMLElement>('.layout-guide-popover')!
    expect(popover).not.toBeNull()

    // Cmd+Escape must not close popover.
    keyDown(popover, 'Escape', { metaKey: true })
    expect(host.querySelector('.layout-guide-popover')).not.toBeNull()

    // Dynamic readOnly disables fieldset inside open popover immediately.
    const fieldset = popover.querySelector<HTMLFieldSetElement>('fieldset')!
    expect(fieldset.disabled).toBe(false)
    act(() => editor.setMutationRestriction('只读'))
    expect(fieldset.disabled).toBe(true)
  })
})
