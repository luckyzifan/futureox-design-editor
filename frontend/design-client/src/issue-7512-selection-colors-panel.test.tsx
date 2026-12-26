// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, validateDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { resetSelectionColorOverrides, selectionColors } from './selection-colors'
import { SelectionColorsPanel } from './SelectionColorsPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mountPanel(editor: Editor) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={editor}>
        <SelectionColorsPanel editor={editor} />
      </PendingEditContext.Provider>,
    )
  })
  return host
}

describe('#7512 Selection Colors extended variable reset, lock/read-only guards, single-leaf/editable gradients, and solid/stop isolation', () => {
  test('1. resetSelectionColorOverrides resolves active Extended Variable Collection overrides (both default and non-default frame modes)', () => {
    const doc = blank('Extended Var Reset')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.primitives = { name: 'Primitives', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections.brandExt = {
      name: 'BrandExt',
      modes: ['Default', 'HighContrast'],
      defaultMode: 'Default',
      extendsCollectionId: 'primitives',
      overrides: {
        brandPrimary: { Default: '#14532d', HighContrast: '#052e16' },
      },
    }
    sys.activeModes = { primitives: 'Light' }
    sys.variables.brandPrimary = {
      name: 'brand/primary',
      kind: 'color',
      collection: 'primitives',
      values: { Light: '#2563eb', Dark: '#60a5fa' },
    }

    const frame = node('frame', 0, 0, 200, 120)
    frame.fills = []
    frame.variableModes = { brandExt: 'Default' }
    const rect = node('rectangle', 10, 10, 80, 40)
    rect.fills = [paint('#ff00ff')]
    rect.bindings = { 'fills.0.color': 'brandPrimary' }
    frame.children = [rect.id]
    doc.nodes = { [frame.id]: frame, [rect.id]: rect }
    doc.pages[0].children = [frame.id]

    const groups = selectionColors(doc, [frame.id], { separateVariables: true })
    const group = groups.find(entry => entry.variable === 'brandPrimary')
    expect(group).toBeDefined()
    if (!group) return

    resetSelectionColorOverrides(doc, doc.nodes[rect.id], group.uses)
    expect(doc.nodes[rect.id].fills[0].color).toBe('#14532d')

    // Non-default extended mode also resolves accurately.
    doc.nodes[frame.id].variableModes = { brandExt: 'HighContrast' }
    doc.nodes[rect.id].fills[0].color = '#ff00ff'
    resetSelectionColorOverrides(doc, doc.nodes[rect.id], group.uses)
    expect(doc.nodes[rect.id].fills[0].color).toBe('#052e16')
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('2. Sketch locked selection disables inputs/buttons (no boolean inversion) and Figma readOnly / protected page disables all edit triggers', async () => {
    // 2a. Sketch mode with two locked rectangles
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Locked Sketch Panel')
    const a = node('rectangle', 0, 0, 60, 40)
    a.locked = true
    a.fills = [paint('#ff0000')]
    const b = node('rectangle', 80, 0, 60, 40)
    b.locked = true
    b.fills = [paint('#ff0000')]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const sketchEd = new Editor(doc)
    editors.push(sketchEd)
    sketchEd.select([a.id, b.id])
    const sketchView = await mountPanel(sketchEd)
    const opacityInput = sketchView.querySelector<HTMLInputElement>('input[aria-label="Selection color opacity"]')
    const swatchBtn = sketchView.querySelector<HTMLButtonElement>('.selection-color-row button.color-swatch-trigger')
    const hexInput = sketchView.querySelector<HTMLInputElement>('.selection-color-row input.color-readout')
    expect(opacityInput).not.toBeNull()
    expect(opacityInput?.disabled).toBe(true)
    expect(swatchBtn?.disabled).toBe(true)
    expect(hexInput?.disabled).toBe(true)

    await act(async () => root?.unmount())
    root = undefined
    host?.remove()

    // 2b. Figma mode with editor.readOnly (setMutationRestriction)
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const figmaDoc = blank('ReadOnly Figma Panel')
    const r1 = node('rectangle', 0, 0, 60, 40)
    r1.fills = [paint('#3366ff')]
    const r2 = node('rectangle', 80, 0, 60, 40)
    r2.fills = [paint('#3366ff')]
    figmaDoc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    figmaDoc.pages[0].children = [r1.id, r2.id]

    const figmaEd = new Editor(figmaDoc)
    editors.push(figmaEd)
    figmaEd.select([r1.id, r2.id])
    figmaEd.setMutationRestriction('Read-only')
    const figmaView = await mountPanel(figmaEd)
    const figmaSwatch = figmaView.querySelector<HTMLButtonElement>('.selection-color-row button.color-swatch-trigger')
    const figmaHex = figmaView.querySelector<HTMLInputElement>('.selection-color-row input.color-readout')
    expect(figmaSwatch).not.toBeNull()
    expect(figmaSwatch?.disabled).toBe(true)
    expect(figmaHex?.disabled).toBe(true)

    await act(async () => root?.unmount())
    root = undefined
    host?.remove()

    // 2c. Protected external library page disables all edit triggers in Figma mode
    const libDoc = blank('Protected Page Panel')
    libDoc.schemaVersion = 4
    const libPage = { id: uid(), name: 'ExtLib', children: [] as string[], background: '#ffffff' }
    libDoc.pages.push(libPage)
    const lr1 = node('rectangle', 0, 0, 40, 40)
    lr1.fills = [paint('#aa2200')]
    const lr2 = node('rectangle', 60, 0, 40, 40)
    lr2.fills = [paint('#aa2200')]
    libDoc.nodes = { [lr1.id]: lr1, [lr2.id]: lr2 }
    libPage.children = [lr1.id, lr2.id]
    libDoc.designSystem = emptySystem()
    libDoc.designSystem.libraries.l1 = {
      name: 'Kit', version: 1, digest: 'd', pageId: libPage.id,
      componentIds: [], nodeMap: {},
    }
    const libEd = new Editor(libDoc)
    editors.push(libEd)
    libEd.set({ page: libPage.id, selection: [lr1.id, lr2.id] })
    const libView = await mountPanel(libEd)
    expect(libView.querySelector<HTMLButtonElement>('.selection-color-row button.color-swatch-trigger')?.disabled).toBe(true)
  })

  test('3. Hides Selection Colors for a single plain gradient leaf, and makes gradient rows interactively editable when shown', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Gradient Panel')
    const gradA = node('rectangle', 0, 0, 80, 40)
    gradA.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    const gradB = node('rectangle', 100, 0, 80, 40)
    gradB.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    doc.nodes = { [gradA.id]: gradA, [gradB.id]: gradB }
    doc.pages[0].children = [gradA.id, gradB.id]

    const editor = new Editor(doc)
    editors.push(editor)

    // Single plain gradient leaf -> Selection Colors must NOT render (#4649 / #7512).
    editor.select([gradA.id])
    const view = await mountPanel(editor)
    expect(view.querySelector('section[aria-label="Selection colors"]')).toBeNull()

    // Multi-select two gradient leaves -> shows 1 interactive gradient row with <button> swatch.
    await act(async () => { editor.select([gradA.id, gradB.id]) })
    const gradRow = view.querySelector<HTMLElement>('.selection-gradient-row')
    expect(gradRow).not.toBeNull()
    const trigger = gradRow?.querySelector<HTMLButtonElement>('button.selection-gradient-swatch')
    expect(trigger).not.toBeNull()
    expect(trigger?.tagName).toBe('BUTTON')
    expect(gradRow?.querySelectorAll('button').length).toBeGreaterThanOrEqual(2)

    // Click gradient swatch -> opens GradientPaintDialog and edits angle on both layers!
    await act(async () => { trigger?.click() })
    const angleInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Gradient angle"]')
    expect(angleInput).not.toBeNull()
    await act(async () => {
      if (!angleInput) return
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(angleInput, '90')
      angleInput.dispatchEvent(new Event('input', { bubbles: true }))
      angleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.nodes[gradA.id].fills[0].angle).toBe(90)
    expect(editor.state.doc.nodes[gradB.id].fills[0].angle).toBe(90)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[gradA.id].fills[0].angle).toBe(0)
    expect(editor.state.doc.nodes[gradB.id].fills[0].angle).toBe(0)
  })

  test('4. In Figma mode, editing solid #ff0000 row does NOT silently mutate a co-selected #ff0000 -> #0000ff gradient stop', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Solid vs Gradient Stop Isolation')
    const solidRed = node('rectangle', 0, 0, 80, 40)
    solidRed.fills = [paint('#ff0000')]
    const gradRedBlue = node('rectangle', 100, 0, 80, 40)
    gradRedBlue.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    doc.nodes = { [solidRed.id]: solidRed, [gradRedBlue.id]: gradRedBlue }
    doc.pages[0].children = [solidRed.id, gradRedBlue.id]

    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([solidRed.id, gradRedBlue.id])
    const view = await mountPanel(editor)

    const redRow = [...view.querySelectorAll<HTMLElement>('.selection-color-row')].find(
      row => row.dataset.selectionColor === '#ff0000',
    )
    expect(redRow).not.toBeNull()
    expect(redRow?.querySelector('.selection-color-count')?.textContent).toBe('1')
    expect(view.querySelector('.selection-gradient-row')).not.toBeNull()

    const hexInput = redRow?.querySelector<HTMLInputElement>('input.color-readout')
    expect(hexInput).not.toBeNull()
    await act(async () => {
      if (!hexInput) return
      hexInput.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(hexInput, '#00ff00')
      hexInput.dispatchEvent(new Event('input', { bubbles: true }))
      hexInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    expect(editor.state.doc.nodes[solidRed.id].fills[0].color).toBe('#00ff00')
    expect(editor.state.doc.nodes[gradRedBlue.id].fills[0].stops[0].color).toBe('#ff0000')
    expect(editor.state.doc.nodes[gradRedBlue.id].fills[0].stops[1].color).toBe('#0000ff')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})
