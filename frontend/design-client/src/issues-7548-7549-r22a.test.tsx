// @vitest-environment jsdom
// CPU jsdom + real Rust WASM Editor test; no GPU/browser-layout claim.
import { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BlurEffectPanel } from './BlurEffectPanel'
import { progressiveExceedsUniformMax, removeBlurStop, setProgressiveMode } from './blur-settings'
import { splitColorAlpha } from './ColorPickerPopover'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { createGlassEffect, GlassEffectPanel } from './GlassEffectPanel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, stroke, type DesignDocument, type DesignNode, type Effect } from './model'
import { PendingEditContext } from './pending-edit-context'
import { RepeatPanel } from './RepeatPanel'
import { addSpatialEffect, PreserveDepthControl, SpatialEffectRow } from './SpatialEffectsPanel'
import { profilePreset } from './stroke-profile'
import { StrokeProfilePanel } from './StrokeProfilePanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function commitNumber(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    setInputValue(input, value)
  })
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    btn => btn.textContent?.trim() === text || btn.getAttribute('aria-label') === text,
  )
}

function addExternalLibraryPage(doc: DesignDocument, libNodes: DesignNode[]) {
  const libPageId = '11111111-1111-4111-8111-111111111111'
  if (doc.schemaVersion < 8) doc.schemaVersion = 8
  doc.designSystem ??= emptySystem()
  doc.designSystem.libraries ??= {}
  doc.designSystem.libraries['ext-lib'] = {
    pageId: libPageId,
    name: 'External Read-Only Library',
    version: 1,
    digest: '0'.repeat(64),
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({
    id: libPageId,
    name: 'External Library',
    background: '#ffffff',
    children: libNodes.map(item => item.id),
  })
  for (const item of libNodes) {
    doc.nodes[item.id] = item
  }
  return libPageId
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    const activeRoot = root
    await act(async () => { activeRoot.unmount() })
  }
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('#7548 StrokeProfilePanel, SpatialEffectsPanel, and RepeatPanel', () => {
  test('StrokeProfilePanel.changeSideWeight unbinds edited strokeWeights.<i> while keeping sibling bindings and supporting Undo', async () => {
    const doc = blank('Stroke side binding #7548')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.tokens = 'Default'
    system.variables.topStroke = { name: 'TopStroke', collection: 'tokens', kind: 'number', values: { Default: 8 } }
    system.variables.rightStroke = { name: 'RightStroke', collection: 'tokens', kind: 'number', values: { Default: 3 } }

    const rect = node('rectangle', 10, 10, 120, 80)
    rect.strokes = [stroke('#3b82f6', 4)]
    rect.strokeWeights = [8, 3, 2, 2]
    rect.bindings = { 'strokeWeights.0': 'topStroke', 'strokeWeights.1': 'rightStroke' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = track(new Editor(doc))
    editor.select([rect.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <StrokeProfilePanel
            n={snap.doc.nodes[rect.id]}
            index={0}
            editor={editor}
            update={(fn, label) => editor.updateProperties([rect.id], fn, label)}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root?.render(<Harness />) })
    const topInput = host?.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')
    expect(topInput).not.toBeNull()
    expect(topInput?.value).toBe('8')

    await commitNumber(topInput as HTMLInputElement, '2')
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['strokeWeights.0']).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].strokeWeights).toEqual([2, 3, 2, 2])
    // Negative control: sibling side binding stays intact.
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['strokeWeights.1']).toBe('rightStroke')

    // Undo restores both the bound value and the variable binding atomically.
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['strokeWeights.0']).toBe('topStroke')
    expect(editor.state.doc.nodes[rect.id].strokeWeights).toEqual([8, 3, 2, 2])
  })

  test('StrokeProfilePanel disables all controls and never enters width tool under read-only or external library pages', async () => {
    const doc = blank('Stroke RO #7548')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.strokes = [{ ...stroke('#111111', 4), widthProfile: profilePreset('spindle', true) }]
    rect.strokeWeights = [4, 2, 2, 2]
    rect.dynamicStroke = { frequency: 4, wiggle: 2, smoothen: 0.5 }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const libRect = node('rectangle', 0, 0, 100, 60)
    libRect.strokes = [{ ...stroke('#111111', 4), widthProfile: profilePreset('spindle', true) }]
    libRect.strokeWeights = [4, 2, 2, 2]
    libRect.dynamicStroke = { frequency: 4, wiggle: 2, smoothen: 0.5 }
    addExternalLibraryPage(doc, [libRect])

    const editor = track(new Editor(doc))
    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    expect(editor.readOnly).toBe(true)

    const updateSpy = vi.fn()
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <StrokeProfilePanel n={editor.state.doc.nodes[rect.id]} index={0} editor={editor} update={updateSpy} />
        </PendingEditContext.Provider>,
      )
    })

    const sideTrigger = host?.querySelector<HTMLButtonElement>('button[aria-label="四边描边"]')
    const profileTrigger = host?.querySelector<HTMLButtonElement>('button[aria-label="宽度轮廓"]')
    const dynamicCheck = host?.querySelector<HTMLInputElement>('input[aria-label="启用动态描边"]')
    const widthToolBtn = buttonByText(host as ParentNode, '在画布调整宽度')
    const addPointBtn = buttonByText(host as ParentNode, '＋ 添加宽度点')
    const deletePointBtn = host?.querySelector<HTMLButtonElement>('button[aria-label="删除宽度点 1"]')
    const topInput = host?.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')
    const freqInput = host?.querySelector<HTMLInputElement>('input[aria-label="频率"]')

    expect(sideTrigger?.disabled).toBe(true)
    expect(profileTrigger?.disabled).toBe(true)
    expect(dynamicCheck?.disabled).toBe(true)
    expect(widthToolBtn?.disabled).toBe(true)
    expect(addPointBtn?.disabled).toBe(true)
    expect(deletePointBtn?.disabled).toBe(true)
    expect(topInput?.disabled).toBe(true)
    expect(freqInput?.disabled).toBe(true)

    await act(async () => { widthToolBtn?.click() })
    expect(editor.state.tool).toBe('select')
    expect(updateSpy).not.toHaveBeenCalled()

    // Clear read-only; external library node must still be fully disabled even while active page is page 0.
    editor.setMutationRestriction(undefined, 'file-readonly')
    expect(editor.readOnly).toBe(false)
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <StrokeProfilePanel n={editor.state.doc.nodes[libRect.id]} index={0} editor={editor} update={updateSpy} />
        </PendingEditContext.Provider>,
      )
    })
    const libWidthBtn = buttonByText(host as ParentNode, '在画布调整宽度')
    expect(libWidthBtn?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="四边描边"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="宽度轮廓"]')?.disabled).toBe(true)
    await act(async () => { libWidthBtn?.click() })
    expect(editor.state.tool).toBe('select')
  })

  test('addSpatialEffect blocks external library frames, read-only mode, and Sketch locked layers while allowing editable frames', () => {
    const doc = blank('Spatial guard #7548')
    const editFrame = node('frame', 0, 0, 200, 120)
    const editRect = node('rectangle', 10, 10, 80, 60)
    const lockedRect = node('rectangle', 100, 10, 80, 60)
    lockedRect.locked = true
    doc.nodes[editFrame.id] = editFrame
    doc.nodes[editRect.id] = editRect
    doc.nodes[lockedRect.id] = lockedRect
    doc.pages[0].children = [editFrame.id, editRect.id, lockedRect.id]

    const libFrame = node('frame', 0, 0, 200, 120)
    addExternalLibraryPage(doc, [libFrame])

    const editor = track(new Editor(doc))

    // External read-only library frame rejects both pose and perspective.
    expect(addSpatialEffect(editor, libFrame.id, 'pose')).toBe(false)
    expect(addSpatialEffect(editor, libFrame.id, 'perspective')).toBe(false)
    expect(editor.authoredDocument.nodes[libFrame.id].spatial).toBeUndefined()

    // Negative control: non-frame editable rectangle rejects perspective via Rust WASM, accepts pose.
    expect(addSpatialEffect(editor, editRect.id, 'perspective')).toBe(false)
    expect(addSpatialEffect(editor, editFrame.id, 'pose')).toBe(true)
    expect(addSpatialEffect(editor, editFrame.id, 'perspective')).toBe(true)
    expect(editor.authoredDocument.nodes[editFrame.id].spatial?.pose).toBeDefined()
    expect(editor.authoredDocument.nodes[editFrame.id].spatial?.perspective).toBeDefined()

    // Read-only mode blocks addSpatialEffect on editable nodes.
    editor.setMutationRestriction('Read-only', 'file-readonly')
    expect(addSpatialEffect(editor, editRect.id, 'pose')).toBe(false)
    expect(editor.authoredDocument.nodes[editRect.id].spatial).toBeUndefined()
    editor.setMutationRestriction(undefined, 'file-readonly')

    // Sketch mode blocks addSpatialEffect on locked layers.
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    expect(addSpatialEffect(editor, lockedRect.id, 'pose')).toBe(false)
    expect(editor.authoredDocument.nodes[lockedRect.id].spatial).toBeUndefined()
  })

  test('SpatialEffectRow reset restores visible and backfaceVisible, and SpatialEffectRow / PreserveDepthControl disable under read-only and library pages', async () => {
    const doc = blank('Spatial reset & RO #7548')
    doc.schemaVersion = 25
    const frame = node('frame', 0, 0, 200, 140)
    frame.spatial = {
      pose: {
        rotateX: 45,
        rotateY: -20,
        rotateZ: 15,
        depth: 30,
        origin: [0.2, 0.8],
        visible: false,
        backfaceVisible: false,
        extrusion: { depth: 12, color: '#ff0000', lighting: 0.7 },
      },
      perspective: { distance: 600, visible: true, origin: [0.25, 0.75] },
    }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const libFrame = node('frame', 0, 0, 200, 140)
    libFrame.spatial = {
      pose: { rotateX: 20, rotateY: 10, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    addExternalLibraryPage(doc, [libFrame])

    const editor = track(new Editor(doc))

    function Harness({ targetId }: { targetId: string }) {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const layer = snap.doc.nodes[targetId]
      return (
        <PendingEditContext.Provider value={editor}>
          <SpatialEffectRow editor={editor} layer={layer} kind="pose" open onOpen={() => {}} />
          <PreserveDepthControl editor={editor} layer={layer} />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root?.render(<Harness targetId={frame.id} />) })
    const resetBtn = host?.querySelector<HTMLButtonElement>('[data-testid="spatial-preset-reset"]')
    expect(resetBtn).not.toBeNull()
    expect(resetBtn?.disabled).toBe(false)
    await act(async () => { resetBtn?.click() })

    const pose = editor.authoredDocument.nodes[frame.id].spatial?.pose
    expect(pose).toEqual({
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0,
      depth: 0,
      origin: [0.5, 0.5],
      visible: true,
      backfaceVisible: true,
    })

    // Undo restores hidden visibility, hidden backface, and extrusion.
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[frame.id].spatial?.pose?.visible).toBe(false)
    expect(editor.authoredDocument.nodes[frame.id].spatial?.pose?.backfaceVisible).toBe(false)
    expect(editor.authoredDocument.nodes[frame.id].spatial?.pose?.extrusion?.depth).toBe(12)

    // Under read-only mode, SpatialEffectRow controls and PreserveDepthControl radios are disabled.
    editor.setMutationRestriction('Read-only', 'file-readonly')
    await act(async () => { root?.render(<Harness targetId={frame.id} />) })
    expect(host?.querySelector<HTMLButtonElement>('[data-testid="spatial-preset-reset"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="启用 3D 变换"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="移除 3D 变换"]')?.disabled).toBe(true)
    const radios = [...(host?.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]') ?? [])]
    expect(radios).toHaveLength(2)
    expect(radios.every(radio => radio.disabled)).toBe(true)
    const radioGroup = host?.querySelector<HTMLElement>('[role="radiogroup"]')
    await act(async () => {
      radios[1].click()
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(editor.authoredDocument.nodes[frame.id].spatial?.preserve3d).toBeUndefined()

    // Under external read-only library page (even with readOnly off), controls stay disabled.
    editor.setMutationRestriction(undefined, 'file-readonly')
    await act(async () => { root?.render(<Harness targetId={libFrame.id} />) })
    expect(host?.querySelector<HTMLButtonElement>('[data-testid="spatial-preset-reset"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="移除 3D 变换"]')?.disabled).toBe(true)
    const libRadios = [...(host?.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]') ?? [])]
    expect(libRadios.every(radio => radio.disabled)).toBe(true)
  })

  test('RepeatPanel disables all controls and rejects mutations in read-only mode and on external library pages', async () => {
    const doc = blank('RepeatPanel RO #7548')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const libRect = node('rectangle', 0, 0, 80, 60)
    addExternalLibraryPage(doc, [libRect])

    const editor = track(new Editor(doc))

    function Harness({ targetId }: { targetId: string }) {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <RepeatPanel editor={editor} node={snap.doc.nodes[targetId]} />
        </PendingEditContext.Provider>
      )
    }

    // External library node: disabled & cannot add repeat.
    await act(async () => { root?.render(<Harness targetId={libRect.id} />) })
    const libAdd = buttonByText(host as ParentNode, '添加重复变换')
    expect(libAdd?.disabled).toBe(true)
    await act(async () => { libAdd?.click() })
    expect(editor.authoredDocument.nodes[libRect.id].repeat).toBeUndefined()

    // Editable node in read-only mode: add button disabled.
    editor.setMutationRestriction('Read-only', 'file-readonly')
    await act(async () => { root?.render(<Harness targetId={rect.id} />) })
    const roAdd = buttonByText(host as ParentNode, '添加重复变换')
    expect(roAdd?.disabled).toBe(true)
    await act(async () => { roAdd?.click() })
    expect(editor.authoredDocument.nodes[rect.id].repeat).toBeUndefined()

    // Negative control: writable editable node can add repeat; then read-only disables all 8 fields + remove + bake.
    editor.setMutationRestriction(undefined, 'file-readonly')
    await act(async () => { root?.render(<Harness targetId={rect.id} />) })
    const writableAdd = buttonByText(host as ParentNode, '添加重复变换')
    expect(writableAdd?.disabled).toBe(false)
    await act(async () => { writableAdd?.click() })
    expect(editor.authoredDocument.nodes[rect.id].repeat?.count).toBe(3)

    editor.setMutationRestriction('Read-only', 'file-readonly')
    await act(async () => { root?.render(<Harness targetId={rect.id} />) })
    const inputs = [...(host?.querySelectorAll<HTMLInputElement>('input') ?? [])]
    expect(inputs.length).toBe(8)
    expect(inputs.every(input => input.disabled)).toBe(true)
    expect(buttonByText(host as ParentNode, '移除重复（保留源）')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('[data-testid="bake-repeat-button"]')?.disabled).toBe(true)
  })
})

describe('#7549 BlurEffectPanel, blur-settings, Inspector, SketchStyleSections, and GlassEffectPanel', () => {
  test('Figma BlurEffectPanel unbinds effects.0.radius on manual edit and progressive switch (preventing 16->256 explosion) while preserving binding on unrelated edits', async () => {
    const doc = blank('Blur binding #7549')
    doc.schemaVersion = 9
    const system = doc.designSystem = emptySystem()
    system.collections.blur = { name: 'Blur', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.blur = 'Default'
    system.variables.blur16 = { name: 'Blur16', collection: 'blur', kind: 'number', values: { Default: 16 } }
    system.variables.blur1 = { name: 'Blur1', collection: 'blur', kind: 'number', values: { Default: 1 } }

    const rect = node('rectangle', 0, 0, 120, 80)
    const blur = effect('background-blur')
    blur.radius = 16
    rect.effects = [blur]
    rect.bindings = { 'effects.0.radius': 'blur16' }

    const rectOne = node('rectangle', 150, 0, 120, 80)
    const blurOne = effect('blur')
    blurOne.radius = 1
    rectOne.effects = [blurOne]
    rectOne.bindings = { 'effects.0.radius': 'blur1' }

    doc.nodes[rect.id] = rect
    doc.nodes[rectOne.id] = rectOne
    doc.pages[0].children = [rect.id, rectOne.id]

    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const trigger = host?.querySelector<HTMLButtonElement>('.blur-settings-trigger')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger?.click() })

    // Negative control: editing unrelated saturation keeps effects.0.radius bound.
    const satInput = document.querySelector<HTMLInputElement>('input[aria-label="饱和度"]')
    expect(satInput).not.toBeNull()
    await commitNumber(satInput as HTMLInputElement, '0.5')
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBe('blur16')
    expect(editor.state.doc.nodes[rect.id].effects[0].radius).toBe(16)

    // Manual radius edit unbinds effects.0.radius and commits 40 without Rust reverting to 16.
    const blurInput = document.querySelector<HTMLInputElement>('input[aria-label="模糊"]')
    expect(blurInput).not.toBeNull()
    await commitNumber(blurInput as HTMLInputElement, '40')
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].effects[0].radius).toBe(40)

    // Undo restores radius=16 and binding; switching to Progressive unbinds and yields 1 * 16 = 16px (NOT 256px!).
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBe('blur16')
    expect(editor.state.doc.nodes[rect.id].effects[0].radius).toBe(16)

    const progressiveBtn = buttonByText(document, '渐进')
    expect(progressiveBtn).not.toBeNull()
    await act(async () => { progressiveBtn?.click() })
    const fx = editor.state.doc.nodes[rect.id].effects[0]
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(fx.radius).toBe(1)
    expect(fx.gradientBlur?.endCount).toBe(16)
    expect(fx.radius * (fx.gradientBlur?.endCount ?? 0)).toBe(16)

    // Edge case: bound radius=1 switching to Progressive also unbinds even though numeric radius stays 1.
    await act(async () => { editor.select([rectOne.id]) })
    const triggerOne = host?.querySelector<HTMLButtonElement>('.blur-settings-trigger')
    await act(async () => { triggerOne?.click() })
    const progressiveOne = buttonByText(document, '渐进')
    await act(async () => { progressiveOne?.click() })
    expect(editor.authoredDocument.nodes[rectOne.id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(editor.state.doc.nodes[rectOne.id].effects[0].gradientBlur?.endCount).toBe(1)
  })

  test('Sketch BlurEffectPanel via SketchStyleSections unbinds effects.0.radius on manual edit and progressive switch', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch blur binding #7549')
    doc.schemaVersion = 18
    const system = doc.designSystem = emptySystem()
    system.collections.blur = { name: 'Blur', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.blur = 'Default'
    system.variables.blur16 = { name: 'Blur16', collection: 'blur', kind: 'number', values: { Default: 16 } }

    const rect = node('rectangle', 0, 0, 120, 80)
    const blur = effect('gaussian-blur')
    blur.radius = 16
    rect.effects = [blur]
    rect.bindings = { 'effects.0.radius': 'blur16' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const trigger = host?.querySelector<HTMLButtonElement>('.blur-settings-trigger')
    await act(async () => { trigger?.click() })
    const blurInput = document.querySelector<HTMLInputElement>('input[aria-label="模糊"]')
    await commitNumber(blurInput as HTMLInputElement, '32')
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].effects[0].radius).toBe(32)

    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBe('blur16')

    const linearBtn = buttonByText(document, '线性渐进')
    expect(linearBtn).not.toBeNull()
    await act(async () => { linearBtn?.click() })
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].effects[0].gradientBlur?.sketch?.shape).toBe('linear')
  })

  test('Sketch progressive blur stop deletion re-normalizes effect.radius and remaining stop strengths', async () => {
    const blur = effect('gaussian-blur')
    blur.radius = 20
    blur.gradientBlur = {
      start: [60, 0],
      end: [60, 80],
      startCount: 1,
      endCount: 1,
      smooth: true,
      sketch: {
        shape: 'linear',
        ellipse: 0,
        stops: [
          { offset: 0, strength: 0 },
          { offset: 0.5, strength: 0.5 },
          { offset: 1, strength: 1 },
        ],
      },
    }

    let latest: Effect = blur
    function Harness() {
      const [fx, setFx] = useState(blur)
      const [stopIndex, setStopIndex] = useState(2)
      return (
        <BlurEffectPanel
          effect={fx}
          layer={{ width: 120, height: 80 }}
          label="图层模糊"
          sketchModes
          blurStopIndex={stopIndex}
          onSelectBlurStop={setStopIndex}
          styleScale={1}
          coordinateScale={[1, 1]}
          openOnCreate
          onOpened={() => {}}
          onChange={(_label, apply) => {
            setFx(prev => {
              const next = structuredClone(prev)
              apply(next)
              latest = next
              return next
            })
          }}
          actions={null}
        />
      )
    }

    await act(async () => { root?.render(<Harness />) })
    const deleteBtn = buttonByText(document, '删除模糊停靠点')
    expect(deleteBtn).not.toBeNull()
    expect(deleteBtn?.disabled).toBe(false)
    await act(async () => { deleteBtn?.click() })

    expect(latest.radius).toBe(10)
    expect(latest.gradientBlur?.sketch?.stops).toEqual([
      { offset: 0, strength: 0 },
      { offset: 0.5, strength: 1 },
    ])
    // Cannot delete when only 2 stops remain.
    expect(buttonByText(document, '删除模糊停靠点')?.disabled).toBe(true)
    expect(removeBlurStop(latest, 0)).toBe(false)

    // Edge case: deleting peak stop when all remaining stops are 0 avoids NaN.
    const zeroRemaining = effect('gaussian-blur')
    zeroRemaining.radius = 20
    zeroRemaining.gradientBlur = {
      start: [60, 0],
      end: [60, 80],
      startCount: 1,
      endCount: 1,
      smooth: true,
      sketch: {
        shape: 'linear',
        ellipse: 0,
        stops: [
          { offset: 0, strength: 0 },
          { offset: 0.5, strength: 0 },
          { offset: 1, strength: 1 },
        ],
      },
    }
    expect(removeBlurStop(zeroRemaining, 2)).toBe(true)
    expect(zeroRemaining.radius).toBe(0)
    expect(zeroRemaining.gradientBlur.sketch?.stops).toEqual([
      { offset: 0, strength: 0 },
      { offset: 0.5, strength: 0 },
    ])
  })

  test('Figma progressive->uniform button checks both startCount*radius>1000 and endCount*radius>1000 consistently with setProgressiveMode', async () => {
    const startOver = effect('blur')
    startOver.radius = 20
    startOver.gradientBlur = { start: [0, 0], end: [0, 100], startCount: 60, endCount: 1, smooth: true }
    expect(progressiveExceedsUniformMax(startOver)).toBe(true)

    const endOver = effect('blur')
    endOver.radius = 20
    endOver.gradientBlur = { start: [0, 0], end: [0, 100], startCount: 1, endCount: 60, smooth: true }
    expect(progressiveExceedsUniformMax(endOver)).toBe(true)

    const atLimit = effect('blur')
    atLimit.radius = 20
    atLimit.gradientBlur = { start: [0, 0], end: [0, 100], startCount: 50, endCount: 1, smooth: true }
    expect(progressiveExceedsUniformMax(atLimit)).toBe(false)

    const renderPanel = async (fx: Effect, onChange: (label: string, apply: (effect: Effect) => void) => void) => {
      await act(async () => {
        root?.render(
          <BlurEffectPanel
            effect={fx}
            layer={{ width: 100, height: 100 }}
            label="图层模糊"
            styleScale={1}
            coordinateScale={[1, 1]}
            openOnCreate
            onOpened={() => {}}
            onChange={onChange}
            actions={null}
          />,
        )
      })
    }

    // startCount * radius = 1200 > 1000 -> Uniform button must be disabled.
    const spy = vi.fn()
    await renderPanel(startOver, spy)
    const uniformStartOver = buttonByText(document, '均匀')
    expect(uniformStartOver?.disabled).toBe(true)
    setProgressiveMode(startOver, false, 100, 100)
    expect(startOver.gradientBlur).toBeDefined()

    // endCount * radius = 1200 > 1000 -> Uniform button must be disabled.
    await renderPanel(endOver, spy)
    expect(buttonByText(document, '均匀')?.disabled).toBe(true)

    // Negative control: startCount * radius = 1000 <= 1000 -> enabled and switches cleanly to uniform 1000.
    let updated: Effect = structuredClone(atLimit)
    await renderPanel(updated, (_label, apply) => {
      const next = structuredClone(updated)
      apply(next)
      updated = next
    })
    const uniformAtLimit = buttonByText(document, '均匀')
    expect(uniformAtLimit?.disabled).toBe(false)
    await act(async () => { uniformAtLimit?.click() })
    expect(updated.gradientBlur).toBeUndefined()
    expect(updated.radius).toBe(1000)
  })

  test('Sketch GlassEffectPanel unbinds tintColor on Clear material and tint opacity edit, blocks locked layers, and excludes protected library pages from ownerNodeId fallback', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 50, right: 128, bottom: 78, width: 28, height: 28, x: 100, y: 50, toJSON() {},
    } as DOMRect)
    const doc = blank('Glass binding & lock #7549')
    doc.schemaVersion = 8
    const system = doc.designSystem = emptySystem()
    system.collections.colors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.colors = 'Default'
    const tintValue = 'color(srgb 0.2314 0.5098 0.9647 / 0.5)'
    system.variables.tintBlue50 = { name: 'TintBlue50', collection: 'colors', kind: 'color', values: { Default: tintValue } }

    const makeGlassCard = (locked: boolean) => {
      const card = node('rectangle', 0, 0, 120, 80)
      card.locked = locked
      const glass = createGlassEffect('sketch')
      glass.glass = {
        depth: 8,
        refraction: 0.5,
        dispersion: 0,
        lightAngle: 45,
        lightIntensity: 0.5,
        material: 'tinted',
        tintColor: tintValue,
      }
      card.effects = [glass]
      card.bindings = { 'effects.0.glass.tintColor': 'tintBlue50' }
      return card
    }

    const editableCard = makeGlassCard(false)
    const lockedCard = makeGlassCard(true)
    doc.nodes[editableCard.id] = editableCard
    doc.nodes[lockedCard.id] = lockedCard
    doc.pages[0].children = [editableCard.id, lockedCard.id]

    const libCard = makeGlassCard(false)
    addExternalLibraryPage(doc, [libCard])

    const editor = track(new Editor(doc))
    editor.select([editableCard.id])

    // 1. Unlocked Sketch glass via Inspector: tint opacity edit unbinds tintColor and keeps 90% alpha.
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const trigger = host?.querySelector<HTMLButtonElement>('.glass-settings-trigger')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger?.click() })

    const opacityInput = document.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]')
    expect(opacityInput).not.toBeNull()
    await commitNumber(opacityInput as HTMLInputElement, '90')
    expect(editor.authoredDocument.nodes[editableCard.id].bindings?.['effects.0.glass.tintColor']).toBeUndefined()
    const afterOpacity = editor.state.doc.nodes[editableCard.id].effects[0].glass?.tintColor ?? ''
    expect(Number(splitColorAlpha(afterOpacity).opacity)).toBeCloseTo(90, 4)

    // Undo restores binding & 50% tint; editing base color to #ff0000 on unlocked card unbinds and applies new tint.
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[editableCard.id].bindings?.['effects.0.glass.tintColor']).toBe('tintBlue50')

    const editableSwatch = document.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-tint"] button.color-swatch-trigger')
    expect(editableSwatch).not.toBeNull()
    await act(async () => { editableSwatch?.click() })
    const hexInput = document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label="填充颜色值"]')
    expect(hexInput).not.toBeNull()
    await act(async () => { setInputValue(hexInput as HTMLInputElement, '#ff0000') })
    await act(async () => { buttonByText(document, '应用')?.click() })
    expect(editor.authoredDocument.nodes[editableCard.id].bindings?.['effects.0.glass.tintColor']).toBeUndefined()
    const afterColor = editor.state.doc.nodes[editableCard.id].effects[0].glass?.tintColor ?? ''
    expect(splitColorAlpha(afterColor).color).toBe('color(srgb 1 0 0)')
    expect(Number(splitColorAlpha(afterColor).opacity)).toBeCloseTo(50, 4)
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[editableCard.id].bindings?.['effects.0.glass.tintColor']).toBe('tintBlue50')

    // Switching material to Clear unbinds tintColor so Rust never resurrects it.
    const materialTrigger = document.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-material"] button.app-select-trigger')
    expect(materialTrigger).not.toBeNull()
    await act(async () => { materialTrigger?.click() })
    const clearOption = document.querySelector<HTMLButtonElement>('[role="option"][data-value="clear"]')
    expect(clearOption).not.toBeNull()
    await act(async () => { clearOption?.click() })

    expect(editor.authoredDocument.nodes[editableCard.id].bindings?.['effects.0.glass.tintColor']).toBeUndefined()
    expect(editor.state.doc.nodes[editableCard.id].effects[0].glass?.material).toBe('clear')
    expect(editor.state.doc.nodes[editableCard.id].effects[0].glass?.tintColor).toBeUndefined()

    // 2. Locked Sketch glass mounted directly (no Inspector fieldset): cannot bypass lock even if color dialog was already open when locked.
    function StandaloneGlass({ targetId, omitNodeId = false }: { targetId: string; omitNodeId?: boolean }) {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const fx = snap.doc.nodes[targetId].effects[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <GlassEffectPanel
            effect={fx}
            editor={editor}
            nodeId={omitNodeId ? undefined : targetId}
            effectIndex={omitNodeId ? undefined : 0}
            mode="sketch"
            styleScale={1}
            openOnCreate
            onOpened={() => {}}
            onChange={apply => editor.updateProperties([targetId], target => {
              const current = target.effects.find(item => item.id === fx.id)
              if (current?.glass) apply(current)
            }, '修改玻璃效果')}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root?.render(<StandaloneGlass targetId={lockedCard.id} />) })
    expect(document.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]')?.disabled).toBe(true)
    const swatch = document.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-tint"] button.color-swatch-trigger')
    expect(swatch?.matches(':disabled')).toBe(true)

    // A lock acquired during an open edit immediately dismisses the picker
    // and prevents a stale Apply action from committing the draft.
    await act(async () => { editor.update([lockedCard.id], { locked: false }, '切换锁定') })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-tint"] button.color-swatch-trigger')?.click() })
    const lockedHex = document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label="填充颜色值"]')
    expect(lockedHex).not.toBeNull()
    await act(async () => { setInputValue(lockedHex as HTMLInputElement, '#ff0000') })
    const apply = buttonByText(document, '应用')
    expect(apply?.isConnected).toBe(true)
    await act(async () => { editor.update([lockedCard.id], { locked: true }, '切换锁定') })
    expect(lockedHex?.isConnected).toBe(false)
    expect(apply?.isConnected).toBe(false)
    expect(document.querySelector('[data-testid="sketch-glass-tint"] button.color-swatch-trigger')?.matches(':disabled')).toBe(true)
    await act(async () => { apply?.click() })
    expect(editor.authoredDocument.nodes[lockedCard.id].bindings?.['effects.0.glass.tintColor']).toBe('tintBlue50')
    expect(editor.state.doc.nodes[lockedCard.id].effects[0].glass?.tintColor).toBe(tintValue)

    // 3. External library page node: omitting nodeId must NOT match libCard via fallback scan.
    await act(async () => { root?.render(<StandaloneGlass targetId={libCard.id} omitNodeId />) })
    const tintContainer = document.querySelector<HTMLElement>('[data-testid="sketch-glass-tint"] .sketch-variable-color-input')
    expect(tintContainer?.dataset.variablePath).toBeUndefined()
    expect(tintContainer?.dataset.boundVariable).toBeUndefined()

    // Explicit nodeId on external library page node disables controls and blocks mutation.
    await act(async () => { root?.render(<StandaloneGlass targetId={libCard.id} />) })
    expect(document.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-material"] button.app-select-trigger')?.disabled).toBe(true)
  })
})
