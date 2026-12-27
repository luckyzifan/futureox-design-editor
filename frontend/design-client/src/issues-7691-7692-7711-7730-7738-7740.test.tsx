// @vitest-environment jsdom
// Regression tests for Client UI issues #7691, #7692, #7711, #7730, #7738, and #7740.
// Scope: Vitest + jsdom React component mounts + real Editor/WASM document transactions.
// No packaged Electron window or live GPU frame is claimed here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ColorPanel } from './ColorPanel'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { EasingControls } from './EasingControls'
import { ExportRegionPicker } from './ExportRegionPicker'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PaintEditor } from './PaintEditor'
import { ShaderControls } from './ShaderControls'
import { DocumentGeneralSettings, SketchDocumentLibraries } from './SketchDocumentSettingsPanels'
import {
  SketchAppearancePreviewToggle,
  removeSwatches,
  setSketchAppearancePreview,
} from './SketchSwatchActions'
import { defaultColorSettings } from './color'
import { insertInstance } from './components'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import * as exportMod from './export'
import { ExportOwner } from './export-ownership'
import { setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import type { Easing } from './animation'
import { blank, effect, node, paint, uid, validateDocument, type Bounds, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { defaultShaderDefinition, type ShaderDefinition } from './shader-model'
import {
  isSketchDocumentLibraryDisabled,
  setSketchDocumentLibraryDisabledInDraft,
} from './sketch-document-settings'
import { resetSketchLibraryRegistry } from './sketch-library-registry'
import { installTestGlobals } from './test-dom'

const stylesCss = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')

const historyMocks = vi.hoisted(() => ({
  route: 'local' as const,
  list: vi.fn(),
  load: vi.fn(),
  restore: vi.fn(),
  labelRevision: vi.fn(),
}))
vi.mock('./document-history', () => ({
  createDocumentHistory: () => historyMocks,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Root[] = []

function makeEditor(doc = blank('UI Batch 3')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function createMount() {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, root }
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function makePointerEvent(
  type: string,
  init: { pointerId?: number; clientX?: number; clientY?: number; button?: number; isPrimary?: boolean } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  })
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    isPrimary: { value: init.isPrimary ?? true },
  })
  return event
}

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  setFigmaDevMode(false)
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  installTestGlobals({ ResizeObserver: ResizeObserverStub })
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.releasePointerCapture = () => {}
  historyMocks.list.mockReset()
  historyMocks.load.mockReset()
  historyMocks.restore.mockReset()
  historyMocks.labelRevision.mockReset()
})

afterEach(async () => {
  for (const r of roots.splice(0)) {
    await act(async () => { r.unmount() })
  }
  for (const ed of editors.splice(0)) ed.dispose()
  resetSketchLibraryRegistry()
  setFigmaDevMode(false)
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#7691 ShaderControls read-only propagation, pending-edits, English errors, and color-row CSS', () => {
  function makeShaderWithUniforms(): ShaderDefinition {
    return {
      ...defaultShaderDefinition('shader-7691', 'Plasma'),
      uniforms: [
        { key: 'speed', label: 'Speed', type: 'float', value: 1.5, min: 0, max: 10, step: 0.1 },
        { key: 'invert', label: 'Invert', type: 'bool', value: false },
        { key: 'tint', label: 'Tint', type: 'color', value: '#3b82f6' },
      ],
    }
  }

  test('Inspector and PaintEditor propagate read-only/lock disabled state to ShaderControls including explicit ColorInput disabled', async () => {
    const doc = blank('Shader ReadOnly')
    const card = node('rectangle', 10, 10, 160, 100)
    card.name = 'ShaderCard'
    const fillShader = makeShaderWithUniforms()
    const effectShader = makeShaderWithUniforms()
    card.fills = [{ ...paint('#ffffff', 'shader'), shader: fillShader }]
    card.effects = [{ ...effect('shader'), shader: effectShader }]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]

    const editor = makeEditor(doc)
    editor.select([card.id])
    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')

    // 1. PaintEditor read-only mount
    const { host: paintHost, root: paintRoot } = createMount()
    await act(async () => {
      paintRoot.render(
        <PendingEditContext.Provider value={editor}>
          <PaintEditor editor={editor} nodeId={card.id} value={card.fills[0]} maxImagePixels={4_000_000} onChange={() => {}} />
        </PendingEditContext.Provider>,
      )
    })
    const paintName = paintHost.querySelector<HTMLInputElement>('input[aria-label="着色器名称"]')!
    const paintTextarea = paintHost.querySelector<HTMLTextAreaElement>('textarea[aria-label="着色器源码 (WGSL)"]')!
    const paintApply = [...paintHost.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '应用着色器源码')!
    const paintBool = paintHost.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Invert"]')!
    const paintColorBtn = paintHost.querySelector<HTMLButtonElement>('.shader-uniform-field button.color-swatch-trigger')!
    const paintColorHex = paintHost.querySelector<HTMLInputElement>('.shader-uniform-field input[aria-label="Tint"]')!
    expect(paintName.disabled).toBe(true)
    expect(paintTextarea.disabled).toBe(true)
    expect(paintApply.disabled).toBe(true)
    expect(paintBool.disabled).toBe(true)
    expect(paintColorBtn.hasAttribute('disabled')).toBe(true)
    expect(paintColorBtn.disabled).toBe(true)
    expect(paintColorHex.disabled).toBe(true)

    // 2. Inspector effects shader mount in read-only Figma mode
    const { host: inspHost, root: inspRoot } = createMount()
    await act(async () => {
      inspRoot.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const effectsSection = inspHost.querySelector<HTMLElement>('[data-property-section="effects"]')!
    expect(effectsSection).not.toBeNull()
    const effName = effectsSection.querySelector<HTMLInputElement>('input[aria-label="着色器名称"]')!
    const effTextarea = effectsSection.querySelector<HTMLTextAreaElement>('textarea[aria-label="着色器源码 (WGSL)"]')!
    const effBool = effectsSection.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Invert"]')!
    const effColorBtn = effectsSection.querySelector<HTMLButtonElement>('.shader-uniform-field button.color-swatch-trigger')!
    expect(effName.disabled).toBe(true)
    expect(effTextarea.disabled).toBe(true)
    expect(effBool.disabled).toBe(true)
    expect(effColorBtn.hasAttribute('disabled')).toBe(true)
  })

  test('WGSL textarea registers pending edits, commits/blocks via commitPendingEdits, and translates errors in English', async () => {
    const doc = blank('Shader Pending')
    const card = node('rectangle', 0, 0, 120, 80)
    const initial = makeShaderWithUniforms()
    card.fills = [{ ...paint('#ffffff', 'shader'), shader: initial }]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const editor = makeEditor(doc)
    editor.select([card.id])

    const { host, root } = createMount()
    const renderControls = async (shader: ShaderDefinition) => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <ShaderControls
              shader={shader}
              onChange={next => {
                editor.update([card.id], target => {
                  target.fills[0] = { ...target.fills[0], shader: next }
                }, '修改着色器')
              }}
            />
          </PendingEditContext.Provider>,
        )
      })
    }

    await renderControls(initial)
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="着色器源码 (WGSL)"]')!
    expect(hasPendingEdits(editor)).toBe(false)

    // Invalid WGSL marks pending edit, blocks commitPendingEdits, and renders translated English error.
    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
    await act(async () => { setFieldValue(textarea, 'fn broken() {}') })
    expect(hasPendingEdits(editor)).toBe(true)

    let committed = true
    await act(async () => { committed = commitPendingEdits(editor) })
    expect(committed).toBe(false)
    const enErr = host.querySelector<HTMLElement>('[data-testid="shader-error"]')!
    expect(enErr).not.toBeNull()
    expect(enErr.textContent).toContain('@fragment')
    expect(enErr.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // Valid WGSL commits through commitPendingEdits and clears pending state.
    const validWgsl = `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n  return vec4<f32>(uv.x, 0.25, 0.75, 1.0);\n}`
    await act(async () => { setFieldValue(textarea, validWgsl) })
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => { committed = commitPendingEdits(editor) })
    expect(committed).toBe(true)
    expect(hasPendingEdits(editor)).toBe(false)
    expect(editor.authoredDocument.nodes[card.id].fills[0].shader?.source).toBe(validWgsl)
    expect(host.querySelector('[data-testid="shader-error"]')).toBeNull()

    // Dedicated CSS rules isolate .shader-uniform-field label and ColorInput swatch.
    expect(stylesCss).toMatch(/\.shader-uniform-field\s*\{[^}]*display:\s*grid;[^}]*gap:\s*8px;/s)
    expect(stylesCss).toMatch(/\.shader-uniform-field\s*>\s*\.color-input\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;/s)
  })
})

describe('#7692 SketchSwatchActions read-only preview toggle, locked/protected-page guards, and effect color unbinding', () => {
  const SW1 = '11111111-1111-4111-8111-111111111111'
  const SW2 = '22222222-2222-4222-8222-222222222222'

  function makeSwatchDoc() {
    const doc = blank('Swatches 7692')
    doc.schemaVersion = 4
    const sys = emptySystem()
    sys.collections.SketchColors = { name: 'Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.variables[SW1] = {
      name: 'Brand Red',
      collection: 'SketchColors',
      kind: 'color',
      values: { Light: '#ef4444', Dark: '#f87171' },
    }
    sys.variables[SW2] = {
      name: 'Shadow Ink',
      collection: 'SketchColors',
      kind: 'color',
      values: { Light: '#1e293b', Dark: '#0f172a' },
    }
    sys.sketchContainers = {
      sketchSwatchVariables: { [SW1]: SW1, [SW2]: SW2 },
    }
    const libPageId = uid()
    sys.libraries['ext-lib'] = {
      name: 'External Kit',
      version: 1,
      digest: 'a'.repeat(64),
      pageId: libPageId,
      nodeMap: {},
      componentIds: [],
    }
    doc.designSystem = sys

    const lockedBox = node('rectangle', 0, 0, 80, 60)
    lockedBox.name = 'LockedBox'
    lockedBox.locked = true
    lockedBox.fills = [paint('#000000')]
    lockedBox.bindings = { 'fills.0.color': SW1 }

    const shadowBox = node('rectangle', 100, 0, 80, 60)
    shadowBox.name = 'ShadowBox'
    shadowBox.fills = [paint('#ffffff')]
    shadowBox.effects = [{ ...effect('shadow'), color: '#000000' }]
    shadowBox.bindings = { 'effects.0.color': SW2 }

    const extLibBox = node('rectangle', 0, 0, 50, 50)
    extLibBox.name = 'ExtLibBox'
    extLibBox.fills = [paint('#123456')]
    extLibBox.bindings = { 'fills.0.color': SW1 }

    doc.nodes[lockedBox.id] = lockedBox
    doc.nodes[shadowBox.id] = shadowBox
    doc.nodes[extLibBox.id] = extLibBox
    doc.pages[0].children = [lockedBox.id, shadowBox.id]
    doc.pages.push({ id: libPageId, name: 'External Kit', children: [extLibBox.id], background: '#ffffff' })
    validateDocument(doc)
    return { doc, lockedBox, shadowBox, extLibBox }
  }

  test('SketchAppearancePreviewToggle disables all radio buttons in read-only mode and blocks mode mutations', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc } = makeSwatchDoc()
    const editor = makeEditor(doc)
    editor.setMutationRestriction('Read-only document', 'file-readonly')

    const { host, root } = createMount()
    await act(async () => {
      root.render(<SketchAppearancePreviewToggle editor={editor} doc={editor.state.doc} />)
    })

    const radios = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-appearance-preview"] [role="radio"]')]
    expect(radios).toHaveLength(3)
    expect(radios.every(btn => btn.disabled)).toBe(true)
    expect(setSketchAppearancePreview(editor, 'dark')).toBe(false)
    expect(editor.authoredDocument.designSystem?.activeModes.SketchColors).toBeUndefined()
  })

  test('removeSwatches fails closed on locked layers and protected external library pages, and unbinds effects.N.color on editable layers', () => {
    const { doc, lockedBox, shadowBox, extLibBox } = makeSwatchDoc()
    const editor = makeEditor(doc)

    // SW1 is referenced by LockedBox (locked) and ExtLibBox (protected library page): MUST fail closed.
    const beforeRemoveDoc = editor.authoredDocument
    const beforeLockedColor = beforeRemoveDoc.nodes[lockedBox.id].fills[0].color
    const beforeExtLibColor = beforeRemoveDoc.nodes[extLibBox.id].fills[0].color
    expect(removeSwatches(editor, editor.authoredDocument, [{ id: SW1, name: 'Brand Red', color: '#ef4444' }])).toBe(false)
    expect(editor.authoredDocument).toBe(beforeRemoveDoc)
    expect(editor.authoredDocument.designSystem?.variables[SW1]).toBeDefined()
    expect(editor.authoredDocument.nodes[lockedBox.id].fills[0].color).toBe(beforeLockedColor)
    expect(editor.authoredDocument.nodes[lockedBox.id].bindings?.['fills.0.color']).toBe(SW1)
    expect(editor.authoredDocument.nodes[extLibBox.id].fills[0].color).toBe(beforeExtLibColor)
    expect(editor.authoredDocument.nodes[extLibBox.id].bindings?.['fills.0.color']).toBe(SW1)

    // Unlock LockedBox so only ExtLibBox (protected external library page) references SW1: MUST still fail closed.
    expect(editor.change('unlock', draft => { draft.nodes[lockedBox.id].locked = false }).status).toBe('committed')
    const afterUnlockDoc = editor.authoredDocument
    expect(removeSwatches(editor, editor.authoredDocument, [{ id: SW1, name: 'Brand Red', color: '#ef4444' }])).toBe(false)
    expect(editor.authoredDocument).toBe(afterUnlockDoc)
    expect(editor.authoredDocument.designSystem?.variables[SW1]).toBeDefined()
    expect(editor.authoredDocument.nodes[extLibBox.id].fills[0].color).toBe(beforeExtLibColor)
    expect(editor.authoredDocument.nodes[extLibBox.id].bindings?.['fills.0.color']).toBe(SW1)

    // SW2 is bound only to unlocked ShadowBox's effects.0.color: MUST unbind cleanly and delete swatch.
    const removedSw2 = removeSwatches(editor, editor.authoredDocument, [{ id: SW2, name: 'Shadow Ink', color: '#1e293b' }])
    expect(removedSw2, `removeSwatches(SW2) failed: ${editor.state.message}`).toBe(true)
    expect(editor.authoredDocument.designSystem?.variables[SW2]).toBeUndefined()
    expect(editor.authoredDocument.nodes[shadowBox.id].effects[0].color).toBe('#1e293b')
    expect(editor.authoredDocument.nodes[shadowBox.id].bindings?.['effects.0.color']).toBeUndefined()
  })
})

describe('#7711 SketchDocumentSettingsPanels checkbox state, single atomic undo, useEffect deps, and DocumentNameField pending-edits', () => {
  async function makeEmbeddedLibraryPackage() {
    const libDoc = blank('Design Kit')
    libDoc.id = '11111111-2222-4333-8444-555555555555'
    libDoc.schemaVersion = 38
    libDoc.designSystem = emptySystem()
    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'Button'
    comp.component = { variants: {}, properties: {} }
    comp.fills = [paint('#3b82f6')]
    libDoc.nodes[comp.id] = comp
    libDoc.pages[0].children = [comp.id]
    return publishLibrary(libDoc, 1, true)
  }

  test('checked state honors isSketchDocumentLibraryDisabled and disabling a referenced library is a single atomic undo step', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const pkg = await makeEmbeddedLibraryPackage()
    const doc = blank('Host Doc')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    installLibrary(doc, pkg)
    const installedCompId = doc.designSystem.libraries[pkg.id].componentIds[0]
    const instId = insertInstance(doc, installedCompId, doc.pages[0].id, { x: 20, y: 20 })

    // 1. Embedded library marked disabled in document settings MUST show unchecked.
    setSketchDocumentLibraryDisabledInDraft(doc, pkg.id, true)
    const disabledEditor = makeEditor(structuredClone(doc))
    expect(isSketchDocumentLibraryDisabled(disabledEditor.authoredDocument, pkg.id)).toBe(true)
    const { host: h1, root: r1 } = createMount()
    await act(async () => { r1.render(<SketchDocumentLibraries editor={disabledEditor} />) })
    const disabledCb = h1.querySelector<HTMLInputElement>(`[data-document-library-id="${pkg.id}"] input[type="checkbox"]`)!
    expect(disabledCb.checked).toBe(false)

    // 2. Unchecking a referenced embedded library detaches + uninstalls + disables in ONE atomic undo step.
    const activeDoc = structuredClone(doc)
    setSketchDocumentLibraryDisabledInDraft(activeDoc, pkg.id, false)
    const editor = makeEditor(activeDoc)
    const { host, root } = createMount()
    await act(async () => { root.render(<SketchDocumentLibraries editor={editor} />) })

    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="document-libraries-file-input"]')!
    const addListenerSpy = vi.spyOn(fileInput, 'addEventListener')
    // Trigger a re-render without changing imports; cancel listener must not be re-bound.
    await act(async () => { root.render(<SketchDocumentLibraries editor={editor} />) })
    expect(addListenerSpy.mock.calls.filter(([type]) => type === 'cancel')).toHaveLength(0)

    const cb = host.querySelector<HTMLInputElement>(`[data-document-library-id="${pkg.id}"] input[type="checkbox"]`)!
    expect(cb.checked).toBe(true)

    await act(async () => { cb.click() })
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeUndefined()
    expect(isSketchDocumentLibraryDisabled(editor.authoredDocument, pkg.id)).toBe(true)
    expect(editor.authoredDocument.nodes[instId].instance).toBeUndefined()

    // Single undo restores BOTH the library, the live instance, AND clears disabled flag!
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeDefined()
    expect(isSketchDocumentLibraryDisabled(editor.authoredDocument, pkg.id)).toBe(false)
    expect(editor.authoredDocument.nodes[instId].instance?.componentId).toBe(installedCompId)
    expect(editor.canUndo).toBe(false)
  })

  test('DocumentNameField registers pending edits and commits via commitPendingEdits', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = makeEditor(blank('Original Name'))
    const { host, root } = createMount()
    await act(async () => { root.render(<DocumentGeneralSettings editor={editor} />) })

    const input = host.querySelector<HTMLInputElement>('[data-testid="document-settings-name"]')!
    expect(hasPendingEdits(editor)).toBe(false)
    await act(async () => { setFieldValue(input, 'Updated Name') })
    expect(hasPendingEdits(editor)).toBe(true)

    let ok = false
    await act(async () => { ok = commitPendingEdits(editor) })
    expect(ok).toBe(true)
    expect(hasPendingEdits(editor)).toBe(false)
    expect(editor.authoredDocument.name).toBe('Updated Name')
  })
})

describe('#7730 MultiSelectionInspector Figma locked fields/visibility & DocumentHistoryDialog stale state/filter/empty preview', () => {
  test('Figma multi-selection of locked text layers disables Appearance/Typography fieldsets and prevents visibility mutation while keeping unlock active', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Figma Multi Locked')
    const t1 = node('text', 10, 10, 120, 30)
    t1.text = 'Alpha'
    t1.locked = true
    t1.visible = true
    const t2 = node('text', 10, 60, 120, 30)
    t2.text = 'Beta'
    t2.locked = true
    t2.visible = true
    doc.nodes[t1.id] = t1
    doc.nodes[t2.id] = t2
    doc.pages[0].children = [t1.id, t2.id]

    const editor = makeEditor(doc)
    editor.select([t1.id, t2.id])

    const { host, root } = createMount()
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[t1.id], editor.state.doc.nodes[t2.id]]} />
        </PendingEditContext.Provider>,
      )
    })

    const opacityInput = host.querySelector<HTMLInputElement>('input[aria-label="Opacity %"]')!
    expect(opacityInput.matches(':disabled')).toBe(true)
    for (const label of ['Font size', 'Font weight', 'Line height', 'Letter spacing']) {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
      expect(input).not.toBeNull()
      expect(input.matches(':disabled')).toBe(true)
    }

    const visBtn = host.querySelector<HTMLButtonElement>('[data-testid="multi-visibility-toggle"]')!
    expect(visBtn.disabled).toBe(true)
    await act(async () => { visBtn.click() })
    expect([editor.state.doc.nodes[t1.id].visible, editor.state.doc.nodes[t2.id].visible]).toEqual([true, true])

    // Negative control: unlock button stays enabled and unlocks both layers.
    const lockBtn = host.querySelector<HTMLButtonElement>('[data-testid="multi-lock-toggle"]')!
    expect(lockBtn.disabled).toBe(false)
    await act(async () => { lockBtn.click() })
    expect([editor.state.doc.nodes[t1.id].locked, editor.state.doc.nodes[t2.id].locked]).toEqual([false, false])
  })

  test('DocumentHistoryDialog resets cross-document state, hides compare bar when milestones filter has 0 visible entries, and safely previews empty-page snapshots', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const docA1 = blank('Doc A')
    const rectA = node('rectangle', 0, 0, 50, 50)
    rectA.name = 'RectA'
    docA1.nodes[rectA.id] = rectA
    docA1.pages[0].children = [rectA.id]
    const docA2 = structuredClone(docA1)
    docA2.nodes[rectA.id].width = 120

    const emptySnapshot: DesignDocument = { ...blank('Empty'), pages: [] }

    let resolveMilestones!: (value: { entries: []; hasMore: false }) => void
    const pendingMilestones = new Promise<{ entries: []; hasMore: false }>(resolve => { resolveMilestones = resolve })

    historyMocks.list.mockImplementation(async (docId: string, _before?: number, milestonesOnly?: boolean) => {
      if (milestonesOnly) return pendingMilestones
      if (docId === 'doc-A') {
        return {
          entries: [
            { revision: 2, createdAt: Date.parse('2026-01-02T00:00:00Z'), summary: 'r2' },
            { revision: 1, createdAt: Date.parse('2026-01-01T00:00:00Z'), summary: 'r1' },
          ],
          hasMore: false,
        }
      }
      return {
        entries: [{ revision: 1, createdAt: Date.parse('2026-01-03T00:00:00Z'), summary: 'Empty snapshot' }],
        hasMore: false,
      }
    })
    historyMocks.load.mockImplementation(async (docId: string, rev: number) => {
      if (docId === 'doc-A') return { revision: rev, document: rev === 1 ? docA1 : docA2 }
      return { revision: rev, document: emptySnapshot }
    })

    const { root } = createMount()
    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          documentId="doc-A"
          documentName="Doc A"
          unsaved={false}
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    await vi.waitFor(() => expect(document.body.textContent).toContain('Compare A vs B'))

    // 1. Open diff on doc-A -> shows RectA.
    const compareBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Compare A vs B')!
    await act(async () => { compareBtn.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain('RectA'))

    // 2. Toggle Named versions only while async reload is still pending -> Compare A vs B hides immediately!
    const milestonesCheckbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => { milestonesCheckbox.click() })
    const staleCompare = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Compare A vs B')
    expect(staleCompare).toBeUndefined()
    // Uncheck back and resolve pending promise cleanly
    resolveMilestones({ entries: [], hasMore: false })
    await act(async () => { milestonesCheckbox.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain('Compare A vs B'))

    // Re-open diff on doc-A then switch documentId to doc-B -> stale RectA diff MUST disappear immediately!
    const compareBtn2 = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Compare A vs B')!
    await act(async () => { compareBtn2.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain('RectA'))

    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          documentId="doc-B"
          documentName="Doc B"
          unsaved={false}
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    expect(document.body.textContent).not.toContain('RectA')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Empty snapshot'))

    // 3. Preview empty-page snapshot -> renders safe empty state instead of throwing TypeError!
    const previewBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Preview')!
    await act(async () => { previewBtn.click() })
    await vi.waitFor(() => expect(document.querySelector('[data-testid="history-preview-empty"]')).not.toBeNull())
    expect(document.querySelector('[data-testid="history-preview-empty"]')?.textContent).toContain('no previewable pages')
  })
})

describe('#7738 ColorPanel Figma/Sketch isolation, body portal, inert/focus, tablist arrows, protected page, and busy guards', () => {
  test('Figma hides Sketch libraries tab, portals to body with inert/stopPropagation, supports arrow navigation, guards protected page, and blocks close/tab-switch while busy', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('ColorPanel 7738')
    doc.schemaVersion = 4
    doc.rasterProfile = 'figma'
    doc.colorManagement = defaultColorSettings()
    doc.designSystem = emptySystem()
    doc.designSystem.libraries['lib-1'] = {
      name: 'Readonly Lib',
      version: 1,
      digest: 'abc',
      pageId: doc.pages[0].id,
      nodeMap: {},
      componentIds: [],
    }
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    const exportsOwner = new ExportOwner({ createObjectURL: () => 'blob:7738', revokeObjectURL: () => {} })
    exportsOwner.activate(editor)

    const opener = document.createElement('button')
    opener.textContent = 'Open settings'
    document.body.append(opener)
    opener.focus()

    let parentPointerDowns = 0
    const onClose = vi.fn()
    const { host, root } = createMount()
    await act(async () => {
      root.render(
        <div onPointerDown={() => { parentPointerDowns += 1 }}>
          <ColorPanel editor={editor} onClose={onClose} exports={exportsOwner} initialTab="libraries" />
        </div>,
      )
    })

    // 1. Portaled directly to document.body (not inside host), host & opener marked inert.
    const backdrop = document.body.querySelector<HTMLElement>(':scope > .modal-backdrop')!
    expect(backdrop).not.toBeNull()
    expect(host.contains(backdrop)).toBe(false)
    expect(host.getAttribute('inert')).toBe('')
    expect(opener.getAttribute('inert')).toBe('')

    // 2. Layout isolation: Figma hides Sketch-only Libraries tab and falls back from initialTab="libraries" to color.
    const tabs = [...backdrop.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map(t => t.dataset.tab)).toEqual(['general', 'color', 'fonts'])
    expect(backdrop.querySelector('[data-testid="document-libraries-panel"]')).toBeNull()
    const colorTab = tabs.find(t => t.dataset.tab === 'color')!
    expect(colorTab.getAttribute('aria-selected')).toBe('true')
    // Uses useId() instead of global static id
    expect(colorTab.id).not.toBe('document-settings-color-tab')

    // 3. Protected library page shows read-only notice and disables selected layer's extended color input.
    const roNotice = backdrop.querySelector('[data-testid="color-panel-readonly-notice"]')
    expect(roNotice).not.toBeNull()
    const extColor = backdrop.querySelector<HTMLInputElement>('input[aria-label="扩展颜色"]')!
    expect(extColor.disabled).toBe(true)

    // 4. Roving tablist keyboard navigation (ArrowRight / ArrowLeft / Home / End).
    await act(async () => {
      colorTab.focus()
      colorTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    const fontsTab = tabs.find(t => t.dataset.tab === 'fonts')!
    expect(fontsTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(fontsTab)

    await act(async () => {
      fontsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    const generalTab = tabs.find(t => t.dataset.tab === 'general')!
    expect(generalTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(generalTab)

    await act(async () => {
      generalTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(colorTab.getAttribute('aria-selected')).toBe('true')

    // 5. While exporting (busy === true), tabs, close button, Escape, and backdrop click are ALL blocked.
    let resolveExport!: (value: Awaited<ReturnType<typeof exportMod.exportImage>>) => void
    vi.spyOn(exportMod, 'exportImage').mockImplementation(() => new Promise(resolve => { resolveExport = resolve }))
    const p3Btn = [...backdrop.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Display P3')!
    expect(p3Btn).toBeDefined()
    await act(async () => { p3Btn.click() })
    await vi.waitFor(() => expect(backdrop.querySelector<HTMLButtonElement>('.dialog-close-btn')?.disabled).toBe(true))

    const closeBtn = backdrop.querySelector<HTMLButtonElement>('.dialog-close-btn')!
    expect(tabs.every(t => t.disabled)).toBe(true)
    await act(async () => {
      closeBtn.click()
      backdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
      backdrop.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      generalTab.click()
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(colorTab.getAttribute('aria-selected')).toBe('true')
    // Backdrop pointerdown stopped propagation -> parent never received it.
    expect(parentPointerDowns).toBe(0)

    // Finish export cleanly.
    await act(async () => {
      resolveExport({
        name: 'out.png',
        blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]),
        backend: 'cpu',
        width: 10,
        height: 10,
        scale: 1,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Unmount restores background inert and trigger focus.
    await act(async () => { root.unmount() })
    expect(host.hasAttribute('inert')).toBe(false)
    expect(opener.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(opener)
    exportsOwner.dispose()
    opener.remove()
  })
})

describe('#7740 EasingControls & ExportRegionPicker regressions', () => {
  test('EasingControls unifies Y range [-10,10], localizes all 8 presets in zh-CN, surfaces alert on out-of-range + pending-edits, guards IME Escape, and supports disabled/readOnly', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const editor = makeEditor(blank('Easing 7740'))
    const changes: Easing[] = []
    const { host, root } = createMount()

    const renderEasing = async (value: Easing, props?: { disabled?: boolean; readOnly?: boolean }) => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <EasingControls value={value} onChange={next => changes.push(next)} {...props} />
          </PendingEditContext.Provider>,
        )
      })
    }

    // 1. Cubic presets localized in Chinese (zero English leak).
    await renderEasing({ kind: 'cubic', x1: 0.42, y1: 4, x2: 0.58, y2: 1 })
    const cubicLabels = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="cubic-presets"] button')].map(b => b.textContent)
    expect(cubicLabels).toEqual(['缓入缓出', '缓出', '缓入', '利落', '过冲'])

    // 2. Pressing ArrowUp on P1 when y1=4 increases to 4.05 instead of clamping down to 3!
    const p1 = host.querySelector<SVGCircleElement>('[data-testid="easing-handle-p1"]')!
    await act(async () => {
      p1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    expect(changes.at(-1)).toMatchObject({ kind: 'cubic', y1: 4.05 })

    // 3. Out-of-range x1=2.5 registers pending edit and shows visible role="alert" (both while typing and after commit).
    const x1Input = host.querySelector<HTMLInputElement>('input[aria-label="控制点 X1"]')!
    await act(async () => { setFieldValue(x1Input, '2.5') })
    expect(hasPendingEdits(editor)).toBe(true)
    expect(host.querySelectorAll('[role="alert"]').length).toBeGreaterThanOrEqual(1)

    await act(async () => { commitPendingEdits(editor) })
    expect(hasPendingEdits(editor)).toBe(false)
    expect(changes.at(-1)).toMatchObject({ kind: 'cubic', x1: 1 })
    expect(host.querySelectorAll('[role="alert"]').length).toBeGreaterThanOrEqual(1)

    // 4. IME Escape during drag does NOT cancel drag; plain Escape cancels.
    const svg = host.querySelector<SVGSVGElement>('[data-testid="easing-curve-svg"]')!
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 180, height: 120, right: 180, bottom: 120, x: 0, y: 0, toJSON() {},
    })
    await act(async () => {
      p1.dispatchEvent(makePointerEvent('pointerdown', { clientX: 60, clientY: 60, pointerId: 7 }))
      p1.dispatchEvent(makePointerEvent('pointermove', { clientX: 110, clientY: 40, pointerId: 7 }))
    })
    const draggedVal = p1.getAttribute('aria-valuetext')
    expect(draggedVal).not.toBe('0.42, 4')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
      const key229 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      Object.defineProperty(key229, 'keyCode', { value: 229 })
      window.dispatchEvent(key229)
    })
    expect(p1.getAttribute('aria-valuetext')).toBe(draggedVal)

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(p1.getAttribute('aria-valuetext')).toBe('0.42, 4')

    // 5. Spring presets localized in Chinese.
    await renderEasing({ kind: 'spring', mass: 1, stiffness: 200, damping: 20, velocity: 0 })
    const springLabels = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="spring-presets"] button')].map(b => b.textContent)
    expect(springLabels).toEqual(['柔和', '弹性', '利落'])

    // 6. disabled / readOnly blocks presets, inputs, handles, and drag.
    const countBeforeDisabled = changes.length
    await renderEasing({ kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }, { readOnly: true })
    const p1Disabled = host.querySelector<SVGCircleElement>('[data-testid="easing-handle-p1"]')!
    expect(p1Disabled.getAttribute('aria-disabled')).toBe('true')
    expect(p1Disabled.getAttribute('tabindex')).toBe('-1')
    const presetBtns = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="cubic-presets"] button')]
    expect(presetBtns.every(b => b.disabled)).toBe(true)
    await act(async () => {
      p1Disabled.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      presetBtns[0].click()
    })
    expect(changes).toHaveLength(countBeforeDisabled)
  })

  test('ExportRegionPicker cancels on page switch, filters IME/repeat/defaultPrevented Escape, cancels drag before closing, and restores opener focus on unmount', async () => {
    const doc = blank('Region Picker 7740')
    doc.pages.push({ id: 'page-2', name: 'Page 2', children: [], background: '#ffffff' })
    const editor = makeEditor(doc)

    const shell = document.createElement('div')
    const trigger = document.createElement('button')
    trigger.textContent = 'Pick region'
    const canvas = document.createElement('div')
    shell.append(trigger, canvas)
    document.body.append(shell)
    trigger.focus()

    let cancelCount = 0
    const picked: Bounds[] = []
    const { root } = createMount()
    await act(async () => {
      root.render(
        <ExportRegionPicker
          editor={editor}
          canvas={canvas}
          english
          onPick={box => picked.push(box)}
          onCancel={() => { cancelCount += 1 }}
        />,
      )
    })

    const overlay = canvas.querySelector<HTMLDivElement>('.export-region-picker')!
    expect(overlay).not.toBeNull()
    expect(trigger.getAttribute('inert')).toBe('')
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {},
    })

    // 1. IME Escape, keyCode 229, repeat, and defaultPrevented Escape do NOT cancel.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
      const key229 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      Object.defineProperty(key229, 'keyCode', { value: 229 })
      window.dispatchEvent(key229)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true }))
      const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      prevented.preventDefault()
      window.dispatchEvent(prevented)
    })
    expect(cancelCount).toBe(0)

    // 2. Escape during active drag cancels only the drag box first, keeping picker open.
    await act(async () => {
      overlay.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 50, clientY: 50 }))
      overlay.dispatchEvent(makePointerEvent('pointermove', { pointerId: 1, clientX: 200, clientY: 180 }))
    })
    expect(canvas.querySelector('.export-region-outline')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(canvas.querySelector('.export-region-outline')).toBeNull()
    expect(cancelCount).toBe(0)

    // 3. Tab stays trapped inside ExportRegionPicker (focuses Cancel button inside overlay).
    const cancelBtn = overlay.querySelector<HTMLButtonElement>('button')!
    await act(async () => {
      overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(cancelBtn)

    // 4. Switching page automatically cancels the picker.
    await act(async () => { editor.switchPage('page-2') })
    expect(cancelCount).toBe(1)

    // 5. Unmounting restores background inert and returns focus to trigger button!
    await act(async () => { root.unmount() })
    expect(trigger.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(trigger)
    expect(picked).toHaveLength(0)
    shell.remove()
  })
})
