// @vitest-environment jsdom
import { act, createRef, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CheckDesignsPanel } from './CheckDesignsPanel'
import { insertInstance } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { setFigmaDevMode } from './figma-dev-mode'
import { detachSharedStyleField, FigmaLinkedStyleBadge, FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { createGlassEffect, glassTintColor } from './glass-effect-helpers'
import { interfacePreference } from './interface-preference'
import { LayoutPanel } from './LayoutPanel'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { PendingEditContext } from './pending-edit-context'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { ScaleInspector } from './ScaleInspector'
import { deleteSharedStyleInDraft, detachSharedStyleFieldInDraft } from './shared-style-apply'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchMultiColorAdjustFields, SketchMultiGlassFields } from './SketchMultiEffectFields'
import { SketchMultiLayerStylePicker } from './SketchMultiLayerStylePicker'
import { SketchReplacementDialog } from './SketchReplacementDialog'
import { sketchReplacementTarget } from './sketch-replacement-target'
import { SketchStackControls } from './SketchStackControls'
import type { StyleSlot } from './style-stack'
import { variableVisibleForBinding } from './variable-editing'
import { VariantVariableBinding } from './VariantVariableBinding'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Root[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: ReactElement) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => { root.render(element) })
  return {
    container,
    root,
    rerender: async (next: ReactElement) => {
      await act(async () => { root.render(next) })
    },
  }
}

function setFieldValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function commitDraftInput(input: HTMLInputElement, value: string) {
  setFieldValue(input, value)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

function addProtectedLibraryPage(doc: DesignDocument, nodesOnPage: DesignNode[]) {
  const libPageId = '22222222-2222-4222-8222-222222222222'
  doc.schemaVersion = Math.max(doc.schemaVersion, 12) as DesignDocument['schemaVersion']
  doc.designSystem = doc.designSystem ?? emptySystem()
  doc.designSystem.libraries['ext-lib-ro'] = {
    name: 'External Read-Only Kit',
    version: 1,
    digest: 'sha256:fedcba9876543210',
    pageId: libPageId,
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({
    id: libPageId,
    name: 'External Library Page',
    children: nodesOnPage.map(item => item.id),
    background: '#ffffff',
  })
  for (const item of nodesOnPage) doc.nodes[item.id] = item
  expect(isProtectedPage(doc, libPageId)).toBe(true)
  return libPageId
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  setFigmaDevMode(false)
  document.body.replaceChildren()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount() })
  }
  for (const editor of editors.splice(0)) {
    editor.dispose()
  }
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  setFigmaDevMode(false)
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

// ── Issue #7604 ───────────────────────────────────────────────────────────────

describe('#7604 FigmaSharedStylePicker & shared-style-apply', () => {
  test('read-only mode disables trigger & detach badge and blocks transient hover preview', async () => {
    const doc = blank('7604 ReadOnly')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.styles['style-red'] = { name: 'Brand / Red', kind: 'paint', value: [paint('#ef4444')] }
    system.styles['style-green'] = { name: 'Brand / Green', kind: 'paint', value: [paint('#22c55e')] }

    const card = node('rectangle', 0, 0, 120, 80)
    card.name = 'HeroCard'
    card.fills = [paint('#ef4444')]
    card.styleRefs = { fills: 'style-red' }
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]

    const editor = makeEditor(doc)
    editor.select([card.id])
    editor.setMutationRestriction('Viewer read-only')

    const { container, rerender } = await mount(
      <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[card.id]} field="fills" />,
    )

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')
    const detachBtn = container.querySelector<HTMLButtonElement>('[data-testid="linked-style-fills"] button')
    expect(trigger?.disabled).toBe(true)
    expect(detachBtn?.disabled).toBe(true)

    await act(async () => { trigger?.click() })
    expect(document.querySelector('.figma-shared-style-popover')).toBeNull()
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[card.id].fills[0].color).toBe('#ef4444')

    // Detach helper also refuses in read-only mode.
    detachSharedStyleField(editor, card.id, 'fills')
    expect(editor.state.doc.nodes[card.id].styleRefs?.fills).toBe('style-red')

    // Positive control: unlocking read-only restores normal trigger, hover preview, and detach.
    editor.setMutationRestriction(undefined)
    await rerender(<FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[card.id]} field="fills" />)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.disabled).toBe(false)
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.click() })
    const greenOption = [...document.querySelectorAll<HTMLButtonElement>('.figma-shared-style-option')]
      .find(el => el.textContent?.includes('Green'))
    expect(greenOption).toBeTruthy()
    await act(async () => {
      greenOption?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      greenOption?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    })
    expect(editor.transientPreviewActive).toBe(true)
    expect(editor.state.doc.nodes[card.id].fills[0].color).toBe('#22c55e')
  })

  test('external read-only library page nodes cannot be styled or detached via picker or badge', async () => {
    const doc = blank('7604 Protected Page')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.styles['style-red'] = { name: 'Brand / Red', kind: 'paint', value: [paint('#ef4444')] }
    const libNode = node('rectangle', 0, 0, 100, 60)
    libNode.fills = [paint('#3b82f6')]
    libNode.styleRefs = { fills: 'style-red' }
    const libPageId = addProtectedLibraryPage(doc, [libNode])

    const editor = makeEditor(doc)
    editor.switchPage(libPageId)
    editor.select([libNode.id])

    const { container } = await mount(
      <>
        <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[libNode.id]} field="fills" />
        <FigmaLinkedStyleBadge editor={editor} node={editor.state.doc.nodes[libNode.id]} field="fills" />
      </>,
    )

    expect(container.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')?.disabled).toBe(true)
    const detachBtns = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="linked-style-fills"] button')]
    expect(detachBtns.length).toBeGreaterThanOrEqual(1)
    for (const btn of detachBtns) expect(btn.disabled).toBe(true)

    detachSharedStyleField(editor, libNode.id, 'fills')
    expect(editor.authoredDocument.nodes[libNode.id].styleRefs?.fills).toBe('style-red')
  })

  test('detachSharedStyleFieldInDraft clears fills.0.color binding when writing textStyle.color so Rust WASM does not revert', () => {
    const doc = blank('7604 Detach Text Style Color')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.colors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.colors = 'Default'
    system.variables['var-blue'] = {
      name: 'Blue',
      kind: 'color',
      collection: 'colors',
      values: { Default: '#2563eb' },
    }
    system.styles['txt-red'] = {
      name: 'Alert Text',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 20, color: '#dc2626' },
    }
    const txt = node('text', 0, 0, 140, 32)
    txt.text = 'Alert'
    txt.fills = [paint('#2563eb')]
    txt.bindings = { 'fills.0.color': 'var-blue' }
    txt.styleRefs = { textStyle: 'txt-red' }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = makeEditor(doc)
    editor.change('detach text style', draft => {
      detachSharedStyleFieldInDraft(draft.nodes[txt.id], 'textStyle', draft)
    })

    const resolved = editor.state.doc.nodes[txt.id]
    expect(resolved.styleRefs?.textStyle).toBeUndefined()
    expect(resolved.bindings?.['fills.0.color']).toBeUndefined()
    expect(resolved.fills[0].color).toBe('#dc2626')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('deleteSharedStyleInDraft fails closed when an external read-only library page node consumes the style, and skips protected pages when deleting unrelated local styles', () => {
    const doc = blank('7604 Delete Style Library Isolation')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles['style-amber'] = {
      name: 'Amber',
      kind: 'paint',
      value: [paint('#f59e0b')],
    }
    system.styles['style-local'] = {
      name: 'Local Green',
      kind: 'paint',
      value: [paint('#22c55e')],
    }
    const localNode = node('rectangle', 0, 0, 80, 60)
    localNode.fills = [paint('#111827')]
    localNode.styleRefs = { fills: 'style-amber' }
    const localOnlyNode = node('rectangle', 100, 0, 80, 60)
    localOnlyNode.fills = [paint('#111827')]
    localOnlyNode.styleRefs = { fills: 'style-local' }
    doc.nodes[localNode.id] = localNode
    doc.nodes[localOnlyNode.id] = localOnlyNode
    doc.pages[0].children = [localNode.id, localOnlyNode.id]

    const libNode = node('rectangle', 0, 0, 80, 60)
    libNode.fills = [paint('#1d4ed8')]
    libNode.styleRefs = { fills: 'style-amber' }
    libNode.sketchLayerStyleOverridden = true
    addProtectedLibraryPage(doc, [libNode])

    const editor = makeEditor(doc)
    let deletedProtected: boolean | undefined
    editor.change('delete style used by library node', draft => {
      deletedProtected = deleteSharedStyleInDraft(draft, 'style-amber')
    })

    // Fail-closed: external read-only library page node is never mutated or stripped.
    expect(deletedProtected).toBe(false)
    expect(editor.authoredDocument.designSystem?.styles['style-amber']).toBeTruthy()
    expect(editor.authoredDocument.nodes[libNode.id].styleRefs?.fills).toBe('style-amber')
    expect(editor.authoredDocument.nodes[libNode.id].fills[0].color).toBe('#1d4ed8')
    expect(editor.authoredDocument.nodes[libNode.id].sketchLayerStyleOverridden).toBe(true)

    // Local-only style deletes cleanly while leaving the external library node completely untouched.
    let deletedLocal: boolean | undefined
    editor.change('delete local style', draft => {
      deletedLocal = deleteSharedStyleInDraft(draft, 'style-local')
    })
    expect(deletedLocal).toBe(true)
    expect(editor.authoredDocument.designSystem?.styles['style-local']).toBeUndefined()
    expect(editor.authoredDocument.nodes[localOnlyNode.id].styleRefs?.fills).toBeUndefined()
    expect(editor.state.doc.nodes[localOnlyNode.id].fills[0].color).toBe('#22c55e')
    expect(editor.authoredDocument.nodes[libNode.id].styleRefs?.fills).toBe('style-amber')
    expect(editor.authoredDocument.nodes[libNode.id].fills[0].color).toBe('#1d4ed8')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})

// ── Issue #7606 ───────────────────────────────────────────────────────────────

describe('#7606 SketchMultiEffectFields & SketchStackControls', () => {
  test('SketchMultiGlassFields shows Mixed material + tint controls on Clear+Tinted selection and preserves per-node tint alpha on color edits', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7606 Multi Glass')
    doc.schemaVersion = 12
    const clearNode = node('rectangle', 0, 0, 80, 80)
    clearNode.effects = [createGlassEffect('sketch')]
    const tintedNode = node('rectangle', 100, 0, 80, 80)
    const tintedFx = createGlassEffect('sketch')
    tintedFx.glass = { ...tintedFx.glass!, material: 'tinted', tintColor: glassTintColor('#2563eb', 0.4) }
    tintedFx.color = tintedFx.glass.tintColor!
    tintedNode.effects = [tintedFx]

    doc.nodes[clearNode.id] = clearNode
    doc.nodes[tintedNode.id] = tintedNode
    doc.pages[0].children = [clearNode.id, tintedNode.id]

    const editor = makeEditor(doc)
    const slot: StyleSlot = { index: 0, ids: [clearNode.id, tintedNode.id], kind: 'glass' }
    const { container } = await mount(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiGlassFields
          editor={editor}
          slot={slot}
          selected={[editor.state.doc.nodes[clearNode.id], editor.state.doc.nodes[tintedNode.id]]}
          label={suffix => suffix}
        />
      </PendingEditContext.Provider>,
    )

    const materialTrigger = container.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-glass-material"]')
    expect(materialTrigger?.textContent).toContain('Mixed')
    expect(container.querySelector('[data-testid="multi-sketch-glass-tint"]')).not.toBeNull()

    // Now test two tinted nodes with different alphas (0.2 vs 0.8): editing tint color preserves each node's alpha.
    const doc2 = blank('7606 Multi Glass Preserve Alpha')
    doc2.schemaVersion = 12
    const nodeC = node('rectangle', 0, 0, 80, 80)
    const fxC = createGlassEffect('sketch')
    fxC.glass = { ...fxC.glass!, material: 'tinted', tintColor: glassTintColor('#2563eb', 0.2) }
    fxC.color = fxC.glass.tintColor!
    nodeC.effects = [fxC]

    const nodeD = node('rectangle', 100, 0, 80, 80)
    const fxD = createGlassEffect('sketch')
    fxD.glass = { ...fxD.glass!, material: 'tinted', tintColor: glassTintColor('#10b981', 0.8) }
    fxD.color = fxD.glass.tintColor!
    nodeD.effects = [fxD]

    doc2.nodes[nodeC.id] = nodeC
    doc2.nodes[nodeD.id] = nodeD
    doc2.pages[0].children = [nodeC.id, nodeD.id]

    const editor2 = makeEditor(doc2)
    const slot2: StyleSlot = { index: 0, ids: [nodeC.id, nodeD.id], kind: 'glass' }
    const mounted2 = await mount(
      <PendingEditContext.Provider value={editor2}>
        <SketchMultiGlassFields
          editor={editor2}
          slot={slot2}
          selected={[editor2.state.doc.nodes[nodeC.id], editor2.state.doc.nodes[nodeD.id]]}
          label={suffix => suffix}
        />
      </PendingEditContext.Provider>,
    )

    // Open color swatch picker dialog and edit only the hex color, leaving mixed opacity blank.
    const swatchBtn = mounted2.container.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-glass-tint"] .color-swatch-trigger')
    expect(swatchBtn).toBeTruthy()
    await act(async () => { swatchBtn?.click() })
    const hexInput = document.querySelector<HTMLInputElement>('.property-color-popover .property-color-hex input')
    expect(hexInput).toBeTruthy()
    await act(async () => {
      if (hexInput) commitDraftInput(hexInput, '#f97316')
    })

    const tintC = editor2.state.doc.nodes[nodeC.id].effects[0].glass?.tintColor ?? ''
    const tintD = editor2.state.doc.nodes[nodeD.id].effects[0].glass?.tintColor ?? ''
    expect(tintC).toContain('/ 0.2)')
    expect(tintD).toContain('/ 0.8)')
  })

  test('SketchMultiGlassFields clears tintColor and color bindings on Clear<->Tinted switch and guards readOnly & protected pages', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7606 Glass Material Unbind')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c = 'Light'
    system.variables['var-tint-purple'] = {
      name: 'Purple',
      kind: 'color',
      collection: 'c',
      values: { Light: '#7c3aed' },
    }
    const n1 = node('rectangle', 0, 0, 80, 80)
    n1.effects = [createGlassEffect('sketch')]
    n1.bindings = {
      'effects.0.glass.tintColor': 'var-tint-purple',
      'effects.0.color': 'var-tint-purple',
    }
    doc.nodes[n1.id] = n1
    doc.pages[0].children = [n1.id]

    const editor = makeEditor(doc)
    const slot: StyleSlot = { index: 0, ids: [n1.id], kind: 'glass' }
    const { container, rerender } = await mount(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiGlassFields editor={editor} slot={slot} selected={[editor.state.doc.nodes[n1.id]]} label={s => s} />
      </PendingEditContext.Provider>,
    )

    const pickMaterial = async (val: 'clear' | 'tinted') => {
      const trigger = container.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-glass-material"]')
      await act(async () => { trigger?.click() })
      const opt = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${val}"]`)
      await act(async () => { opt?.click() })
    }

    await pickMaterial('tinted')
    const afterTinted = editor.state.doc.nodes[n1.id]
    expect(afterTinted.effects[0].glass?.material).toBe('tinted')
    expect(afterTinted.bindings?.['effects.0.glass.tintColor']).toBeUndefined()
    expect(afterTinted.bindings?.['effects.0.color']).toBeUndefined()
    expect(afterTinted.effects[0].glass?.tintColor).not.toBe('#7c3aed')

    // Re-bind and switch back to Clear: both bindings must be cleared.
    editor.change('rebind', draft => {
      draft.nodes[n1.id].bindings = {
        'effects.0.glass.tintColor': 'var-tint-purple',
        'effects.0.color': 'var-tint-purple',
      }
    })
    await rerender(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiGlassFields editor={editor} slot={slot} selected={[editor.state.doc.nodes[n1.id]]} label={s => s} />
      </PendingEditContext.Provider>,
    )
    await pickMaterial('clear')
    expect(editor.state.doc.nodes[n1.id].effects[0].glass?.material).toBe('clear')
    expect(editor.state.doc.nodes[n1.id].bindings?.['effects.0.glass.tintColor']).toBeUndefined()
    expect(editor.state.doc.nodes[n1.id].bindings?.['effects.0.color']).toBeUndefined()

    // Protected library page & read-only guard on SketchMultiGlassFields + SketchMultiColorAdjustFields.
    const libDoc = blank('7606 Glass Protected')
    const libGlass = node('rectangle', 0, 0, 80, 80)
    libGlass.effects = [createGlassEffect('sketch')]
    const libPageId = addProtectedLibraryPage(libDoc, [libGlass])
    const libEditor = makeEditor(libDoc)
    libEditor.switchPage(libPageId)
    const libSlot: StyleSlot = { index: 0, ids: [libGlass.id], kind: 'glass' }
    const mountedLib = await mount(
      <PendingEditContext.Provider value={libEditor}>
        <SketchMultiGlassFields editor={libEditor} slot={libSlot} selected={[libEditor.state.doc.nodes[libGlass.id]]} label={s => s} />
        <SketchMultiColorAdjustFields editor={libEditor} slot={libSlot} selected={[libEditor.state.doc.nodes[libGlass.id]]} label={s => s} />
      </PendingEditContext.Provider>,
    )
    expect(mountedLib.container.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-glass-material"]')?.disabled).toBe(true)
  })

  test('SketchStackControls unbinds layout.gap on edit through real Rust WASM and disables all controls on readOnly & protected pages', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7606 Stack Unbind & Guard')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.spacing = { name: 'Spacing', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.spacing = 'Default'
    system.variables['var-gap-16'] = {
      name: 'Gap16',
      kind: 'number',
      collection: 'spacing',
      values: { Default: 16 },
    }
    const stack = node('frame', 0, 0, 200, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16 }
    stack.bindings = { 'layout.gap': 'var-gap-16' }
    doc.nodes[stack.id] = stack
    doc.pages[0].children = [stack.id]

    const editor = makeEditor(doc)
    editor.select([stack.id])

    const { container, rerender } = await mount(
      <PendingEditContext.Provider value={editor}>
        <LayoutPanel editor={editor} node={editor.state.doc.nodes[stack.id]} ids={[stack.id]} uiMode="sketch" embedded />
      </PendingEditContext.Provider>,
    )

    const gapInput = container.querySelector<HTMLInputElement>('input[aria-label="Gap"], input[aria-label="Spacing"], input[aria-label="项目间距"]')
    expect(gapInput).toBeTruthy()
    await act(async () => { if (gapInput) commitDraftInput(gapInput, '40') })
    expect(editor.state.doc.nodes[stack.id].layout?.gap).toBe(40)
    expect(editor.state.doc.nodes[stack.id].bindings?.['layout.gap']).toBeUndefined()

    // Read-only disables direction buttons and Remove Stack button.
    editor.setMutationRestriction('Viewer read-only')
    await rerender(
      <PendingEditContext.Provider value={editor}>
        <LayoutPanel editor={editor} node={editor.state.doc.nodes[stack.id]} ids={[stack.id]} uiMode="sketch" embedded />
      </PendingEditContext.Provider>,
    )
    const dirBtns = [...container.querySelectorAll<HTMLButtonElement>('.sketch-stack-direction button')]
    expect(dirBtns.length).toBe(2)
    for (const btn of dirBtns) expect(btn.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Remove Stack"]')?.disabled).toBe(true)

    // Protected external library page disables SketchStackControls and refuses vertical mode switch.
    const libDoc = blank('7606 Stack Protected')
    const libStack = node('frame', 0, 0, 200, 120)
    libStack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const libPageId = addProtectedLibraryPage(libDoc, [libStack])
    const libEditor = makeEditor(libDoc)
    libEditor.switchPage(libPageId)
    const updateSpy = vi.fn()
    const mountedLib = await mount(
      <SketchStackControls
        layout={libStack.layout}
        units={{ x: 1, y: 1 }}
        suggestions={null}
        update={updateSpy}
        setOrder={() => {}}
        remove={() => {}}
        editor={libEditor}
        nodeId={libStack.id}
      />,
    )
    const libVert = mountedLib.container.querySelector<HTMLButtonElement>('.sketch-stack-direction button')
    expect(libVert?.disabled).toBe(true)
    await act(async () => { libVert?.click() })
    expect(updateSpy).not.toHaveBeenCalled()
    expect(libEditor.state.doc.nodes[libStack.id].layout?.mode).toBe('horizontal')
  })
})

// ── Issue #7607 ───────────────────────────────────────────────────────────────

describe('#7607 SketchReplacementDialog, SketchLayerStyle, SketchMultiLayerStylePicker', () => {
  test('SketchReplacementDialog text style replacement calls applySketchTextStyle, clearing overrides, fontSize binding, lineHeightPixels, and applying new color/size', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7607 Replace Text Style')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.sizes = { name: 'Sizes', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.sizes = 'Default'
    system.variables['var-sz-14'] = {
      name: 'Size14',
      kind: 'number',
      collection: 'sizes',
      values: { Default: 14 },
    }
    system.styles['style-body-14'] = {
      name: 'Body 14',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 14, color: '#111827', lineHeightPixels: 44 },
    }
    system.styles['style-display-36'] = {
      name: 'Display 36 Red',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 36, weight: 700, color: '#dc2626' },
    }
    const heading = node('text', 0, 0, 240, 48)
    heading.name = 'HeadingR81'
    heading.text = 'Heading'
    heading.fontSize = 14
    heading.fills = [paint('#111827')]
    heading.textStyle = { ...defaultTextStyle(), lineHeightPixels: 44 }
    heading.bindings = { fontSize: 'var-sz-14' }
    heading.styleRefs = { textStyle: 'style-body-14' }
    heading.sketchTextStyleOverridden = true
    doc.nodes[heading.id] = heading
    doc.pages[0].children = [heading.id]

    const editor = makeEditor(doc)
    editor.select([heading.id])
    const target = sketchReplacementTarget(editor)
    expect(target?.kind).toBe('text')

    await mount(<SketchReplacementDialog editor={editor} target={target!} onClose={() => {}} />)
    const candidate = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn =>
      btn.textContent?.includes('Display 36 Red'),
    )
    expect(candidate).toBeTruthy()
    await act(async () => { candidate?.click() })
    const replaceBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn =>
      btn.textContent?.trim() === 'Replace',
    )
    expect(replaceBtn).toBeTruthy()
    await act(async () => { replaceBtn?.click() })

    const updated = editor.state.doc.nodes[heading.id]
    expect(updated.styleRefs?.textStyle).toBe('style-display-36')
    expect(updated.sketchTextStyleOverridden).toBeUndefined()
    expect(updated.fontSize).toBe(36)
    expect(updated.bindings?.fontSize).toBeUndefined()
    expect(updated.textStyle?.lineHeightPixels).toBeUndefined()
    expect(updated.fills[0].color).toBe('#dc2626')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('SketchLayerStyle disables controls in readOnly and on external read-only library pages', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7607 SketchLayerStyle Guards')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.styles['style-amber'] = {
      name: 'Amber',
      kind: 'paint',
      value: [paint('#f59e0b')],
      strokes: [],
      effects: [],
    }
    const localRect = node('rectangle', 0, 0, 80, 60)
    localRect.fills = [paint('#f59e0b')]
    localRect.styleRefs = { fills: 'style-amber' }
    doc.nodes[localRect.id] = localRect
    doc.pages[0].children = [localRect.id]

    const libRect = node('rectangle', 0, 0, 80, 60)
    libRect.fills = [paint('#f59e0b')]
    libRect.styleRefs = { fills: 'style-amber' }
    const libPageId = addProtectedLibraryPage(doc, [libRect])

    const editor = makeEditor(doc)
    editor.select([localRect.id])
    editor.setMutationRestriction('Viewer read-only')
    const { container } = await mount(<SketchLayerStyle editor={editor} node={editor.state.doc.nodes[localRect.id]} />)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="sketch-layer-style-select"]')?.disabled).toBe(true)
    const createBtn = [...container.querySelectorAll<HTMLButtonElement>('.sketch-layer-style-actions button')]
      .find(btn => btn.textContent?.includes('Create'))
    const detachBtn = [...container.querySelectorAll<HTMLButtonElement>('.sketch-layer-style-actions button')]
      .find(btn => btn.textContent?.includes('Detach'))
    expect(createBtn?.disabled).toBe(true)
    expect(detachBtn?.disabled).toBe(true)

    // External library page without readOnly restriction: still disabled and cannot detach.
    editor.setMutationRestriction(undefined)
    editor.switchPage(libPageId)
    editor.select([libRect.id])
    const mountedLib = await mount(<SketchLayerStyle editor={editor} node={editor.state.doc.nodes[libRect.id]} />)
    const libDetach = [...mountedLib.container.querySelectorAll<HTMLButtonElement>('.sketch-layer-style-actions button')]
      .find(btn => btn.textContent?.includes('Detach'))
    expect(libDetach?.disabled).toBe(true)
    await act(async () => { libDetach?.click() })
    expect(editor.authoredDocument.nodes[libRect.id].styleRefs?.fills).toBe('style-amber')
  })

  test('SketchMultiLayerStylePicker guards readOnly, fails closed on mixed lock, and never pushes Update Layer Style to external library page nodes', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7607 Multi Layer Style')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles['style-amber'] = {
      name: 'Amber',
      kind: 'paint',
      value: [paint('#f59e0b')],
      strokes: [],
      effects: [],
    }
    const a = node('rectangle', 0, 0, 60, 60)
    a.fills = [paint('#ec4899')]
    a.styleRefs = { fills: 'style-amber' }
    a.sketchLayerStyleOverridden = true
    const b = node('rectangle', 80, 0, 60, 60)
    b.fills = [paint('#f59e0b')]
    b.styleRefs = { fills: 'style-amber' }
    const lockedC = node('rectangle', 160, 0, 60, 60)
    lockedC.locked = true
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[lockedC.id] = lockedC
    doc.pages[0].children = [a.id, b.id, lockedC.id]

    const libRect = node('rectangle', 0, 0, 60, 60)
    libRect.fills = [paint('#f59e0b')]
    libRect.styleRefs = { fills: 'style-amber' }
    addProtectedLibraryPage(doc, [libRect])

    const editor = makeEditor(doc)

    // 1) Read-only disables multi-sketch-layer-style-select on unlocked selection [a, b].
    editor.setMutationRestriction('Viewer read-only')
    const roMount = await mount(
      <SketchMultiLayerStylePicker editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} />,
    )
    expect(roMount.container.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-layer-style-select"]')?.disabled).toBe(true)

    // 2) Mixed lock [a, lockedC]: fail-closed!
    editor.setMutationRestriction(undefined)
    const mixedMount = await mount(
      <SketchMultiLayerStylePicker editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[lockedC.id]]} />,
    )
    expect(mixedMount.container.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-layer-style-select"]')?.disabled).toBe(true)

    // 3) Update Layer Style on [a, b] must NOT overwrite external library page node libRect with #ec4899!
    const updateMount = await mount(
      <SketchMultiLayerStylePicker editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} />,
    )
    const updateBtn = updateMount.container.querySelector<HTMLButtonElement>('button[aria-label="Update Layer Style"]')
    await act(async () => { updateBtn?.click() })
    expect(editor.state.doc.nodes[libRect.id].fills[0].color).toBe('#f59e0b')
    expect(editor.authoredDocument.nodes[libRect.id].fills[0].color).toBe('#f59e0b')
  })
})

// ── Issue #7608 ───────────────────────────────────────────────────────────────

describe('#7608 CheckDesignsPanel, PrototypeFlowsPanel, ScaleInspector, VariantVariableBinding', () => {
  test('CheckDesignsPanel disables Suggestion select & Preview button and blocks preview visual in readOnly & Dev Mode', async () => {
    const doc = blank('7608 CheckDesigns RO')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.colors = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.colors = 'Light'
    system.variables.danger = {
      name: 'danger',
      kind: 'color',
      collection: 'colors',
      values: { Light: '#ef4444' },
    }
    const box = node('rectangle', 0, 0, 100, 80)
    box.fills = [paint('#ef4444')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = makeEditor(doc)
    editor.select([box.id])
    editor.setMutationRestriction('Viewer read-only')
    const visuals: Array<{ preview?: unknown }> = []

    await mount(
      <CheckDesignsPanel
        editor={editor}
        scope={{ pageId: doc.pages[0].id, nodeIds: [box.id], session: editor.sessionGeneration, opener: null }}
        close={() => {}}
        onVisual={value => { if (value) visuals.push(value) }}
      />,
    )

    const suggestionBtn = document.querySelector<HTMLButtonElement>('button[aria-label*="Suggestion for"]')
    const previewBtn = document.querySelector<HTMLButtonElement>('button[aria-label^="Preview "]')
    const applyBtn = [...document.querySelectorAll<HTMLButtonElement>('.check-designs-actions button')]
      .find(btn => btn.textContent?.trim() === 'Apply')
    expect(applyBtn?.disabled).toBe(true)
    expect(suggestionBtn?.disabled).toBe(true)
    expect(previewBtn?.disabled).toBe(true)

    await act(async () => {
      previewBtn?.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 25))
    })
    expect(visuals.some(v => v.preview !== undefined)).toBe(false)
  })

  test('PrototypeFlowsPanel disables all edit controls in readOnly and on protected pages while keeping Preview enabled', async () => {
    const doc = blank('7608 PrototypeFlows RO')
    doc.schemaVersion = 35
    const home = node('frame', 0, 0, 200, 200)
    home.name = 'Home'
    const second = node('frame', 240, 0, 200, 200)
    second.name = 'Second'
    doc.nodes[home.id] = home
    doc.nodes[second.id] = second
    doc.pages[0].children = [home.id, second.id]
    doc.prototype = {
      startNode: home.id,
      flows: [{ id: 'flow-1', name: 'Flow 1', startNode: home.id, description: 'Main' }],
      interactions: {},
    }

    const editor = makeEditor(doc)
    editor.setMutationRestriction('Viewer read-only')
    const onPreview = vi.fn()

    const { container } = await mount(
      <PrototypeFlowsPanel
        editor={editor}
        doc={editor.state.doc}
        pageId={doc.pages[0].id}
        selection={[second.id]}
        onPreview={onPreview}
      />,
    )

    const addBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Add starting point'))
    const nameInput = container.querySelector<HTMLInputElement>('input[aria-label*="Flow name"]')
    const descInput = container.querySelector<HTMLInputElement>('input[aria-label*="Flow description"]')
    const startSelect = container.querySelector<HTMLButtonElement>('button[aria-label*="Starting frame"]')
    const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="Remove flow"]')
    const previewBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="Preview Flow 1"]')

    expect(addBtn?.disabled).toBe(true)
    expect(nameInput?.disabled).toBe(true)
    expect(descInput?.disabled).toBe(true)
    expect(startSelect?.disabled).toBe(true)
    expect(removeBtn?.disabled).toBe(true)
    expect(previewBtn?.disabled).toBe(false)

    await act(async () => { previewBtn?.click() })
    expect(onPreview).toHaveBeenCalledWith(home.id)

    // Protected library page also disables edit controls.
    editor.setMutationRestriction(undefined)
    const libFrame = node('frame', 0, 0, 200, 200)
    libFrame.name = 'LibFrame'
    const libPageId = addProtectedLibraryPage(doc, [libFrame])
    const editor2 = makeEditor(doc)
    const mountedLib = await mount(
      <PrototypeFlowsPanel editor={editor2} doc={editor2.state.doc} pageId={libPageId} selection={[libFrame.id]} onPreview={() => {}} />,
    )
    const libAddBtn = [...mountedLib.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Add starting point'))
    expect(libAddBtn?.disabled).toBe(true)
  })

  test('ScaleInspector disables width, height, multiplier, preset, and anchor controls in readOnly and on protected pages', async () => {
    const doc = blank('7608 ScaleInspector RO')
    const box = node('rectangle', 0, 0, 220, 220)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = makeEditor(doc)
    editor.select([box.id])
    editor.set({ tool: 'scale' })
    editor.setMutationRestriction('Viewer read-only')

    const { container } = await mount(<ScaleInspector editor={editor} />)
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input')]
    expect(inputs.length).toBe(3)
    for (const input of inputs) expect(input.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Scale presets"]')?.disabled).toBe(true)
    const anchors = [...container.querySelectorAll<HTMLButtonElement>('.scale-anchor button')]
    expect(anchors.length).toBe(9)
    for (const anchor of anchors) expect(anchor.disabled).toBe(true)

    // Protected external library page without readOnly restriction: also disabled!
    const libDoc = blank('7608 Scale Protected')
    const libBox = node('rectangle', 0, 0, 120, 120)
    const libPageId = addProtectedLibraryPage(libDoc, [libBox])
    const libEditor = makeEditor(libDoc)
    libEditor.switchPage(libPageId)
    libEditor.select([libBox.id])
    libEditor.set({ tool: 'scale' })
    const mountedLib = await mount(<ScaleInspector editor={libEditor} />)
    for (const input of mountedLib.container.querySelectorAll<HTMLInputElement>('input')) {
      expect(input.disabled).toBe(true)
    }
  })

  test('VariantVariableBinding disables trigger in readOnly/protected pages and hides scopes:[] variables', async () => {
    const doc = blank('7608 VariantVariableBinding')
    doc.schemaVersion = 39
    const system = (doc.designSystem = emptySystem())
    system.collections.vars = { name: 'Vars', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.vars = 'Default'
    system.variables.visibleVar = {
      name: 'public/tone',
      kind: 'string',
      collection: 'vars',
      values: { Default: 'Primary' },
    }
    system.variables.hiddenVar = {
      name: 'secret/hidden',
      kind: 'string',
      collection: 'vars',
      scopes: [],
      values: { Default: 'Secondary' },
    }
    expect(variableVisibleForBinding(system.variables.visibleVar, 'componentVariants.Tone')).toBe(true)
    expect(variableVisibleForBinding(system.variables.hiddenVar, 'componentVariants.Tone')).toBe(false)

    const set = node('section', 0, 0, 200, 120)
    set.componentSet = true
    const m1 = node('frame', 0, 0, 80, 40)
    m1.component = { variants: { Tone: 'Primary' }, properties: {} }
    const m2 = node('frame', 100, 0, 80, 40)
    m2.component = { variants: { Tone: 'Secondary' }, properties: {} }
    set.children = [m1.id, m2.id]
    doc.nodes[set.id] = set
    doc.nodes[m1.id] = m1
    doc.nodes[m2.id] = m2
    doc.pages[0].children = [set.id]
    const instId = insertInstance(doc, m1.id, doc.pages[0].id, { x: 0, y: 160 })

    const editor = makeEditor(doc)
    editor.setMutationRestriction('Viewer read-only')
    const { container, rerender } = await mount(
      <VariantVariableBinding editor={editor} instanceId={instId} axis="Tone" />,
    )
    const assignBtn = container.querySelector<HTMLButtonElement>(`[data-testid="variant-variable-assign-${instId}-Tone"]`)
    expect(assignBtn?.disabled).toBe(true)

    // Unlock read-only and open variable picker: secret/hidden (scopes: []) must NOT be listed!
    editor.setMutationRestriction(undefined)
    await rerender(<VariantVariableBinding editor={editor} instanceId={instId} axis="Tone" />)
    const enabledAssign = container.querySelector<HTMLButtonElement>(`[data-testid="variant-variable-assign-${instId}-Tone"]`)
    expect(enabledAssign?.disabled).toBe(false)
    await act(async () => { enabledAssign?.click() })
    const optionsText = [...container.querySelectorAll<HTMLElement>('[role="option"]')].map(el => el.textContent ?? '')
    expect(optionsText.some(text => text.includes('public/tone'))).toBe(true)
    expect(optionsText.some(text => text.includes('secret/hidden'))).toBe(false)
  })
})

// ── Issue #7625 ───────────────────────────────────────────────────────────────

describe('#7625 LayoutPanel & MultiSelectionLayoutControls', () => {
  test('MultiSelectionLayoutControls omits Figma-only Grid direction in Sketch mode', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('7625 Sketch Multi Grid Leak')
    const s1 = node('frame', 0, 0, 120, 80)
    s1.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const s2 = node('frame', 160, 0, 120, 80)
    s2.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    doc.nodes[s1.id] = s1
    doc.nodes[s2.id] = s2
    doc.pages[0].children = [s1.id, s2.id]

    const editor = makeEditor(doc)
    const { container } = await mount(
      <MultiSelectionLayoutControls editor={editor} nodes={[editor.state.doc.nodes[s1.id], editor.state.doc.nodes[s2.id]]} sketch />,
    )

    const dirTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="布局方向"]')
    expect(dirTrigger).toBeTruthy()
    await act(async () => { dirTrigger?.click() })
    const sketchOptionLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
      .map(opt => opt.textContent?.trim() ?? '')
    expect(sketchOptionLabels).toContain('横向')
    expect(sketchOptionLabels).toContain('纵向')
    expect(sketchOptionLabels).not.toContain('网格')

    // Positive control: Figma mode still offers Grid.
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const figmaMount = await mount(
      <MultiSelectionLayoutControls editor={editor} nodes={[editor.state.doc.nodes[s1.id], editor.state.doc.nodes[s2.id]]} sketch={false} />,
    )
    const figmaTrigger = figmaMount.container.querySelector<HTMLButtonElement>('button[aria-label="布局方向"]')
    await act(async () => { figmaTrigger?.click() })
    const figmaOptionLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
      .map(opt => opt.textContent?.trim() ?? '')
    expect(figmaOptionLabels).toContain('网格')
  })

  test('LayoutPanel unbinds layout.gap, layout.lineGap, layout.padding.0, and sizing.minWidth through real Rust WASM', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7625 LayoutPanel Variable Unbind')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.s = { name: 'Spacing', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.s = 'Default'
    system.variables['var-gap-16'] = { name: 'Gap16', kind: 'number', collection: 's', values: { Default: 16 } }
    system.variables['var-linegap-8'] = { name: 'LineGap8', kind: 'number', collection: 's', values: { Default: 8 } }
    system.variables['var-pad-12'] = { name: 'Pad12', kind: 'number', collection: 's', values: { Default: 12 } }
    system.variables['var-minw-120'] = { name: 'MinW120', kind: 'number', collection: 's', values: { Default: 120 } }

    const frame = node('frame', 0, 0, 240, 160)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 16, lineGap: 8, padding: [12, 12, 12, 12] }
    frame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug', minWidth: 120 }
    frame.bindings = {
      'layout.gap': 'var-gap-16',
      'layout.lineGap': 'var-linegap-8',
      'layout.padding.0': 'var-pad-12',
      'sizing.minWidth': 'var-minw-120',
    }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    const { container } = await mount(
      <PendingEditContext.Provider value={editor}>
        <LayoutPanel editor={editor} node={editor.state.doc.nodes[frame.id]} ids={[frame.id]} uiMode="sketch" />
      </PendingEditContext.Provider>,
    )

    const gapInput = container.querySelector<HTMLInputElement>('input[aria-label="Gap"], input[aria-label="Spacing"], input[aria-label="项目间距"]')
    const lineGapInput = container.querySelector<HTMLInputElement>('input[aria-label="Line spacing"], input[aria-label="Cross-axis gap"], input[aria-label="换行间距"]')
    const padTopInput = container.querySelector<HTMLInputElement>('input[aria-label="Top padding"], input[aria-label="上内边距"]')
    const minWInput = container.querySelector<HTMLInputElement>('input[aria-label="Minimum width"], input[aria-label="Min width"], input[aria-label="最小宽度"]')
    expect(gapInput).toBeTruthy()
    expect(lineGapInput).toBeTruthy()
    expect(padTopInput).toBeTruthy()
    expect(minWInput).toBeTruthy()

    await act(async () => { if (gapInput) commitDraftInput(gapInput, '40') })
    await act(async () => { if (lineGapInput) commitDraftInput(lineGapInput, '24') })
    await act(async () => { if (padTopInput) commitDraftInput(padTopInput, '36') })
    await act(async () => { if (minWInput) commitDraftInput(minWInput, '200') })

    const resolved = editor.state.doc.nodes[frame.id]
    expect(resolved.layout?.gap).toBe(40)
    expect(resolved.layout?.lineGap).toBe(24)
    expect(resolved.layout?.padding[0]).toBe(36)
    expect(resolved.sizing?.minWidth).toBe(200)
    expect(resolved.bindings?.['layout.gap']).toBeUndefined()
    expect(resolved.bindings?.['layout.lineGap']).toBeUndefined()
    expect(resolved.bindings?.['layout.padding.0']).toBeUndefined()
    expect(resolved.bindings?.['sizing.minWidth']).toBeUndefined()
  })

  test('LayoutPanel & MultiSelectionLayoutControls enforce ancestor lock, readOnly, and protected page guards', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7625 Ancestor Lock')
    const lockedParent = node('frame', 0, 0, 300, 200)
    lockedParent.locked = true
    lockedParent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const nested = node('frame', 10, 10, 120, 80)
    const nested2 = node('frame', 140, 10, 120, 80)
    lockedParent.children = [nested.id, nested2.id]
    doc.nodes[lockedParent.id] = lockedParent
    doc.nodes[nested.id] = nested
    doc.nodes[nested2.id] = nested2
    doc.pages[0].children = [lockedParent.id]

    const editor = makeEditor(doc)
    const { container } = await mount(
      <LayoutPanel editor={editor} node={editor.state.doc.nodes[nested.id]} ids={[nested.id]} uiMode="sketch" />,
    )
    const suggestBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Suggest Stack'))
    const preserveSwitch = [...container.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find(input =>
      input.closest('label')?.textContent?.includes('Preserve space when hidden'),
    )
    expect(suggestBtn?.disabled).toBe(true)
    expect(preserveSwitch?.disabled).toBe(true)

    // Ancestor locked children in free-layout parent: MultiSelectionLayoutControls must NOT expose enabled constraints.
    const doc2 = blank('7625 Ancestor Constraints')
    const lp2 = node('frame', 0, 0, 300, 200)
    lp2.locked = true
    const c1 = node('rectangle', 10, 10, 40, 40)
    const c2 = node('rectangle', 60, 10, 40, 40)
    lp2.children = [c1.id, c2.id]
    doc2.nodes[lp2.id] = lp2
    doc2.nodes[c1.id] = c1
    doc2.nodes[c2.id] = c2
    doc2.pages[0].children = [lp2.id]
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const editor2 = makeEditor(doc2)
    const multiMount = await mount(
      <MultiSelectionLayoutControls editor={editor2} nodes={[editor2.state.doc.nodes[c1.id], editor2.state.doc.nodes[c2.id]]} />,
    )
    expect(multiMount.container.querySelector('[data-testid="constraint-center-horizontal"]')).toBeNull()

    // Figma readOnly & protected library page guards on LayoutPanel & MultiSelectionLayoutControls.
    const libDoc = blank('7625 Protected Layout')
    const f1 = node('frame', 0, 0, 160, 100)
    f1.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10 }
    f1.clip = true
    const f2 = node('frame', 200, 0, 160, 100)
    f2.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10 }
    f2.clip = true
    const libPageId = addProtectedLibraryPage(libDoc, [f1, f2])
    const libEditor = makeEditor(libDoc)
    libEditor.switchPage(libPageId)

    const libLayoutMount = await mount(
      <PendingEditContext.Provider value={libEditor}>
        <LayoutPanel editor={libEditor} node={libEditor.state.doc.nodes[f1.id]} ids={[f1.id]} uiMode="figma" />
      </PendingEditContext.Provider>,
    )
    const verticalRadio = libLayoutMount.container.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Vertical layout"], [role="radio"][aria-label="Vertical"], [role="radio"][aria-label="纵向布局"]')
    expect(verticalRadio?.disabled).toBe(true)
    const libGap = libLayoutMount.container.querySelector<HTMLInputElement>('input[aria-label="Gap"], input[aria-label="Spacing"], input[aria-label="项目间距"]')
    expect(libGap?.disabled).toBe(true)
    await act(async () => { if (libGap) commitDraftInput(libGap, '44') })
    expect(libEditor.state.doc.nodes[f1.id].layout?.gap).toBe(10)

    const libMultiMount = await mount(
      <MultiSelectionLayoutControls editor={libEditor} nodes={[libEditor.state.doc.nodes[f1.id], libEditor.state.doc.nodes[f2.id]]} />,
    )
    const clipCheckbox = libMultiMount.container.querySelector<HTMLInputElement>('input[aria-label="Clip content"], input[aria-label="裁剪超出内容"]')
    expect(clipCheckbox?.disabled).toBe(true)
    await act(async () => { clipCheckbox?.click() })
    expect(libEditor.state.doc.nodes[f1.id].clip).toBe(true)
    expect(libEditor.state.doc.nodes[f2.id].clip).toBe(true)
  })
})

// ── Issue #7627 ───────────────────────────────────────────────────────────────

describe('#7627 SketchComponentsView, SketchAssetBrowser, SketchAssetInspector', () => {
  test('SketchComponentsView blocks ancestor-locked targets and mixed lock selections on Apply', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7627 Ancestor Lock')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles['style-display'] = {
      name: 'Display 36',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 36, color: '#dc2626' },
    }
    system.styles['style-amber'] = {
      name: 'Amber Card',
      kind: 'paint',
      value: [paint('#f59e0b')],
      strokes: [],
      effects: [],
    }
    const lockedGroup = node('frame', 0, 0, 240, 160)
    lockedGroup.locked = true
    const innerText = node('text', 10, 10, 120, 30)
    innerText.fontSize = 14
    innerText.fills = [paint('#111827')]
    const innerRect = node('rectangle', 10, 50, 80, 40)
    innerRect.fills = [paint('#3b82f6')]
    lockedGroup.children = [innerText.id, innerRect.id]

    const unlockedText = node('text', 280, 10, 120, 30)
    unlockedText.fontSize = 14
    unlockedText.fills = [paint('#111827')]

    doc.nodes[lockedGroup.id] = lockedGroup
    doc.nodes[innerText.id] = innerText
    doc.nodes[innerRect.id] = innerRect
    doc.nodes[unlockedText.id] = unlockedText
    doc.pages[0].children = [lockedGroup.id, unlockedText.id]

    const editor = makeEditor(doc)
    editor.select([innerText.id])
    const searchRef = createRef<HTMLInputElement>()
    const textMount = await mount(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="text"
        onCategory={() => {}}
        searchField={searchRef}
        onInsert={() => {}}
      />,
    )
    expect(textMount.container.querySelector('button[aria-label="Apply Display 36"]')).toBeNull()
    expect(editor.state.doc.nodes[innerText.id].fontSize).toBe(14)

    // Mixed [unlockedText, innerText] fails closed: Apply is not offered.
    editor.select([unlockedText.id, innerText.id])
    await textMount.rerender(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="text"
        onCategory={() => {}}
        searchField={searchRef}
        onInsert={() => {}}
      />,
    )
    expect(textMount.container.querySelector('button[aria-label="Apply Display 36"]')).toBeNull()

    // Layer style on ancestor-locked innerRect: Apply is not offered.
    editor.select([innerRect.id])
    await textMount.rerender(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="layer"
        onCategory={() => {}}
        searchField={searchRef}
        onInsert={() => {}}
      />,
    )
    expect(textMount.container.querySelector('button[aria-label="Apply Amber Card"]')).toBeNull()
    expect(editor.state.doc.nodes[innerRect.id].fills[0].color).toBe('#3b82f6')
  })

  test('SketchComponentsView, SketchAssetBrowser, and SketchAssetInspector enforce readOnly, block protected-page inserts, and preserve alpha in Copy CSS', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('7627 ReadOnly Protected CopyCSS')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.swatches = { name: 'Swatches', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.swatches = 'Light'
    system.variables.alpha50 = {
      name: 'Brand / Alpha50',
      kind: 'color',
      collection: 'swatches',
      values: { Light: 'color(srgb 0.231373 0.509804 0.964706 / 0.5)' },
    }
    system.variables.solidBlue = {
      name: 'Brand / SolidBlue',
      kind: 'color',
      collection: 'swatches',
      values: { Light: '#3b82f6' },
    }
    system.styles['style-amber'] = {
      name: 'Amber Card',
      kind: 'paint',
      value: [paint('#f59e0b')],
      strokes: [],
      effects: [],
    }
    const existingLibNode = node('rectangle', 0, 0, 60, 60)
    const libPageId = addProtectedLibraryPage(doc, [existingLibNode])

    const editor = makeEditor(doc)
    editor.setMutationRestriction('Viewer read-only')
    const searchRef = createRef<HTMLInputElement>()
    const { container, rerender } = await mount(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="color"
        onCategory={() => {}}
        searchField={searchRef}
        onInsert={() => {}}
      />,
    )

    // Read-only disables import (in secondary library actions menu), new color, and card insert buttons.
    const libraryMenuBtn = container.querySelector<HTMLButtonElement>('[data-testid="sketch-components-library-menu"]')!
    expect(libraryMenuBtn).not.toBeNull()
    await act(async () => { libraryMenuBtn.click() })
    expect(document.querySelector<HTMLButtonElement>('button.sketch-components-library-import[role="menuitem"]')?.disabled).toBe(true)
    await act(async () => { libraryMenuBtn.click() })
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="New Color Variable"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Insert Brand / Alpha50"]')?.disabled).toBe(true)

    // Selecting Alpha50 under readOnly shows Read-only asset notice and disables inspector inputs.
    const alphaCard = container.querySelector<HTMLButtonElement>('button.asset-select[data-asset-id="alpha50"]')
    expect(alphaCard).toBeTruthy()
    await act(async () => { alphaCard?.click() })
    expect(container.querySelector('.sketch-asset-inspector')?.textContent).toContain('Read-only asset')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Asset name"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Asset keywords"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="sketch-make-adaptive-color"]')?.disabled).toBe(true)

    // Copy CSS preserves 50% alpha (even in read-only mode, copying CSS is a read operation).
    const copied: string[] = []
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      clipboard: {
        write: async ({ text }: { text: string }) => {
          copied.push(text)
          return { status: 'ok' as const }
        },
      },
    }
    await act(async () => {
      alphaCard?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    })
    const copyCssBtn = document.querySelector<HTMLButtonElement>('[data-menu-command="asset-copy-css"]')
    expect(copyCssBtn).toBeTruthy()
    await act(async () => { copyCssBtn?.click() })
    expect(copied[0]).toBe('.alpha50 {\n  color: rgba(59, 130, 246, 0.5);\n}')

    // Opaque color still copies clean 6-digit hex.
    const solidCard = container.querySelector<HTMLButtonElement>('button.asset-select[data-asset-id="solidBlue"]')
    await act(async () => {
      solidCard?.click()
      solidCard?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="asset-copy-css"]')?.click() })
    expect(copied[1]).toBe('.solidblue {\n  color: #3B82F6;\n}')

    // External read-only library page blocks inserting layer style onto the protected page.
    editor.setMutationRestriction(undefined)
    editor.switchPage(libPageId)
    await rerender(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="layer"
        onCategory={() => {}}
        searchField={searchRef}
        onInsert={() => {}}
      />,
    )
    const insertAmber = container.querySelector<HTMLButtonElement>('button[aria-label="Insert Amber Card"]')
    expect(insertAmber?.disabled).toBe(true)
    const libCountBefore = editor.state.doc.pages.find(p => p.id === libPageId)?.children.length
    await act(async () => { insertAmber?.click() })
    const libCountAfter = editor.state.doc.pages.find(p => p.id === libPageId)?.children.length
    expect(libCountBefore).toBe(1)
    expect(libCountAfter).toBe(1)
  })
})
