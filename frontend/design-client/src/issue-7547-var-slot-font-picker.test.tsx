// Regression tests for #7547:
// Real React DOM events + production Rust WASM Editor transactions;
// no Electron window or GPU pixels are claimed here.
import { readFileSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { isProtectedPage } from './fig-document'
import { FigmaFontPicker, FigmaFontStyleSelect } from './FigmaFontPicker'
import {
  applySelectionFont,
  fontTargets,
  unmatchedEditableSourceFontUsage,
} from './font-management'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { installDom, installTestGlobals, type TestDom } from './test-dom'

const bootstrap = await vi.hoisted(async () => {
  const { installDom: bootDom } = await import('./test-dom')
  return bootDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
})
bootstrap.window.close()

const poppinsReg = readFileSync(new URL('../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url)).toString('base64')
const poppinsBold = readFileSync(new URL('../public/fonts/poppins/Poppins-Bold.ttf', import.meta.url)).toString('base64')
const interReg = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')

let dom: TestDom
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(validateDocument(doc))
  editors.push(editor)
  return editor
}

function addProtectedPages(doc: DesignDocument) {
  if (doc.schemaVersion < 42) doc.schemaVersion = 42
  doc.designSystem ??= emptySystem()
  const libPageId = uid()
  const internalPageId = uid()
  const auxPageId = uid()
  doc.pages.push(
    { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
    { id: internalPageId, name: 'Internal Only Canvas', children: [], background: '#ffffff' },
    { id: auxPageId, name: 'Sketch Symbols Aux', children: [], background: '#ffffff' },
  )
  doc.designSystem.libraries.extLib = {
    name: 'Design System Lib',
    version: 1,
    digest: 'digest-ext-lib',
    componentIds: [],
    nodeMap: {},
    pageId: libPageId,
  }
  doc.designSystem.sketchContainers = {
    ...(doc.designSystem.sketchContainers ?? {}),
    figDocument: { source: 'figma', internalPages: [internalPageId] },
    sketchAuxiliaryPages: { [auxPageId]: { kind: 'symbols' } },
  }
  return { libPageId, internalPageId, auxPageId }
}

function addVariable(
  doc: DesignDocument,
  id: string,
  name: string,
  kind: 'number' | 'color' | 'string' | 'boolean',
  value: number | string | boolean,
  scopes?: string[],
) {
  doc.designSystem ??= emptySystem()
  if (!doc.designSystem.collections.c1) {
    doc.designSystem.collections.c1 = { name: 'Tokens', modes: ['m1'], defaultMode: 'm1' }
    doc.designSystem.activeModes.c1 = 'm1'
  }
  doc.designSystem.variables[id] = {
    name,
    collection: 'c1',
    kind,
    values: { m1: value },
    ...(scopes ? { scopes } : {}),
  }
  if (doc.schemaVersion < 6) doc.schemaVersion = 6
}

beforeEach(() => {
  dom = installDom(
    [
      'window',
      'document',
      'navigator',
      'HTMLElement',
      'HTMLButtonElement',
      'HTMLInputElement',
      'HTMLSelectElement',
      'Element',
      'Node',
      'Event',
      'MouseEvent',
      'PointerEvent',
      'KeyboardEvent',
      'localStorage',
    ],
    '<!doctype html><html><body></body></html>',
    'https://design.invalid/',
  )
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#7547 PropertyVariableSlot, FigmaFontPicker, Editor.setTransientPreview & font-management guards', () => {
  test('1.1 Editor.setTransientPreview and PropertyVariableSlot block read-only / Dev Mode triggers, unbind, and hover preview', async () => {
    const doc = blank('ReadOnlyVarPreview')
    addVariable(doc, 'var-radius-lg', 'RadiusLG', 'number', 32, ['CORNER_RADIUS'])
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.radii = [4, 4, 4, 4]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])

    // Direct setTransientPreview guard in read-only mode + Dev Mode
    editor.setMutationRestriction('Read-only')
    expect(editor.readOnly).toBe(true)
    const beforeDoc = editor.state.doc
    const directPreview = editor.setTransientPreview(draft => {
      draft.nodes[rect.id].bindings = { cornerRadius: 'var-radius-lg' }
    })
    expect(directPreview).toBe(false)
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([4, 4, 4, 4])
    expect(editor.state.doc.nodes[rect.id].bindings).toBeUndefined()

    // Mounted PropertyVariableSlot disables trigger in read-only mode
    function Harness() {
      useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return (
        <PropertyVariableSlot
          editor={editor}
          nodeId={rect.id}
          path="cornerRadius"
          kinds={['number']}
          applyLabel="Apply corner radius variable"
          boundPrefix={{ zh: '圆角变量', en: 'Corner radius variable' }}
          unbindLabel="Unbind corner radius variable"
          searchLabel="Search corner radius variables"
          filterLabel="Corner radius variable collections"
          listLabel="Corner radius variables"
          emptyLabel="No matching numeric variables"
        >
          <span>4</span>
        </PropertyVariableSlot>
      )
    }

    await act(async () => root.render(<Harness />))
    const applyBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Apply corner radius variable"]')
    expect(applyBtn).not.toBeNull()
    expect(applyBtn?.disabled).toBe(true)
    await act(async () => applyBtn?.click())
    expect(mount.querySelector('.property-variable-picker-host')).toBeNull()
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([4, 4, 4, 4])

    // Negative control: clearing read-only enables live hover preview and binding
    editor.setMutationRestriction(undefined)
    await act(async () => root.render(<Harness />))
    const enabledApplyBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Apply corner radius variable"]')
    expect(enabledApplyBtn?.disabled).toBe(false)
    await act(async () => enabledApplyBtn?.click())
    const option = mount.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-radius-lg"]')
    expect(option).not.toBeNull()

    // Entering read-only while picker was already open closes the picker and blocks hover preview immediately
    await act(async () => { editor.setMutationRestriction('Dev Mode', 'figma-dev') })
    expect(mount.querySelector('.property-variable-picker-host')).toBeNull()
    await act(async () => {
      option?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([4, 4, 4, 4])

    // Bind while writable, then verify bound capsule + unbind button are disabled in read-only
    await act(async () => { editor.setMutationRestriction(undefined, 'figma-dev') })
    const reopenedApplyBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Apply corner radius variable"]')
    expect(reopenedApplyBtn?.disabled).toBe(false)
    await act(async () => reopenedApplyBtn?.click())
    const freshOption = mount.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-radius-lg"]')
    await act(async () => freshOption?.click())
    expect(editor.state.doc.nodes[rect.id].bindings?.cornerRadius).toBe('var-radius-lg')
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([32, 32, 32, 32])

    editor.setMutationRestriction('Read-only')
    await act(async () => root.render(<Harness />))
    const capsule = mount.querySelector<HTMLButtonElement>('.variable-capsule')
    const unbindBtn = mount.querySelector<HTMLButtonElement>('.variable-unbind-btn')
    expect(capsule?.disabled).toBe(true)
    expect(unbindBtn?.disabled).toBe(true)
    await act(async () => unbindBtn?.click())
    expect(editor.state.doc.nodes[rect.id].bindings?.cornerRadius).toBe('var-radius-lg')
  })

  test('1.2 PropertyVariableSlot blocks Sketch locked layers (direct & ancestor) and protected pages while allowing Figma locked inspector edits', async () => {
    const doc = blank('LockAndProtectedVarSlot')
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)
    addVariable(doc, 'var-rad', 'Radius24', 'number', 24, ['CORNER_RADIUS'])

    const lockedRect = node('rectangle', 0, 0, 100, 80)
    lockedRect.locked = true
    lockedRect.radii = [4, 4, 4, 4]

    const lockedGroup = node('group', 140, 0, 100, 80)
    lockedGroup.locked = true
    const childRect = node('rectangle', 0, 0, 60, 60)
    childRect.radii = [6, 6, 6, 6]
    lockedGroup.children = [childRect.id]

    const libRect = node('rectangle', 0, 0, 100, 80)
    libRect.radii = [8, 8, 8, 8]
    const internalRect = node('rectangle', 0, 0, 100, 80)
    internalRect.radii = [8, 8, 8, 8]
    const auxRect = node('rectangle', 0, 0, 100, 80)
    auxRect.radii = [8, 8, 8, 8]

    for (const item of [lockedRect, lockedGroup, childRect, libRect, internalRect, auxRect]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [lockedRect.id, lockedGroup.id]
    doc.pages.find(p => p.id === libPageId)?.children.push(libRect.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(internalRect.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxRect.id)

    expect(isProtectedPage(doc, libPageId)).toBe(true)
    expect(isProtectedPage(doc, internalPageId)).toBe(true)
    expect(isProtectedPage(doc, auxPageId)).toBe(true)

    const editor = makeEditor(doc)
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })

    // Negative control: Sketch updateProperties rejects locked node
    const propRes = editor.updateProperties([lockedRect.id], target => {
      target.opacity = 0.5
    })
    expect(propRes.status).toBe('rejected')
    expect(editor.state.doc.nodes[lockedRect.id].opacity).toBe(1)

    function SlotFor({ id }: { id: string }) {
      useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return (
        <PropertyVariableSlot
          editor={editor}
          nodeId={id}
          path="cornerRadius"
          kinds={['number']}
          applyLabel="Apply corner radius variable"
          boundPrefix={{ zh: '圆角变量', en: 'Corner radius variable' }}
          unbindLabel="Unbind corner radius variable"
          searchLabel="Search corner radius variables"
          filterLabel="Corner radius variable collections"
          listLabel="Corner radius variables"
          emptyLabel="No matching numeric variables"
        >
          <span>4</span>
        </PropertyVariableSlot>
      )
    }

    // Sketch directly locked, ancestor-locked, and all protected-page nodes are disabled and immutable
    for (const blockedId of [lockedRect.id, childRect.id, libRect.id, internalRect.id, auxRect.id]) {
      await act(async () => root.render(<SlotFor id={blockedId} />))
      const btn = mount.querySelector<HTMLButtonElement>('button[aria-label="Apply corner radius variable"]')
      expect(btn?.disabled, `expected disabled for ${blockedId}`).toBe(true)
      await act(async () => btn?.click())
      expect(mount.querySelector('.property-variable-picker-host')).toBeNull()
      expect(editor.state.doc.nodes[blockedId].bindings?.cornerRadius).toBeUndefined()
    }

    // Negative control in Figma mode: locked regular node stays editable from inspector,
    // while external library page node remains strictly blocked.
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    })
    await act(async () => root.render(<SlotFor id={libRect.id} />))
    expect(mount.querySelector<HTMLButtonElement>('button[aria-label="Apply corner radius variable"]')?.disabled).toBe(true)

    await act(async () => root.render(<SlotFor id={lockedRect.id} />))
    const figmaApply = mount.querySelector<HTMLButtonElement>('button[aria-label="Apply corner radius variable"]')
    expect(figmaApply?.disabled).toBe(false)
    await act(async () => figmaApply?.click())
    const opt = mount.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-rad"]')
    expect(opt).not.toBeNull()
    await act(async () => opt?.click())
    expect(editor.state.doc.nodes[lockedRect.id].bindings?.cornerRadius).toBe('var-rad')
    expect(editor.state.doc.nodes[lockedRect.id].radii).toEqual([24, 24, 24, 24])

    // Switching back to Sketch mode disables unbinding the locked node too
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    })
    const sketchUnbind = mount.querySelector<HTMLButtonElement>('.variable-unbind-btn')
    expect(sketchUnbind?.disabled).toBe(true)
    await act(async () => sketchUnbind?.click())
    expect(editor.state.doc.nodes[lockedRect.id].bindings?.cornerRadius).toBe('var-rad')
  })

  test('1.3 PropertyVariableSlot shows Mixed capsule + unbind for partial/different multi-select bindings and intersects scopes across all targets', async () => {
    const doc = blank('MultiSelectVarSlot')
    addVariable(doc, 'var-w-a', 'WidthA', 'number', 180, ['WIDTH_HEIGHT'])
    addVariable(doc, 'var-w-b', 'WidthB', 'number', 240, ['WIDTH_HEIGHT'])
    addVariable(doc, 'var-rad', 'RadiusOnly', 'number', 16, ['CORNER_RADIUS'])
    addVariable(doc, 'var-all-num', 'AllNum', 'number', 12)
    addVariable(doc, 'var-frame-fill', 'FrameFill', 'color', '#112233', ['FRAME_FILL'])
    addVariable(doc, 'var-text-fill', 'TextFill', 'color', '#334455', ['TEXT_FILL'])
    addVariable(doc, 'var-all-fills', 'AllFills', 'color', '#556677', ['ALL_FILLS'])

    const rectBound = node('rectangle', 0, 0, 100, 60)
    rectBound.bindings = { width: 'var-w-a' }
    const rectUnbound = node('rectangle', 120, 0, 100, 60)
    const rectBoundOther = node('rectangle', 240, 0, 100, 60)
    rectBoundOther.bindings = { width: 'var-w-b' }

    const frameNode = node('frame', 0, 100, 160, 80)
    frameNode.fills = [paint('#aaaaaa')]
    const textNode = node('text', 200, 100, 120, 32)
    textNode.text = 'Hello'
    textNode.fills = [paint('#bbbbbb')]

    for (const item of [rectBound, rectUnbound, rectBoundOther, frameNode, textNode]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [rectBound.id, rectUnbound.id, rectBoundOther.id, frameNode.id, textNode.id]
    const editor = makeEditor(doc)

    function MultiSlot({
      ids,
      path,
      kinds,
    }: {
      ids: string[]
      path: string
      kinds: ('number' | 'color')[]
    }) {
      useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return (
        <PropertyVariableSlot
          editor={editor}
          nodeId={ids[0]}
          nodeIds={ids}
          path={path}
          kinds={kinds}
          applyLabel="Apply variable"
          boundPrefix={{ zh: '变量', en: 'Variable' }}
          unbindLabel="Unbind variable"
          searchLabel="Search variables"
          filterLabel="Variable collections"
          listLabel="Variables"
          emptyLabel="Empty"
        >
          <span>field</span>
        </PropertyVariableSlot>
      )
    }

    // 1. Partial binding [rectBound, rectUnbound] -> Mixed state + unbind button works in one click
    await act(async () => root.render(<MultiSlot ids={[rectBound.id, rectUnbound.id]} path="width" kinds={['number']} />))
    const slot = mount.querySelector<HTMLElement>('.property-variable-slot')
    expect(slot?.getAttribute('data-bound')).toBe('mixed')
    const capsule = mount.querySelector<HTMLButtonElement>('.variable-capsule')
    expect(capsule?.getAttribute('aria-pressed')).toBe('mixed')
    expect(capsule?.textContent).toContain('Mixed')
    const unbindBtn = mount.querySelector<HTMLButtonElement>('.variable-unbind-btn')
    expect(unbindBtn).not.toBeNull()

    // Chinese locale renders '混合' on the mixed capsule
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    })
    expect(mount.querySelector<HTMLButtonElement>('.variable-capsule')?.textContent).toContain('混合')
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    })

    // Selecting WidthA from mixed capsule unifies both nodes into uniform bound state, then undo restores mixed
    await act(async () => mount.querySelector<HTMLButtonElement>('.variable-capsule')?.click())
    await act(async () => mount.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-w-a"]')?.click())
    expect(editor.state.doc.nodes[rectBound.id].bindings?.width).toBe('var-w-a')
    expect(editor.state.doc.nodes[rectUnbound.id].bindings?.width).toBe('var-w-a')
    expect(mount.querySelector<HTMLElement>('.property-variable-slot')?.getAttribute('data-bound')).toBe('true')
    await act(async () => {
      editor.undo()
    })
    expect(mount.querySelector<HTMLElement>('.property-variable-slot')?.getAttribute('data-bound')).toBe('mixed')

    await act(async () => mount.querySelector<HTMLButtonElement>('.variable-unbind-btn')?.click())
    expect(editor.state.doc.nodes[rectBound.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[rectUnbound.id].bindings?.width).toBeUndefined()
    await act(async () => {
      editor.undo()
    })
    expect(editor.state.doc.nodes[rectBound.id].bindings?.width).toBe('var-w-a')

    // 2. Different variables [rectBound, rectBoundOther] -> Mixed state + one-click unbind clears both
    await act(async () => root.render(<MultiSlot ids={[rectBound.id, rectBoundOther.id]} path="width" kinds={['number']} />))
    expect(mount.querySelector('.property-variable-slot')?.getAttribute('data-bound')).toBe('mixed')
    await act(async () => mount.querySelector<HTMLButtonElement>('.variable-unbind-btn')?.click())
    expect(editor.state.doc.nodes[rectBound.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[rectBoundOther.id].bindings?.width).toBeUndefined()

    // 3. Multi-select [frameNode, textNode] on cornerRadius must NOT offer CORNER_RADIUS variables
    await act(async () => root.render(<MultiSlot ids={[frameNode.id, textNode.id]} path="cornerRadius" kinds={['number']} />))
    expect(mount.querySelector('.property-variable-slot')).toBeNull()
    expect(editor.state.doc.nodes[textNode.id].bindings?.cornerRadius).toBeUndefined()

    // Even if frameNode already has a cornerRadius binding, [frameNode, textNode] exposes Mixed unbind but 0 picker options
    await act(async () => {
      editor.updateProperties([frameNode.id], target => {
        target.bindings = { ...target.bindings, cornerRadius: 'var-rad' }
      })
    })
    await act(async () => root.render(<MultiSlot key="mixed-corner" ids={[frameNode.id, textNode.id]} path="cornerRadius" kinds={['number']} />))
    expect(mount.querySelector('.property-variable-slot')?.getAttribute('data-bound')).toBe('mixed')
    await act(async () => mount.querySelector<HTMLButtonElement>('.variable-capsule')?.click())
    expect(mount.querySelectorAll('[role="option"][data-variable-id]')).toHaveLength(0)
    expect(editor.state.doc.nodes[textNode.id].bindings?.cornerRadius).toBeUndefined()
    await act(async () => mount.querySelector<HTMLButtonElement>('.variable-unbind-btn')?.click())
    expect(editor.state.doc.nodes[frameNode.id].bindings?.cornerRadius).toBeUndefined()

    // 4. Multi-select [frameNode, textNode] on fills.0.color intersects fill scopes -> ONLY ALL_FILLS offered
    await act(async () => root.render(<MultiSlot key="fill-intersect" ids={[frameNode.id, textNode.id]} path="fills.0.color" kinds={['color']} />))
    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="Apply variable"]')?.click())
    const fillOptionIds = [...mount.querySelectorAll<HTMLButtonElement>('[role="option"][data-variable-id]')].map(
      el => el.dataset.variableId,
    )
    expect(fillOptionIds).toEqual(['var-all-fills'])

    // 5. Negative control: [frameNode, rectUnbound] on cornerRadius DOES offer RadiusOnly + AllNum and binds both
    await act(async () => root.render(<MultiSlot key="corner-valid" ids={[frameNode.id, rectUnbound.id]} path="cornerRadius" kinds={['number']} />))
    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="Apply variable"]')?.click())
    const radiusOptionIds = [...mount.querySelectorAll<HTMLButtonElement>('[role="option"][data-variable-id]')].map(
      el => el.dataset.variableId,
    )
    expect(radiusOptionIds).toContain('var-rad')
    await act(async () => mount.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-rad"]')?.click())
    expect(editor.state.doc.nodes[frameNode.id].bindings?.cornerRadius).toBe('var-rad')
    expect(editor.state.doc.nodes[rectUnbound.id].bindings?.cornerRadius).toBe('var-rad')
  })

  test('1.4 FigmaFontPicker & FigmaFontStyleSelect disable triggers and block hover setTransientPreview in read-only, Sketch locked, and protected-page states', async () => {
    const doc = blank('FontPickerGuards')
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)
    doc.fonts = {
      'doc-sans-reg': { family: 'TestSans', postscript: 'TestSans-Regular', data: poppinsReg, index: 0 },
      'doc-sans-bold': { family: 'TestSans', postscript: 'TestSans-Bold', data: poppinsBold, index: 0 },
      'doc-serif': { family: 'TestSerif', postscript: 'TestSerif-Regular', data: interReg, index: 0 },
    }
    const txt = node('text', 20, 20, 220, 40)
    txt.text = 'Read-Only Typography'
    txt.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }

    const lockedTxt = node('text', 20, 80, 220, 40)
    lockedTxt.text = 'Locked Typography'
    lockedTxt.locked = true
    lockedTxt.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }

    const lockedGroup = node('group', 20, 140, 220, 40)
    lockedGroup.locked = true
    const ancestorLockedTxt = node('text', 0, 0, 220, 40)
    ancestorLockedTxt.text = 'Ancestor Locked'
    ancestorLockedTxt.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }
    lockedGroup.children = [ancestorLockedTxt.id]

    const libTxt = node('text', 0, 0, 220, 40)
    libTxt.text = 'Library Typography'
    libTxt.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }

    const internalTxt = node('text', 0, 0, 220, 40)
    internalTxt.text = 'Internal Typography'
    internalTxt.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }

    const auxTxt = node('text', 0, 0, 220, 40)
    auxTxt.text = 'Aux Typography'
    auxTxt.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }

    for (const item of [txt, lockedTxt, lockedGroup, ancestorLockedTxt, libTxt, internalTxt, auxTxt]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [txt.id, lockedTxt.id, lockedGroup.id]
    doc.pages.find(p => p.id === libPageId)?.children.push(libTxt.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(internalTxt.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxTxt.id)

    const editor = makeEditor(doc)
    editor.select([txt.id])

    function FontHarness({ targetId, explicitDisabled = false }: { targetId: string; explicitDisabled?: boolean }) {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      const current = snap.doc.nodes[targetId]
      return (
        <>
          <FigmaFontPicker
            editor={editor}
            docFonts={snap.doc.fonts}
            activeFontId={current.textStyle?.fontId ?? 'default'}
            activeWeight={current.textStyle?.weight ?? 400}
            activeItalic={current.textStyle?.italic ?? false}
            disabled={explicitDisabled}
            onSelectResolved={() => {}}
            onImportFiles={() => {}}
          />
          <FigmaFontStyleSelect
            editor={editor}
            docFonts={snap.doc.fonts}
            activeFontId={current.textStyle?.fontId ?? 'default'}
            activeWeight={current.textStyle?.weight ?? 400}
            activeItalic={current.textStyle?.italic ?? false}
            disabled={explicitDisabled}
            onSelectResolved={() => {}}
          />
        </>
      )
    }

    // 1. Read-only mode disables both triggers and prevents opening/hover preview
    editor.setMutationRestriction('Read-only')
    await act(async () => root.render(<FontHarness targetId={txt.id} />))
    const familyTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')
    const styleTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')
    expect(familyTrigger?.disabled).toBe(true)
    expect(styleTrigger?.disabled).toBe(true)
    await act(async () => familyTrigger?.click())
    await act(async () => styleTrigger?.click())
    expect(document.querySelector('[data-testid="figma-font-popover"]')).toBeNull()
    expect(document.querySelector('.figma-font-style-menu')).toBeNull()
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[txt.id].textStyle?.weight).toBe(400)

    // 2. Negative control when writable: opening style menu & hovering Bold previews weight 700,
    // and entering read-only immediately rejects hover preview and leaves weight 400 untouched.
    editor.setMutationRestriction(undefined)
    await act(async () => root.render(<FontHarness targetId={txt.id} />))
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')?.disabled).toBe(false)
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')?.disabled).toBe(false)

    await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')?.click())
    const boldOpt = [...document.querySelectorAll<HTMLButtonElement>('.figma-font-style-menu [role="option"]')].find(
      el => el.textContent?.includes('Bold'),
    )
    expect(boldOpt).toBeTruthy()
    await act(async () => {
      boldOpt?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      boldOpt?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    })
    expect(editor.transientPreviewActive).toBe(true)
    expect(editor.canvasSnapshot().doc.nodes[txt.id].textStyle?.weight).toBe(700)

    // Leave menu restores 400, then test read-only hover rejection
    const styleMenu = document.querySelector<HTMLElement>('.figma-font-style-menu')
    await act(async () => {
      styleMenu?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      styleMenu?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
    })
    expect(editor.canvasSnapshot().doc.nodes[txt.id].textStyle?.weight).toBe(400)

    editor.setMutationRestriction('Read-only')
    await act(async () => {
      boldOpt?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      boldOpt?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[txt.id].textStyle?.weight).toBe(400)
    editor.setMutationRestriction(undefined)

    // 3. Sketch locked text (direct & ancestor-locked) disables both font picker & style select
    for (const sketchLockedId of [lockedTxt.id, ancestorLockedTxt.id]) {
      await act(async () => {
        interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
        editor.select([sketchLockedId])
      })
      await act(async () => root.render(<FontHarness targetId={sketchLockedId} />))
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')?.disabled).toBe(true)
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')?.disabled).toBe(true)
    }

    // 4. Protected page nodes (external library, Figma internal, Sketch aux) disable both controls even in Figma mode
    for (const protectedId of [libTxt.id, internalTxt.id, auxTxt.id]) {
      await act(async () => {
        interfacePreference.set({ uiMode: 'figma', locale: 'en' })
        editor.select([protectedId])
      })
      await act(async () => root.render(<FontHarness targetId={protectedId} />))
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')?.disabled).toBe(true)
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')?.disabled).toBe(true)
    }

    // 5. Explicit disabled prop on FigmaFontPicker disables trigger
    await act(async () => {
      editor.select([txt.id])
    })
    await act(async () => root.render(<FontHarness targetId={txt.id} explicitDisabled />))
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')?.disabled).toBe(true)
  })

  test('1.5 font-management excludes external read-only library, Figma internal, and Sketch auxiliary pages from fontTargets, unmatchedEditableSourceFontUsage, and applySelectionFont', () => {
    const doc = blank('FontManagementProtected')
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const localTxt = node('text', 0, 0, 120, 30)
    localTxt.text = 'Local'
    localTxt.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const libTxt = node('text', 0, 0, 120, 30)
    libTxt.text = 'Lib'
    libTxt.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const internalTxt = node('text', 0, 0, 120, 30)
    internalTxt.text = 'Internal'
    internalTxt.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const auxTxt = node('text', 0, 0, 120, 30)
    auxTxt.text = 'Aux'
    auxTxt.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    for (const item of [localTxt, libTxt, internalTxt, auxTxt]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [localTxt.id]
    doc.pages.find(p => p.id === libPageId)?.children.push(libTxt.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(internalTxt.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxTxt.id)

    doc.designSystem!.fontSources = {
      [localTxt.id]: { style: 'MissingLocalFont' },
      [libTxt.id]: { style: 'MissingLibFont' },
      [internalTxt.id]: { style: 'MissingInternalFont' },
      [auxTxt.id]: { style: 'MissingAuxFont' },
    }

    // Document targets exclude all protected pages
    const docTargets = fontTargets(doc, { kind: 'document' })
    expect(docTargets.targets.map(t => t.id)).toEqual([localTxt.id])

    // Missing font scan reports ONLY editable local missing font
    expect(unmatchedEditableSourceFontUsage(doc)).toEqual([
      { name: 'MissingLocalFont', references: 1, digestReferences: 0 },
    ])

    // Selection font edit rejects/blocks protected-page nodes and preserves weight 400
    const editor = makeEditor(doc)
    for (const protectedId of [libTxt.id, internalTxt.id, auxTxt.id]) {
      const res = applySelectionFont(editor, [protectedId], 'default', { weight: 700 })
      expect(res.status).toBe('blocked')
      expect(res.changedNodes).toBe(0)
      expect(editor.state.doc.nodes[protectedId].textStyle?.weight).toBe(400)
    }

    // Negative control: editable local text commits cleanly
    const ok = applySelectionFont(editor, [localTxt.id], 'default', { weight: 700 })
    expect(ok.status).toBe('committed')
    expect(ok.changedNodes).toBe(1)
    expect(editor.state.doc.nodes[localTxt.id].textStyle?.weight).toBe(700)
  })
})
