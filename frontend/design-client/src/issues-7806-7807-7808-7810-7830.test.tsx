import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { blank, defaultLayout, effect, node, paint, stroke, uid, validateDocument, type DesignDocument, type Paint } from './model'
import { Editor } from './engine'
import { installDom, installTestGlobals } from './test-dom'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { expressionType, LOGIC_LIMITS, validateLogicActions, type Expr } from './prototype-logic'
import { createClip } from './animation'
import { AnimationPlayback, createClipBakeSource, startOrchestratedPlayback } from './animation-orchestrator'
import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { FIGMA_KEYBOARD_LAYOUTS, interfacePreference } from './interface-preference'
import { resolveShortcut, shortcutBindings, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { setFigmaDevMode } from './figma-dev-mode'
import { applyFigmaTextShortcut, commitTextIndentation } from './figma-text-shortcuts'
import { dragBlurEffectParameter, rotateGradientPaint } from './canvas-material-handles'
import { adjustLayoutHandle, layoutHandles, mutateGridTrackCount, resizeGridTrack } from './canvas-layout-handles'
import { constrainToAngles, penHandleMove, penPointerDown, popPenPoint, type PenDraft } from './pen-geometry'
import { applyFigDocumentSemantics, figVariableScopes, importFigVariableNodes } from './import-fig-document'
import { captureCanvasSnapshot, diffCanvasSnapshots, revertDesignChanges } from './design-ai/design-changes'
import { searchProviderPresets } from './design-ai/provider-presets'
import { cancelImageCropEdit, imageCropEditOwned, previewImageCrop, resizeCropBounds } from './image-editing'
import { captureImmutableTransforms, freezeOwnedDocument, immutableDocument, projectedNode, projectedOverlayDocument, projectionShape, publishImmutableRows } from './immutable-document'
import { acceptCanvasColor, cancelCanvasColorPicker, LOUPE_SPAN, pickSelectionColor, readLoupeSpan, rememberLoupeSpan, useCanvasColorPicker } from './canvas-color-picker'
import { mountRotationSource, rotationSourcePlan } from './rotation-source-preview'

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
}

function key(value: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: value,
    code: value.length === 1 && /[a-z]/i.test(value) ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  setFigmaDevMode(false)
  interfacePreference.reset()
})

// ---------------------------------------------------------------------------
// Issue #7806
// ---------------------------------------------------------------------------
describe('Issue #7806: prototype-logic, animation-orchestrator, PrototypeLogicBuilder', () => {
  test('prototype-logic guards Object.prototype keys with Object.hasOwn and enforces limits + constant timing fold', () => {
    const doc = blank('Proto7806')
    doc.schemaVersion = 36
    doc.designSystem = {
      collections: { c1: { name: 'Theme', modes: ['Light'], defaultMode: 'Light' } },
      variables: {
        vNum: { name: 'Num', collection: 'c1', kind: 'number', values: { Light: 1 } },
        vStr: { name: 'Str', collection: 'c1', kind: 'string', values: { Light: 'hi' } },
        vTime: { name: 'Dur', collection: 'c1', kind: 'timing', values: { Light: 300 } },
      },
      activeModes: { c1: 'Light' },
      styles: {},
      libraries: {},
    }

    // Prototype keys must raise structured validation errors instead of uncaught TypeError
    expect(() => expressionType({ kind: 'toString' } as unknown as Expr, doc)).toThrow('Unknown prototype expression field')
    expect(() => expressionType({ kind: 'variable', id: 'toString' }, doc)).toThrow('Prototype expression variable missing or unsupported')
    expect(() => validateLogicActions(doc, [
      { kind: 'set-variable', targetVariableSetId: 'toString', targetVariableModeId: 'Light' },
    ])).toThrow('Missing prototype variable collection')
    expect(() => validateLogicActions(doc, [
      { kind: 'set-variable', targetVariable: 'toString', value: 1 },
    ])).toThrow('Missing prototype variable')

    // Over-limit number and string literals must be rejected
    expect(() => validateLogicActions(doc, [
      { kind: 'set-variable', targetVariable: 'vNum', value: 1e300 },
    ])).toThrow('Prototype value type mismatch')
    expect(() => validateLogicActions(doc, [
      { kind: 'set-variable', targetVariable: 'vStr', value: 'a'.repeat(LOGIC_LIMITS.stringBytes + 100) },
    ])).toThrow('Prototype value type mismatch')

    // Constant-folded negative timing expression must be rejected
    expect(() => validateLogicActions(doc, [{
      kind: 'set-variable',
      targetVariable: 'vTime',
      expression: { kind: 'unary', op: 'negate', arg: { kind: 'literal', value: 500 } },
    }])).toThrow('Prototype value type mismatch')
    expect(() => validateLogicActions(doc, [{
      kind: 'set-variable',
      targetVariable: 'vTime',
      expression: { kind: 'binary', op: 'subtract', left: { kind: 'literal', value: 100 }, right: { kind: 'literal', value: 500 } },
    }])).toThrow('Prototype value type mismatch')

    // Positive constant timing expression still passes
    expect(() => validateLogicActions(doc, [{
      kind: 'set-variable',
      targetVariable: 'vTime',
      expression: { kind: 'binary', op: 'add', left: { kind: 'literal', value: 100 }, right: { kind: 'literal', value: 250 } },
    }])).not.toThrow()
  })

  test('animation-orchestrator blocks cross-page playback, keeps seek(durationMs) scrubbable, and rejects prototype nodeId bake', () => {
    const doc = blank('Anim7806')
    const page1Id = doc.pages[0].id
    const page2Id = uid()
    const rect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages.push({ id: page2Id, name: 'Page 2', background: '#ffffff', children: [rect.id] })
    const clipP2 = createClip(doc, page2Id, [rect.id])
    doc.animations = [clipP2]

    // Cross-page start must return playback: null
    const wrongPage = startOrchestratedPlayback(doc, { clipId: clipP2.id, pageId: page1Id }, { isKernelReady: () => true })
    expect(wrongPage.gate).toEqual({ implementation: 'legacy', outcome: 'fallback', fallbackReason: 'missing_source' })
    expect(wrongPage.bake).toBeNull()
    expect(wrongPage.playback).toBeNull()

    // seek(durationMs) must NOT terminate repeat:'once' state machine
    const onEnd = vi.fn()
    const pb = new AnimationPlayback({ durationMs: 1000, repeat: 'once', onEnd })
    expect(pb.start(0)).toBe(true)
    expect(pb.seek(1000)).toMatchObject({ state: 'PLAYING', progress: 1, timeMs: 1000, ended: null, emitted: true })
    expect(onEnd).not.toHaveBeenCalled()
    expect(pb.seek(500)).toMatchObject({ state: 'PLAYING', progress: 0.5, timeMs: 500, ended: null, emitted: true })
    expect(pb.beginScrub()).toBe(true)
    expect(pb.endScrub(250)).toBe(true)
    // Wall-clock tick at durationMs still commits normally
    expect(pb.tick(1000)).toMatchObject({ state: 'COMMITTED', progress: 1, timeMs: 1000, ended: 'COMMIT' })
    expect(onEnd).toHaveBeenCalledTimes(1)

    // createClipBakeSource must reject prototype-chain nodeId like 'toString'
    const protoClip = structuredClone(clipP2)
    protoClip.tracks[0].nodeId = 'toString'
    const protoDoc = { ...doc, animations: [protoClip] }
    expect(createClipBakeSource(() => true).bake(protoDoc, protoClip.id, page2Id)).toBeNull()
  })

  test('PrototypeLogicBuilder clears stale validation alerts when switching interaction events', async () => {
    const dom = installDom(['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle'])
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      interfacePreference.set({ locale: 'zh-CN' })
      const doc = blank('LogicUI7806')
      const frame = node('frame', 0, 0, 200, 120)
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]
      const eventA = { trigger: 'click' as const, actions: [{ kind: 'back' as const }] }
      const eventB = { trigger: 'hover' as const, actions: [{ kind: 'back' as const }] }

      await act(async () => {
        root.render(<PrototypeLogicBuilder doc={doc} event={eventA} onChange={() => {}} />)
      })
      const applyBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes('应用逻辑'))
      expect(applyBtn).toBeTruthy()
      await act(async () => { applyBtn?.click() })
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('交互所属图层不存在')

      // Switching to eventB must clear the stale error alert
      await act(async () => {
        root.render(<PrototypeLogicBuilder doc={doc} event={eventB} ownerId={frame.id} onChange={() => {}} />)
      })
      expect(host.querySelector('[role="alert"]')).toBeNull()
    } finally {
      await act(async () => { root.unmount() })
      dom.window.close()
    }
  })
})

// ---------------------------------------------------------------------------
// Issue #7807
// ---------------------------------------------------------------------------
describe('Issue #7807: international shortcut layouts, canvas menu model, figma text shortcuts', () => {
  test('all 15 Figma keyboard layouts x 3 platforms x desktop/web have zero (modifiers, physicalCode) conflicts', () => {
    const modSignature = (combo: string, platform: 'mac' | 'windows' | 'linux') => {
      const parts = combo === '+' || combo.endsWith('++')
        ? (combo === '+' ? [] : combo.slice(0, -2).split('+'))
        : combo.split('+').slice(0, -1)
      const mods = new Set<string>()
      for (const part of parts) {
        if (part === 'Mod') mods.add(platform === 'mac' ? 'M' : 'C')
        else if (part === 'Ctrl') mods.add('C')
        else if (part === 'Alt') mods.add('A')
        else if (part === 'Shift') mods.add('S')
        else if (part === 'Meta') mods.add('M')
      }
      return [...mods].sort().join('')
    }

    for (const platform of ['mac', 'windows', 'linux'] as const) {
      for (const desktop of [true, false]) {
        for (const { id: keyboardLayout } of FIGMA_KEYBOARD_LAYOUTS) {
          const bindings = shortcutBindings({
            profile: 'figma-like',
            platform,
            uiMode: 'figma',
            keyboardLayout,
            desktop,
          })
          const byKey = new Map<string, Set<string>>()
          for (const b of bindings) {
            if (!b.physicalCode) continue
            const slot = `${modSignature(b.combo, platform)}:${b.physicalCode}`
            const set = byKey.get(slot) ?? new Set<string>()
            set.add(b.command)
            byKey.set(slot, set)
          }
          const collisions = [...byKey.entries()].filter(([, cmds]) => cmds.size > 1)
          expect(collisions, `${platform} desktop=${desktop} ${keyboardLayout}`).toEqual([])
        }
      }
    }

    // Spot-check formerly colliding international chords resolve distinctly
    const itWin: ShortcutContext = { profile: 'figma-like', platform: 'windows', uiMode: 'figma', keyboardLayout: 'it-italian', desktop: true }
    expect(resolveShortcut(key('\\', { code: 'Backquote' }), itWin)?.command).toBe('toggle-ui')
    expect(resolveShortcut(key('Ù', { code: 'Backslash' }), itWin)?.command).toBe('select-parent')
    expect(resolveShortcut(key('À', { code: 'Quote', ctrlKey: true, shiftKey: true }), itWin)?.command).toBe('bring-to-front')
    expect(resolveShortcut(key('Ù', { code: 'Backslash', ctrlKey: true, shiftKey: true }), itWin)?.command).toBe('toggle-pixel-snapping')
    expect(resolveShortcut(key('=', { code: 'Equal', ctrlKey: true, shiftKey: true, altKey: true }), itWin)?.command).toBe('interface-scale-in')
    expect(resolveShortcut(key('Ì', { code: 'Equal', altKey: true }), itWin)?.command).toBe('increase-letter-spacing')

    const esMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', keyboardLayout: 'es-spanish', desktop: true }
    expect(resolveShortcut(key('º', { code: 'Backquote' }), esMac)?.command).toBe('toggle-ui')
    expect(resolveShortcut(key('`', { code: 'BracketLeft' }), esMac)?.command).toBe('select-parent')
  })

  test('Sketch empty-canvas menu emits toggle-layout-guides with cross-platform shortcut and canvasMenuItems honors context.figmaDev', () => {
    const doc = blank('Menu7807')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    try {
      const sketchWin = canvasContextItems(editor, { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' }, 'sketch', 'empty-canvas')
      expect(sketchWin.find(i => i.command === 'toggle-layout-grids')).toBeUndefined()
      expect(sketchWin.find(i => i.command === 'toggle-layout-guides')).toMatchObject({
        command: 'toggle-layout-guides',
        shortcut: 'Alt+L',
      })
      const sketchMac = canvasContextItems(editor, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }, 'sketch', 'empty-canvas')
      expect(sketchMac.find(i => i.command === 'toggle-layout-guides')).toMatchObject({
        command: 'toggle-layout-guides',
        shortcut: '⌃L',
      })

      // canvasMenuItems honors explicit context.figmaDev independently of global figmaDevMode()
      editor.select([rect.id])
      setFigmaDevMode(false)
      const devItems = canvasMenuItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDev: true })
      expect(devItems.some(i => i.command === 'delete')).toBe(false)
      expect(devItems.some(i => i.command === 'copy')).toBe(true)

      setFigmaDevMode(true)
      const editItems = canvasMenuItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDev: false })
      expect(editItems.some(i => i.command === 'delete')).toBe(true)
    } finally {
      editor.dispose()
    }
  })

  test('stepFontSize clamps 1.5px -> 1px and commitTextIndentation enforces readOnly/busy/interaction guards and detaches Figma textStyle', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Text7807')
    doc.schemaVersion = 4
    const text = node('text', 0, 0, 120, 40)
    text.text = 'Hello'
    text.fontSize = 1.5
    doc.designSystem = {
      collections: {},
      variables: {},
      activeModes: {},
      libraries: {},
      styles: {
        ts1: { name: 'Body', kind: 'text', value: { ...text.textStyle, fontSize: 16, paragraphIndent: 0 } },
      },
    }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = new Editor(doc)
    try {
      editor.select([text.id])
      expect(applyFigmaTextShortcut(editor, 'decrease-font-size')).toBe(true)
      expect(editor.state.doc.nodes[text.id].fontSize).toBe(1)
      // Already at min 1px: no-op
      expect(applyFigmaTextShortcut(editor, 'decrease-font-size')).toBe(false)

      // Upper clamp 4095.5 -> 4096
      editor.update([text.id], { fontSize: 4095.5 }, 'near max')
      expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(true)
      expect(editor.state.doc.nodes[text.id].fontSize).toBe(4096)
      expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(false)

      // Attach textStyle to test commitTextIndentation guards and style detachment
      editor.update([text.id], draft => { draft.styleRefs = { textStyle: 'ts1' } }, 'attach style')

      editor.change('lock text', draft => { draft.nodes[text.id].locked = true })
      expect(editor.state.doc.nodes[text.id].locked).toBe(true)
      expect(commitTextIndentation(editor, text.id, 'all', 1)).toBe(false)
      editor.change('unlock text', draft => { draft.nodes[text.id].locked = false })
      expect(editor.state.doc.nodes[text.id].locked).toBe(false)

      editor.setMutationRestriction('Read only')
      expect(commitTextIndentation(editor, text.id, 'all', 1)).toBe(false)
      editor.setMutationRestriction(undefined)

      editor.begin('busy drag')
      expect(commitTextIndentation(editor, text.id, 'all', 1)).toBe(false)
      editor.cancel()

      editor.set({ busy: true })
      expect(commitTextIndentation(editor, text.id, 'all', 1)).toBe(false)
      editor.set({ busy: false })

      // Normal Figma commitTextIndentation indents and detaches styleRefs.textStyle
      expect(commitTextIndentation(editor, text.id, 'all', 1)).toBe(true)
      expect(editor.state.doc.nodes[text.id].textStyle?.paragraphIndent).toBe(16)
      expect(editor.state.doc.nodes[text.id].styleRefs?.textStyle).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })
})

// ---------------------------------------------------------------------------
// Issue #7808
// ---------------------------------------------------------------------------
describe('Issue #7808: finite guards for material/layout handles and pen filledFaces cleanup', () => {
  test('dragBlurEffectParameter and rotateGradientPaint reject non-finite inputs without writing NaN', () => {
    const blur = effect('blur')
    blur.gradientBlur = {
      start: [0, 0],
      end: [100, 0],
      startCount: 0,
      endCount: 20,
      smooth: true,
      sketch: {
        shape: 'linear',
        ellipse: 1,
        stops: [{ offset: 0, strength: 0 }, { offset: 0.5, strength: 0.5 }, { offset: 1, strength: 1 }],
      },
    }
    const effects = [blur]
    expect(dragBlurEffectParameter(effects, undefined, 0, 'blurEndpoint', { blurEndpoint: 'end' }, { width: 200, height: 100 }, { x: 50, y: 0 }, Number.NaN, 0, false)).toBe(false)
    expect(effects[0].gradientBlur?.end).toEqual([100, 0])

    expect(dragBlurEffectParameter(effects, undefined, 0, 'blurStop', { blurStop: 1 }, { width: 200, height: 100 }, { x: Number.NaN, y: 0 }, 0, 0, false)).toBe(false)
    expect(effects[0].gradientBlur?.sketch?.stops[1].offset).toBe(0.5)

    const grad: Paint = {
      ...paint('#ff0000'),
      kind: 'linear',
      angle: 45,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      transform: [1, 0, 0, 1, 0, 0],
    }
    const rotated = rotateGradientPaint(grad, Number.NaN, { width: 200, height: 100 })
    expect(rotated).toBe(grad)
    expect(Number.isFinite(rotated.angle)).toBe(true)
    expect(rotated.transform?.every(Number.isFinite)).toBe(true)
  })

  test('resizeGridTrack, mutateGridTrackCount, and adjustLayoutHandle reject NaN and preserve TS+WASM validity', () => {
    const gridLayout = {
      ...defaultLayout(),
      mode: 'grid' as const,
      columns: 2,
      gridColumns: [{ mode: 'fixed' as const, value: 100 }, { mode: 'fixed' as const, value: 100 }],
      gridRows: [{ mode: 'fixed' as const, value: 60 }, { mode: 'fixed' as const, value: 60 }],
    }
    const resized = resizeGridTrack(gridLayout, 'col', 0, Number.NaN, [100, 100])
    const col0 = resized.gridColumns?.[0]
    expect(col0 && col0.mode === 'fixed' ? col0.value : undefined).toBe(100)

    const mutated = mutateGridTrackCount(gridLayout, 'row', 1, Number.NaN)
    expect(mutated.gridRows).toHaveLength(2)

    const doc = blank('Layout7808')
    const frame = node('frame', 0, 0, 300, 120)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const c1 = node('rectangle', 0, 0, 50, 50)
    const c2 = node('rectangle', 62, 0, 50, 50)
    frame.children = [c1.id, c2.id]
    doc.nodes = { [frame.id]: frame, [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [frame.id]
    const gapHandle = layoutHandles(doc, frame.id).find(h => h.property === 'gap')
    expect(gapHandle).toBeTruthy()
    if (gapHandle) {
      frame.layout = adjustLayoutHandle(frame.layout, gapHandle, Number.NaN, { alt: false, shift: false, ctrl: false, gapMin: 0 })
    }
    expect(frame.layout.gap).toBe(12)
    assertWasmValid(doc)
  })

  test('popPenPoint prunes dangling filledFaces and pen geometry rejects NaN coordinates / zero angle step', () => {
    const doc = blank('Pen7808')
    doc.schemaVersion = 10
    const vec = node('vector', 0, 0, 100, 100)
    vec.network = {
      vertices: [
        { id: 'v1', x: 0, y: 0 },
        { id: 'v2', x: 100, y: 0 },
        { id: 'v3', x: 50, y: 100 },
      ],
      edges: [
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v1' },
      ],
      fillRule: 'nonzero',
      filledFaces: [['e1', 'e2', 'e3']],
    }
    const popped = popPenPoint({
      network: vec.network,
      first: 'v1',
      last: 'v1',
      closed: true,
    })
    expect(popped.network.edges).toHaveLength(2)
    expect(popped.network.filledFaces).toBeUndefined()
    vec.network = popped.network
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    assertWasmValid(doc)

    // Non-finite pointer inputs and zero angle step
    const emptyDraft: PenDraft = {
      network: { vertices: [], edges: [], fillRule: 'nonzero' },
      first: null,
      last: null,
    }
    const downRes = penPointerDown(emptyDraft, { x: Number.NaN, y: 10 }, false, 8)
    expect(downRes.draft.network.vertices).toHaveLength(0)

    const validDown = penPointerDown(emptyDraft, { x: 10, y: 10 }, false, 8)
    const secondDown = penPointerDown(validDown.draft, { x: 50, y: 10 }, false, 8)
    const moved = penHandleMove(secondDown.draft, validDown.dragVertex ?? '', { x: 10, y: 10 }, { x: Number.NaN, y: 20 }, false, false, 4)
    expect(moved.network.edges[0].c1).toBeUndefined()

    const constrained = constrainToAngles({ x: 0, y: 0 }, { x: 10, y: 10 }, 0)
    expect(constrained).toEqual({ x: 10, y: 10 })
  })
})

// ---------------------------------------------------------------------------
// Issue #7810
// ---------------------------------------------------------------------------
describe('Issue #7810: FIG import validation, AI diff/revert, provider search, image crop', () => {
  test('import-fig-document validates text styles, enforces styleRefs kind, filters figBoundVariables, and fails closed on unknown scopes', () => {
    const doc = blank('Fig7810')
    doc.schemaVersion = 4
    const rect = node('rectangle', 0, 0, 100, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const records = new Map<string, Record<string, unknown>>([
      ['1:1', { type: 'DOCUMENT', name: 'Kit', guid: { sessionID: 1, localID: 1 } }],
      ['1:2', { type: 'CANVAS' }],
      ['2:1', {
        type: 'TEXT',
        name: 'BadTextStyle',
        styleType: 'TEXT',
        fontSize: 16,
        paragraphSpacing: -20,
        paragraphIndent: -15,
        letterSpacing: { units: 'PIXELS', value: Number.NaN },
      }],
      ['3:0', {
        type: 'VARIABLE_SET',
        name: 'Vars',
        key: 'vars-set',
        variableSetModes: [{ name: 'Light', id: { sessionID: 3, localID: 10 } }],
      }],
      ['3:1', {
        type: 'VARIABLE',
        name: 'BrandColor',
        variableResolvedType: 'COLOR',
        variableSetID: { assetRef: { key: 'vars-set' } },
        variableDataValues: {
          entries: [{ modeID: { sessionID: 3, localID: 10 }, variableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 1 } } } }],
        },
      }],
      ['3:2', {
        type: 'VARIABLE',
        name: 'CornerNum',
        variableResolvedType: 'FLOAT',
        variableSetID: { assetRef: { key: 'vars-set' } },
        variableDataValues: {
          entries: [{ modeID: { sessionID: 3, localID: 10 }, variableData: { value: { floatValue: 8 } } }],
        },
      }],
      ['1:10', {
        type: 'RECTANGLE',
        inheritFillStyleID: { sessionID: 2, localID: 1 },
        inheritFillStyleIDForStroke: { sessionID: 2, localID: 1 },
        boundVariables: {
          topLeftRadius: { sessionID: 3, localID: 1 }, // color var -> invalid for radius
          width: { sessionID: 3, localID: 1 }, // color var -> invalid for width
          bottomRightRadius: { sessionID: 3, localID: 2 }, // number var -> maps to radii.2
          unknownFutureProp: { sessionID: 3, localID: 2 }, // unmapped -> rejected
        },
      }],
    ])
    const ids = new Map<string, string>([
      ['1:2', doc.pages[0].id],
      ['2:1', 'style-text-1'],
      ['1:10', rect.id],
    ])
    const guid = (value: unknown) => {
      const g = value as { sessionID?: number; localID?: number } | undefined
      return g && g.sessionID !== undefined && g.localID !== undefined ? `${g.sessionID}:${g.localID}` : ''
    }

    applyFigDocumentSemantics(doc, records, ids, guid, {
      toPaint: () => paint('#000000'),
      effectsOf: () => [],
      strokesOf: () => [],
      fallbackName: 'Kit',
    }, { add() {} })

    // Invalid text style fields clamped/normalized; cross-kind styleRefs blocked
    const textStyle = doc.designSystem?.styles['style-text-1']?.value as { paragraphSpacing: number; paragraphIndent: number; letterSpacing: number }
    expect(textStyle.paragraphSpacing).toBe(0)
    expect(textStyle.paragraphIndent).toBe(0)
    expect(textStyle.letterSpacing).toBe(0)
    expect(rect.styleRefs?.fills).toBeUndefined()
    expect(rect.styleRefs?.strokes).toBeUndefined()

    importFigVariableNodes(doc, records, ids)
    expect(rect.bindings?.topLeftRadius).toBeUndefined()
    expect(rect.bindings?.width).toBeUndefined()
    expect(rect.bindings?.unknownFutureProp).toBeUndefined()
    expect(rect.bindings?.['radii.2']).toBe('3:2')

    // Unknown-only scopes fail closed as [] rather than widening to undefined (ALL_SCOPES)
    expect(figVariableScopes({ variableScopes: ['UNKNOWN_FUTURE_SCOPE'] }, 'color')).toEqual([])

    // Full document passes both TS and real Rust WASM validation
    assertWasmValid(doc)
  })

  test('revertDesignChanges returns both parent and child added IDs, diff captures polygon/subpixel/exportSettings, and preset search matches hintEn/models', () => {
    const doc = blank('AI7810')
    const poly = node('polygon', 10, 20, 80, 80)
    poly.points = 3
    doc.nodes[poly.id] = poly
    doc.pages[0].children = [poly.id]
    const editor = new Editor(doc)
    try {
      // 1. Subpixel shift + polygonSides/points + exportSettings all surface in diffs
      const beforeMod = captureCanvasSnapshot(editor)
      editor.change('AI tweak polygon & subpixel', draft => {
        const target = draft.nodes[poly.id]
        target.points = 8
        target.transform[4] = 10.4
        target.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
      })
      const modDiffs = diffCanvasSnapshots(beforeMod, captureCanvasSnapshot(editor), 'design_batch_apply')
      expect(modDiffs).toHaveLength(1)
      expect(modDiffs[0].props.some(p => p.field === 'pos' && p.after?.includes('10.4'))).toBe(true)
      expect(modDiffs[0].props.some(p => p.field === 'attributes')).toBe(true)

      // 2. Same-turn added parent container + added child -> revertDesignChanges returns BOTH IDs
      const beforeAdd = captureCanvasSnapshot(editor)
      const parent = node('frame', 0, 0, 200, 120)
      const child = node('rectangle', 10, 10, 60, 40)
      parent.children = [child.id]
      editor.change('AI add parent+child', draft => {
        draft.nodes[parent.id] = parent
        draft.nodes[child.id] = child
        draft.pages[0].children.push(parent.id)
      })
      const addDiffs = diffCanvasSnapshots(beforeAdd, captureCanvasSnapshot(editor), 'design_batch_apply')
      expect(addDiffs).toHaveLength(2)
      const revertedIds = revertDesignChanges(editor, addDiffs)
      expect(revertedIds).toHaveLength(2)
      expect(new Set(revertedIds)).toEqual(new Set(addDiffs.map(d => d.id)))
      expect(editor.state.doc.nodes[parent.id]).toBeUndefined()
      expect(editor.state.doc.nodes[child.id]).toBeUndefined()
    } finally {
      editor.dispose()
    }

    // 3. searchProviderPresets searches hintEn, defaultModel, and models
    expect(searchProviderPresets('claude-sonnet-4-5').some(p => p.id === 'anthropic')).toBe(true)
    expect(searchProviderPresets('Pay-as-you-go').some(p => p.id === 'zhipu')).toBe(true)
  })

  test('previewImageCrop on locked layer does not leak interactionActive/cropEditOwned and resizeCropBounds rejects NaN', () => {
    const doc = blank('Image7810')
    const img = node('rectangle', 0, 0, 200, 120)
    img.locked = true
    img.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,AA==', fit: 'cover' }]
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]
    const editor = new Editor(doc)
    try {
      const ok = previewImageCrop(editor, img.id, img.fills[0].id, [1, 0, 0, 1, 0.1, 0])
      expect(ok).toBe(false)
      expect(editor.interactionActive).toBe(false)
      expect(imageCropEditOwned()).toBe(false)
    } finally {
      cancelImageCropEdit(editor)
      editor.dispose()
    }

    const start = { x: 20, y: 10, width: 100, height: 80 }
    const box = resizeCropBounds(start, 'e', Number.NaN, 0, 200, 120)
    expect(box).toEqual(start)
    expect(Number.isFinite(box.width)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Issue #7830
// ---------------------------------------------------------------------------
describe('Issue #7830: immutable-document, canvas-color-picker, rotation-source-preview', () => {
  test('publishImmutableRows fails closed on mutable docs and projectedOverlayDocument keeps consistent key enumeration across <512 and >=512 nodes', () => {
    const mutable = blank('Mutable520')
    for (let i = 0; i < 520; i++) {
      const n = { ...node('rectangle', i, 0, 10, 10), id: `m-${i}` }
      mutable.nodes[n.id] = n
      mutable.pages[0].children.push(n.id)
    }
    expect(immutableDocument(mutable)).toBe(false)
    const updated = { ...mutable.nodes['m-0'], name: 'Edited' }
    expect(publishImmutableRows(mutable, mutable, [['m-0', updated]])).toBeUndefined()
    expect(immutableDocument(mutable)).toBe(false)

    // Frozen paged doc still rejects non-plain / symbol-keyed root
    expect(freezeOwnedDocument(mutable)).toBe(true)
    const badRoot = { ...mutable, [Symbol('bad')]: 1 }
    expect(publishImmutableRows(mutable, badRoot, [['m-0', updated]])).toBeUndefined()

    // projectedOverlayDocument exposes full own key set on both <512 and >=512 docs
    const small = blank('Small5')
    for (let i = 0; i < 5; i++) {
      const n = { ...node('rectangle', i, 0, 10, 10), id: `s-${i}` }
      small.nodes[n.id] = n
      small.pages[0].children.push(n.id)
    }
    expect(freezeOwnedDocument(small)).toBe(true)
    const smallOverlay = projectedOverlayDocument(small, { 's-0': { name: 'Patched' } })
    expect(Object.keys(smallOverlay.nodes)).toEqual(Object.keys(small.nodes))
    expect(smallOverlay.nodes['s-0'].name).toBe('Patched')
    expect(smallOverlay.nodes['s-1']).toBe(small.nodes['s-1'])

    const moved = captureImmutableTransforms(mutable, [['m-0', [1, 0, 0, 1, 5, 5]]])
    expect(moved).toBeDefined()
    if (moved) {
      const largeOverlay = projectedOverlayDocument(moved, { 'm-1': { name: 'PatchedLarge' } })
      expect(projectedNode(largeOverlay, 'm-1').name).toBe('PatchedLarge')
      expect(projectionShape(largeOverlay, mutable)?.materialized).toBe(false)
      expect(Object.keys(largeOverlay.nodes)).toHaveLength(520)
    }
  })

  test('canvas-color-picker blocks readOnly pickSelectionColor with read-only notice and guards pointer/key/wheel listeners', async () => {
    const doc = blank('Picker7830')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editor.select([rect.id])
    editor.setMutationRestriction('Read only')

    try {
      const pendingPick = pickSelectionColor(editor)
      acceptCanvasColor(editor, '#112233')
      await pendingPick
      expect(editor.state.message).not.toMatch(/fill or stroke limit|填充或描边上限/)
      expect(editor.state.messagePresentation?.status).toEqual({ key: 'eyedropperReadOnly' })
      expect(editor.state.doc.nodes[rect.id].fills[0].color).not.toBe('#112233')
    } finally {
      cancelCanvasColorPicker(editor)
    }

    // Listener guards: secondary pointer, IME composing / keyCode 229, modifiers, input focus, pinch wheel
    const dom = installDom(['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'WheelEvent', 'getComputedStyle', 'localStorage'])
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const inputEl = document.createElement('input')
    document.body.appendChild(inputEl)
    const root = createRoot(mount)
    editor.setMutationRestriction(undefined)
    rememberLoupeSpan(LOUPE_SPAN)
    let latestModel = 'HEX'
    function Harness() {
      const hostRef = useRef<HTMLDivElement | null>(null)
      const loupe = useCanvasColorPicker(editor, hostRef)
      if (loupe) latestModel = loupe.model
      return <div ref={hostRef} data-testid="picker-host" />
    }
    try {
      await act(async () => { root.render(<Harness />) })
      await act(async () => { editor.set({ tool: 'eyedropper' }) })
      const hostEl = mount.querySelector<HTMLDivElement>('[data-testid="picker-host"]')
      expect(hostEl).toBeTruthy()

      // Pinch-to-zoom (ctrlKey: true) must NOT resize loupe span
      const beforeSpan = readLoupeSpan()
      await act(async () => {
        hostEl?.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }))
      })
      expect(readLoupeSpan()).toBe(beforeSpan)

      // IME composing Escape and keyCode 229 must NOT exit eyedropper
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }))
      })
      expect(editor.state.tool).toBe('eyedropper')

      // Modifier Escape (Ctrl+Escape) and Escape inside <input> must NOT exit eyedropper
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', ctrlKey: true, bubbles: true, cancelable: true }))
        inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(editor.state.tool).toBe('eyedropper')

      // Secondary pointer down (isPrimary: false) must NOT trigger sampling or cancel
      const secondaryDown = new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true })
      Object.defineProperty(secondaryDown, 'isPrimary', { value: false })
      await act(async () => {
        hostEl?.dispatchEvent(secondaryDown)
      })
      expect(secondaryDown.defaultPrevented).toBe(false)
      expect(editor.state.tool).toBe('eyedropper')
      expect(latestModel).toBe('HEX')
    } finally {
      await act(async () => { root.unmount() })
      inputEl.remove()
      dom.window.close()
      editor.dispose()
    }
  })

  test('rotation-source-preview rejects ancestor sideWeights/strokeWeights and rejects non-finite viewport dimensions', () => {
    const doc = blank('Rot7830')
    const parent = node('frame', 0, 0, 300, 300)
    parent.fills = [paint('#ffffff')]
    parent.strokes = [{ ...stroke('#000000', 0), sideWeights: [8, 8, 8, 8] }]
    const child = node('rectangle', 50, 50, 80, 60)
    child.fills = [paint('#ff0000')]
    parent.children = [child.id]
    doc.nodes = { [parent.id]: parent, [child.id]: child }
    doc.pages[0].children = [parent.id]

    const planSideWeights = rotationSourcePlan({
      node: child,
      world: [1, 0, 0, 1, 50, 50],
      others: [],
      center: { x: 90, y: 80 },
      degrees: 15,
      pageBackground: '#ffffff',
      documentSpace: 'srgb',
      parent,
      ancestors: [{ node: parent, matrix: [1, 0, 0, 1, 0, 0] }],
      nodes: doc.nodes,
      grid: false,
      checkerboard: false,
      pixelPreview: false,
    })
    expect(planSideWeights).toBeNull()

    // Also reject node.strokeWeights when stroke.width === 0
    const parentNodeWeights = {
      ...parent,
      strokes: [stroke('#000000', 0)],
      strokeWeights: [6, 0, 0, 0] as [number, number, number, number],
    }
    const planNodeWeights = rotationSourcePlan({
      node: child,
      world: [1, 0, 0, 1, 50, 50],
      others: [],
      center: { x: 90, y: 80 },
      degrees: 15,
      pageBackground: '#ffffff',
      documentSpace: 'srgb',
      parent: parentNodeWeights,
      ancestors: [{ node: parentNodeWeights, matrix: [1, 0, 0, 1, 0, 0] }],
      nodes: { [parentNodeWeights.id]: parentNodeWeights, [child.id]: child },
      grid: false,
      checkerboard: false,
      pixelPreview: false,
    })
    expect(planNodeWeights).toBeNull()

    // mountRotationSource must fail closed on non-finite viewport dimensions
    const dom = installDom(['window', 'document', 'HTMLElement', 'Element', 'SVGElement', 'Node'])
    const host = document.createElement('div')
    document.body.appendChild(host)
    try {
      const validPlan = rotationSourcePlan({
        node: child,
        world: [1, 0, 0, 1, 50, 50],
        others: [],
        center: { x: 90, y: 80 },
        degrees: 15,
        pageBackground: '#ffffff',
        documentSpace: 'srgb',
        parent: null,
        grid: false,
        checkerboard: false,
        pixelPreview: false,
      })
      expect(validPlan).not.toBeNull()
      if (validPlan) {
        const mounted = mountRotationSource(host, {
          plan: validPlan,
          view: { x: 0, y: 0, zoom: 1 },
          viewport: { width: Number.POSITIVE_INFINITY, height: 600 },
          corners: [{ x: 50, y: 50 }, { x: 130, y: 50 }, { x: 130, y: 110 }, { x: 50, y: 110 }],
          drawSelection: true,
          ids: [child.id],
        })
        expect(mounted).toBeNull()
        expect(host.querySelector('svg')).toBeNull()
      }
    } finally {
      dom.window.close()
    }
  })
})
