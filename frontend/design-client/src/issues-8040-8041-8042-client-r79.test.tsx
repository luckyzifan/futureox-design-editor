// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { zlibSync } from 'fflate'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { FigmaVectorOperationToolbar } from './FigmaVectorOperationToolbar'
import { requestFigmaVectorOperation } from './figma-vector-menu'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import type { AnimationClip, AnimationTrack } from './animation'
import { blank, defaultTextStyle, node, paint, stroke, type DesignDocument } from './model'
import { SketchFramePicker } from './PrototypeSketchFramePicker'
import { SketchSymbolDialog } from './SketchSymbolDialog'
import { EditVariants, SketchVariantEditor } from './SketchVariantEditor'
import { readVariantDraft } from './sketch-variant-draft'
import { sizeSelectionToFill } from './sketch-sizing-commands'
import { computeStickyScreenTop, prototypeStickyViews, smartAnimateMatchedLayers, writePrototypeScrollBehavior } from './prototype-presentation'
import { scaleNetworkVertices, scaleSelectedVectorVerticesPatches } from './vector-vertex-scale'
import { applySketchRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import { colorPlan, replaceDocumentColors } from './sketch-find-color'
import { drawOnPath, recordPathTrim, samplePathTrim, setTextAnimation, validateMotionTracks } from './motion-tracks'
import { assertShaderDefinition, defaultShaderDefinition, packShaderUniforms, shaderError, shaderSourceError } from './shader-model'
import { decodePngBytes, downsampleRgba, encodePngBytes } from './png-rgba'
import { crc32 } from './shared/checksums'
import {
  clampedRectRadii,
  ellipseArcCurveCommands,
  regularShapeCornerCommands,
  renderSmilTextElement,
  unwrappedTrackRotationAt,
} from './animation-export-shapes'
import { sourceSceneEdits, sourceSubtreeEdits } from './source-scene-patch'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounts: { host: HTMLDivElement; root: Root }[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function renderIntoBody(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounts.push({ host, root })
  return host
}

function spyLocale(locale: string) {
  const base = interfacePreference.getSnapshot()
  return vi.spyOn(interfacePreference, 'getSnapshot').mockReturnValue({
    ...base,
    locale: locale as InterfaceLocale,
  })
}

beforeEach(() => {
  interfacePreference.reset()
})

afterEach(() => {
  while (mounts.length) {
    const entry = mounts.pop()
    if (!entry) continue
    act(() => entry.root.unmount())
    entry.host.remove()
  }
  while (editors.length) editors.pop()?.dispose()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  interfacePreference.reset()
})

describe('#8040 vector toolbar, symbol dialog, variant editor, and frame picker', () => {
  test('FigmaVectorOperationToolbar recognizes en-US and closes on global Escape when focus leaves the form', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Vector op')
    const vec = node('vector', 10, 10, 100, 60)
    vec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 50, y: 0 },
        { id: 'v2', x: 100, y: 0 },
        { id: 'v3', x: 100, y: 60 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
      ],
      fillRule: 'evenodd',
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    const editor = makeEditor(doc)
    editor.select([vec.id])

    const focusCanvas = vi.fn()
    renderIntoBody(
      <FigmaVectorOperationToolbar
        editor={editor}
        view={{ x: 0, y: 0, zoom: 1 }}
        locale="en-US"
        focusCanvas={focusCanvas}
      />,
    )

    act(() => {
      requestFigmaVectorOperation(editor, 'simplify')
    })

    const form = document.querySelector<HTMLFormElement>('[data-testid="figma-vector-operation"]')
    expect(form).not.toBeNull()
    expect(form?.getAttribute('aria-label')).toBe('Simplify vector')
    expect(form?.textContent).toContain('Done')
    expect(form?.textContent).not.toContain('简化矢量')

    // Move focus outside the form and press Escape on window.
    const outside = document.createElement('button')
    outside.textContent = 'Outside'
    document.body.append(outside)
    outside.focus()
    expect(document.activeElement).toBe(outside)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-testid="figma-vector-operation"]')).toBeNull()
    expect(focusCanvas).toHaveBeenCalledTimes(1)
  })

  test('SketchSymbolDialog handles en-US, global Escape, and busy/interactionActive submit disable', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Symbol dialog')
    const box = node('rectangle', 0, 0, 80, 40)
    box.name = 'PrimaryButton'
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = makeEditor(doc)
    editor.select([box.id])
    spyLocale('en-US')

    const onClose = vi.fn()
    renderIntoBody(
      <SketchSymbolDialog
        editor={editor}
        target={{ ids: [box.id], documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration }}
        onClose={onClose}
      />,
    )

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.getAttribute('aria-label')).toBe('Create Component')
    const submit = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(submit?.textContent).toBe('Create')
    expect(submit?.disabled).toBe(false)

    // While busy or an interaction transaction is active, Create button must be disabled.
    act(() => { editor.set({ busy: true }) })
    expect(submit?.disabled).toBe(true)
    act(() => { editor.set({ busy: false }) })
    expect(submit?.disabled).toBe(false)

    act(() => {
      editor.begin('External drag')
      editor.preview({ [box.id]: { transform: [1, 0, 0, 1, 10, 0] } })
    })
    expect(editor.interactionActive).toBe(true)
    expect(submit?.disabled).toBe(true)
    act(() => { editor.cancel() })
    expect(submit?.disabled).toBe(false)

    // Focus outside the dialog and press Escape -> closes via useModalEscape.
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('SketchVariantEditor & EditVariants handle en-US, global Escape, and busy/interactionActive Apply disable', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Variant set')
    const set = node('section', 0, 0, 300, 120)
    set.name = 'ButtonSet'
    set.componentSet = true
    const v1 = node('frame', 10, 10, 80, 40)
    v1.name = 'Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 110, 10, 80, 40)
    v2.name = 'Hover'
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]
    const editor = makeEditor(doc)
    spyLocale('en-US')

    const triggerHost = renderIntoBody(<SketchVariantEditor editor={editor} owner={editor.authoredDocument.nodes[set.id]} />)
    expect(triggerHost.textContent).toContain('Edit variants')
    expect(triggerHost.textContent).not.toContain('编辑变体')

    const draft = readVariantDraft(editor.authoredDocument, editor.authoredDocument.nodes[set.id])
    expect(draft).toBeDefined()
    if (!draft) return

    const close = vi.fn()
    renderIntoBody(
      <EditVariants
        editor={editor}
        base={editor.authoredDocument}
        setId={set.id}
        draft={draft}
        close={close}
      />,
    )

    const dialog = document.querySelector<HTMLElement>('.sketch-edit-variants[role="dialog"]')
    expect(dialog?.getAttribute('aria-label')).toBe('Edit variants')
    const applyBtn = dialog?.querySelector<HTMLButtonElement>('.remote-actions button.primary')
    expect(applyBtn?.textContent).toBe('Apply')
    expect(applyBtn?.disabled).toBe(false)

    act(() => { editor.set({ busy: true }) })
    expect(applyBtn?.disabled).toBe(true)
    act(() => { editor.set({ busy: false }) })
    expect(applyBtn?.disabled).toBe(false)

    act(() => {
      editor.begin('External edit')
      editor.preview({ [v1.id]: { transform: [1, 0, 0, 1, 12, 10] } })
    })
    expect(editor.interactionActive).toBe(true)
    expect(applyBtn?.disabled).toBe(true)
    act(() => { editor.cancel() })
    expect(applyBtn?.disabled).toBe(false)

    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('SketchFramePicker resolves starts-only frame names, preserves root on top-level ArrowLeft, and supports en-US', () => {
    const startOnly = node('frame', 0, 0, 320, 480)
    startOnly.name = 'Onboarding Start'
    const pageFrame = node('frame', 400, 0, 320, 480)
    pageFrame.name = 'Home Screen'
    const otherFrame = node('frame', 0, 0, 320, 480)
    otherFrame.name = 'Settings Screen'

    const picker = {
      starts: [startOnly],
      current: [pageFrame],
      currentStarts: [startOnly],
      pages: [
        { page: { id: 'p1', name: 'Main', background: '#fff', children: [pageFrame.id] }, frames: [pageFrame] },
        { page: { id: 'p2', name: 'Secondary', background: '#fff', children: [otherFrame.id] }, frames: [otherFrame] },
      ],
    }

    renderIntoBody(
      <SketchFramePicker
        picker={picker}
        current={startOnly.id}
        locale="en-US"
        onSelect={() => {}}
      />,
    )

    const rootDetails = document.querySelector<HTMLDetailsElement>('[data-testid="prototype-frame-picker"]')
    expect(rootDetails).not.toBeNull()
    const summary = rootDetails?.querySelector('summary')
    expect(summary?.textContent).toContain('Onboarding Start')
    expect(summary?.textContent).not.toContain(startOnly.id)
    expect(rootDetails?.textContent).toContain('Start Points')
    expect(rootDetails?.textContent).not.toContain('起点')

    // Top-level menuitem pressing ArrowLeft must NOT close the root details picker.
    if (!rootDetails) return
    rootDetails.open = true
    const topItem = rootDetails.querySelector<HTMLButtonElement>(`button[data-frame-id="${startOnly.id}"]`)
    expect(topItem).not.toBeNull()
    topItem?.focus()
    act(() => {
      topItem?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(rootDetails.open).toBe(true)

    // Nested submenu pressing ArrowLeft collapses only the nested group, leaving root open.
    const nestedDetails = rootDetails.querySelector<HTMLDetailsElement>('.prototype-frame-picker-pages')
    expect(nestedDetails).not.toBeNull()
    if (!nestedDetails) return
    nestedDetails.open = true
    const nestedSummary = nestedDetails.querySelector<HTMLElement>('summary')
    nestedSummary?.focus()
    act(() => {
      nestedSummary?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(nestedDetails.open).toBe(false)
    expect(rootDetails.open).toBe(true)
  })
})

describe('#8041 BCP-47 locale lookup fallbacks, cyclic prototype graphs, pivot finiteness, and swatch validation', () => {
  test('sizeSelectionToFill works under en-US and unknown locales without throwing TypeError', () => {
    const doc = blank('Size to fill')
    const frame = node('frame', 0, 0, 200, 120)
    const rect = node('rectangle', 20, 20, 60, 40)
    frame.children = [rect.id]
    doc.nodes = { [frame.id]: frame, [rect.id]: rect }
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const spy = spyLocale('en-US')
    expect(sizeSelectionToFill(editor)).toBe(true)
    expect(editor.state.doc.nodes[rect.id].width).toBeCloseTo(200, 4)
    expect(editor.state.doc.nodes[rect.id].height).toBeCloseTo(120, 4)
    expect(editor.undoLabel).toBe('Size to Fill')

    // Unknown locale safely falls back to zh-CN.
    spy.mockReturnValue({ ...interfacePreference.getSnapshot(), locale: 'fr-FR' as InterfaceLocale })
    editor.undo()
    expect(sizeSelectionToFill(editor, ['width'])).toBe(true)
    expect(editor.undoLabel).toBe('宽度调整为填充')
  })

  test('prototypeStickyViews and smartAnimateMatchedLayers survive cyclic children graphs and computeStickyScreenTop rejects NaN', () => {
    expect(Number.isFinite(computeStickyScreenTop(100, Number.NaN, 150))).toBe(true)
    expect(computeStickyScreenTop(100, 300, Number.NaN)).toBe(100)
    expect(computeStickyScreenTop(100, Number.POSITIVE_INFINITY, 200)).toBe(0)
    expect(Number.isFinite(computeStickyScreenTop(100, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY))).toBe(true)
    expect(computeStickyScreenTop(Number.NaN, 300, 50)).toBe(0)

    const doc = blank('Cyclic prototype')
    const frameA = node('frame', 0, 0, 300, 600)
    frameA.name = 'ScreenA'
    const sticky = node('rectangle', 0, 40, 300, 40)
    sticky.name = 'Header'
    writePrototypeScrollBehavior(doc, sticky, 'sticky')
    const cycleChild = node('group', 0, 100, 200, 200)
    cycleChild.name = 'Loop'
    // Deliberate cycle in children graph.
    frameA.children = [sticky.id, cycleChild.id]
    cycleChild.children = [frameA.id]
    sticky.children = [sticky.id]

    const frameB = node('frame', 400, 0, 300, 600)
    frameB.name = 'ScreenB'
    const cycleB = node('group', 0, 100, 200, 200)
    cycleB.name = 'Loop'
    frameB.children = [cycleB.id]
    cycleB.children = [frameB.id]

    doc.nodes = {
      [frameA.id]: frameA,
      [sticky.id]: sticky,
      [cycleChild.id]: cycleChild,
      [frameB.id]: frameB,
      [cycleB.id]: cycleB,
    }
    doc.pages[0].children = [frameA.id, frameB.id]

    expect(() => prototypeStickyViews(doc, doc, frameA.id)).not.toThrow()
    const matched = smartAnimateMatchedLayers(doc, frameA.id, frameB.id)
    expect(matched.matchedNames).toContain('Loop')
  })

  test('vector-vertex-scale throws localized error under en-US and handles non-finite localPivot gracefully', () => {
    spyLocale('en-US')
    const net = {
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }],
      edges: [{ id: 'e', from: 'a', to: 'b' }],
      fillRule: 'evenodd' as const,
    }
    expect(() => scaleNetworkVertices(net, new Set(['a', 'b']), 0, { x: 0, y: 0 }))
      .toThrow('Scale must be between 0.01 and 10000.')

    const doc = blank('Overflow pivot')
    const vec = node('vector', 0, 0, 10, 10)
    vec.transform = [1e-154, 0, 0, 1e-154, 0, 0]
    vec.network = net
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    // worldPivot is finite, but inv * worldPivot overflows to Infinity -> must return {} instead of throwing.
    const patches = scaleSelectedVectorVerticesPatches(
      doc,
      [vec.id],
      ['a', 'b'],
      'a',
      2,
      { x: 1e200, y: 1e200 },
    )
    expect(patches).toEqual({})
  })

  test('applySketchRotateCopies uses English undo label under en-US instead of undefined', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Rotate copies')
    const rect = node('rectangle', 50, 50, 40, 20)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    spyLocale('en-US')
    const target = rotateCopiesTarget(editor)
    expect(target).not.toBeNull()
    if (!target) return
    const result = applySketchRotateCopies(editor, target, 2)
    expect(result?.status).toBe('committed')
    expect(editor.undoLabel).toBe('Rotate Copies')
  })

  test('sketch-find-color works under en-US and rejects control characters and lone surrogates in new swatch names', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Find color')
    const rect = node('rectangle', 0, 0, 60, 40)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)

    // Control character + lone surrogate swatch name must be rejected by colorPlan.
    const badOpts = {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#00ff00', opacity: 1 },
      allOpacities: false,
      preserveOpacity: false,
      create: 'Bad\u0007\uD800Swatch',
    }
    expect(colorPlan(editor.state.doc, badOpts).changes).toEqual([])
    expect(colorPlan(editor.state.doc, { ...badOpts, create: 'Bad\uD800Only' }).changes).toEqual([])
    expect(colorPlan(editor.state.doc, { ...badOpts, create: 'Bad\u0000Only' }).changes).toEqual([])
    // Valid Unicode emoji surrogate pair is accepted.
    expect(colorPlan(editor.state.doc, { ...badOpts, create: '🎨 Brand' }).changes).toHaveLength(1)

    spyLocale('en-US')
    const ok = replaceDocumentColors(editor, editor.state.doc, {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#00ff00', opacity: 1 },
      allOpacities: false,
      preserveOpacity: false,
    })
    expect(ok).toBe(true)
    expect(editor.undoLabel).toBe('Find and Replace Color')
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#00ff00')
  })
})

describe('#8042 motion tracks, shader validation, PNG codec, animation shapes, and source patch', () => {
  test('motion-tracks enforces protected page and instanceOrigin guards, clamps samplePathTrim endpoints, and rejects bad names', () => {
    const doc = blank('Motion guards')
    doc.schemaVersion = 40
    const protectedPage = { id: 'p-internal', name: 'Internal', background: '#ffffff', children: [] as string[] }
    doc.pages.push(protectedPage)
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: { figDocument: { source: 'figma', internalPages: [protectedPage.id] } },
    }

    const protectedText = node('text', 0, 0, 120, 30)
    protectedText.text = 'Locked Page'
    const protectedLine = node('line', 0, 50, 100, 2)
    protectedLine.strokes = [stroke('#000000', 2)]
    protectedPage.children = [protectedText.id, protectedLine.id]

    const master = node('frame', 0, 0, 120, 80)
    master.component = { variants: {}, properties: {} }
    const mText = node('text', 0, 0, 100, 24)
    mText.text = 'Label'
    const mLine = node('line', 0, 40, 100, 2)
    mLine.strokes = [stroke('#111111', 2)]
    master.children = [mText.id, mLine.id]

    doc.nodes = {
      [protectedText.id]: protectedText,
      [protectedLine.id]: protectedLine,
      [master.id]: master,
      [mText.id]: mText,
      [mLine.id]: mLine,
    }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
    const resolvedDoc = structuredClone(makeEditor(doc).state.doc)
    const instText = Object.values(resolvedDoc.nodes).find(n => n.instanceOrigin?.owner === instId && n.kind === 'text')
    const instLine = Object.values(resolvedDoc.nodes).find(n => n.instanceOrigin?.owner === instId && n.kind === 'line')
    expect(instText).toBeDefined()
    expect(instLine).toBeDefined()

    const effect = {
      property: 'opacity' as const,
      unit: 'character' as const,
      amount: 0,
      durationMs: 300,
      staggerMs: 20,
      reverse: false,
      exit: false,
      easing: { kind: 'linear' as const },
    }
    const protectedClip: AnimationClip = { id: 'c1', name: 'C1', pageId: protectedPage.id, durationMs: 1000, delayMs: 0, repeat: 'once', tracks: [] }
    const normalClip: AnimationClip = { id: 'c2', name: 'C2', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once', tracks: [] }

    expect(() => setTextAnimation(resolvedDoc, protectedClip, protectedText.id, [effect])).toThrow()
    expect(() => recordPathTrim(resolvedDoc, protectedClip, protectedLine.id, 'end', 0.5, 100, { kind: 'linear' })).toThrow()
    expect(() => drawOnPath(resolvedDoc, protectedClip, protectedLine.id, { kind: 'linear' })).toThrow()
    if (instText && instLine) {
      expect(() => setTextAnimation(resolvedDoc, normalClip, instText.id, [effect])).toThrow()
      expect(() => recordPathTrim(resolvedDoc, normalClip, instLine.id, 'end', 0.5, 100, { kind: 'linear' })).toThrow()
      expect(() => drawOnPath(resolvedDoc, normalClip, instLine.id, { kind: 'linear' })).toThrow()
    }

    // Endpoint clamping in samplePathTrim.
    const outOfRange = {
      nodeId: 'n1',
      start: [{ timeMs: 100, value: -0.5, easing: { kind: 'linear' as const } }],
      end: [{ timeMs: 100, value: 1.8, easing: { kind: 'linear' as const } }],
    }
    expect(samplePathTrim(outOfRange, 0)).toEqual([0, 1])
    expect(samplePathTrim(outOfRange, 500)).toEqual([0, 1])

    // validateMotionTracks rejects control chars & lone surrogates in motionTextStyles names.
    const styledDoc = blank('Bad style name')
    styledDoc.schemaVersion = 40
    styledDoc.designSystem = {
      ...emptySystem(),
      motionTextStyles: {
        s1: { name: 'Bad\u0000\uD800Style', effects: [effect] },
      },
    }
    expect(() => validateMotionTracks(styledDoc)).toThrow()
  })

  test('shader-model rejects sparse vectors, non-numeric min/max/step, keyword entry points, and sanitizes NaN packing', () => {
    const base = defaultShaderDefinition()
    const sparse = new Array<number>(4)
    expect(shaderError({ ...base, uniforms: [{ key: 'u', type: 'vec4', value: sparse }] })).toBeTruthy()
    expect(() => assertShaderDefinition({ ...base, uniforms: [{ key: 'u', type: 'vec4', value: sparse }] })).toThrow()

    expect(shaderError({ ...base, uniforms: [{ key: 'flag', type: 'bool', value: true, min: Number.NaN }] })).toBeTruthy()
    expect(shaderError({ ...base, uniforms: [{ key: 'tint', type: 'color', value: '#ffffff', max: 'bad' as unknown as number }] })).toBeTruthy()
    expect(shaderError({ ...base, uniforms: [{ key: 'v', type: 'vec2', value: [1, 2], step: -5 }] })).toBeTruthy()

    const keywordSource = '@fragment fn f32(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(uv, 0.0, 1.0); }'
    expect(shaderSourceError(keywordSource, 'f32')).toBeTruthy()
    expect(shaderError({ ...base, entryPoint: 'f32', source: keywordSource })).toBeTruthy()

    const packed = packShaderUniforms(
      {
        ...base,
        uniforms: [
          { key: 'a', type: 'float', value: Number.NaN },
          { key: 'b', type: 'int', value: Number.POSITIVE_INFINITY },
          { key: 'c', type: 'vec2', value: [Number.NaN, Number.NEGATIVE_INFINITY] },
        ],
      },
      [100, 100],
      0,
    )
    expect(Array.from(packed).every(Number.isFinite)).toBe(true)
    expect(packed[4]).toBe(0)
    expect(packed[8]).toBe(0)
    expect(packed[12]).toBe(0)
    expect(packed[13]).toBe(0)
  })

  test('png-rgba enforces CRC, IHDR validation, bounded inflate, palette range, and encoder/downsampler bounds', () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])
    const png = encodePngBytes(2, 2, rgba)
    expect(decodePngBytes(png)).toEqual({ width: 2, height: 2, rgba })

    // Tampered IHDR CRC fails closed.
    const badCrc = new Uint8Array(png)
    badCrc[8 + 4 + 4 + 13] ^= 0xff
    expect(decodePngBytes(badCrc)).toBeNull()

    // Non-zero IHDR compression method (99) with valid CRC fails closed.
    const badComp = new Uint8Array(png)
    badComp[8 + 8 + 10] = 99
    const compCrc = crc32(badComp.subarray(8 + 4, 8 + 8 + 13))
    new DataView(badComp.buffer).setUint32(8 + 8 + 13, compCrc)
    expect(decodePngBytes(badComp)).toBeNull()

    // Out-of-range palette index fails closed instead of silently writing black pixels.
    const makeChunk = (type: string, data: Uint8Array) => {
      const out = new Uint8Array(12 + data.length)
      const view = new DataView(out.buffer)
      view.setUint32(0, data.length)
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
      out.set(data, 8)
      view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
      return out
    }
    const ihdr = new Uint8Array(13)
    new DataView(ihdr.buffer).setUint32(0, 1)
    new DataView(ihdr.buffer).setUint32(4, 1)
    ihdr[8] = 8; ihdr[9] = 3
    const plte = new Uint8Array([10, 20, 30]) // 1 palette entry (index 0 only)
    const idat = zlibSync(new Uint8Array([0, 5])) // filter=0, index=5 (out of range!)
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const parts = [sig, makeChunk('IHDR', ihdr), makeChunk('PLTE', plte), makeChunk('IDAT', idat), makeChunk('IEND', new Uint8Array(0))]
    const badPalettePng = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
    let off = 0
    for (const p of parts) { badPalettePng.set(p, off); off += p.length }
    expect(decodePngBytes(badPalettePng)).toBeNull()

    // Over-budget decompressed IDAT fails closed.
    const bombIhdr = new Uint8Array(13)
    new DataView(bombIhdr.buffer).setUint32(0, 1)
    new DataView(bombIhdr.buffer).setUint32(4, 1)
    bombIhdr[8] = 8; bombIhdr[9] = 6
    const bloatedIdat = zlibSync(new Uint8Array(1024)) // expected only 5 bytes!
    const bombParts = [sig, makeChunk('IHDR', bombIhdr), makeChunk('IDAT', bloatedIdat), makeChunk('IEND', new Uint8Array(0))]
    const bombPng = new Uint8Array(bombParts.reduce((s, p) => s + p.length, 0))
    off = 0
    for (const p of bombParts) { bombPng.set(p, off); off += p.length }
    expect(decodePngBytes(bombPng)).toBeNull()

    // Encoder and downsampler input validation.
    expect(() => encodePngBytes(0, 0, new Uint8Array(0))).toThrow(RangeError)
    expect(() => encodePngBytes(4, 4, new Uint8Array(4))).toThrow(RangeError)
    expect(() => downsampleRgba(rgba, 2, 2, 0, 1)).toThrow(RangeError)
    expect(() => downsampleRgba(rgba, 2, 2, Number.NaN, 1)).toThrow(RangeError)
    expect(() => downsampleRgba(new Uint8Array(4), 2, 2, 1, 1)).toThrow(RangeError)
  })

  test('animation-export-shapes guards NaN geometry/rotation and lineHeightPixels: 0 in SMIL text', () => {
    expect(clampedRectRadii(Number.NaN, 100, [10, 10, 10, 10])).toEqual([0, 0, 0, 0])
    expect(ellipseArcCurveCommands(100, 100, { startAngle: Number.NaN, sweepAngle: Math.PI, innerRadius: 0 })).toEqual([])

    let passedCount = 0
    regularShapeCornerCommands('polygon', 100, 100, Number.NaN, undefined, 0, 0, (w, h, count) => {
      passedCount = count
      return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w / 2, y: h }]
    })
    expect(passedCount).toBe(3)

    const track: AnimationTrack = {
      nodeId: 'n1',
      keyframes: [],
      rotationTurns: 0,
      properties: {
        rotation: [
          { timeMs: 0, value: 0, easing: { kind: 'linear' } },
          { timeMs: 1000, value: 180, easing: { kind: 'linear' } },
        ],
      },
    }
    expect(unwrappedTrackRotationAt(track, Number.NaN)).toBe(0)

    const doc = blank('SMIL text')
    const txt = node('text', 0, 0, 200, 80)
    txt.text = 'Line 1\nLine 2'
    txt.fontSize = 16
    txt.textStyle = { ...defaultTextStyle(), lineHeightPixels: 0 }
    doc.nodes[txt.id] = txt
    const svg = renderSmilTextElement(txt, { width: 200, height: 80 }, doc, n => String(Number(n.toFixed(2))), s => s)
    expect(svg).toContain('y="16"')
    expect(svg).not.toContain('y="16">Line 2')
  })

  test('source-scene-patch preserves explicit local radii on newly inserted instances and respects locale on remapInstance', () => {
    const before = blank('Source radii')
    const root = node('frame', 0, 0, 300, 300)
    const master = node('frame', 0, 0, 80, 40)
    master.component = { variants: {}, properties: {} }
    master.radii = [0, 0, 0, 0]
    before.nodes = { [root.id]: root, [master.id]: master }
    before.pages[0].children = [root.id]

    const after = structuredClone(before)
    const inst = node('frame', 10, 10, 80, 40)
    inst.radii = [12, 12, 12, 12]
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    after.nodes[inst.id] = inst
    after.nodes[root.id].children = [inst.id]

    const delta = sourceSubtreeEdits(before, after, root.id)
    expect(delta?.subtree[inst.id]?.radii).toEqual([12, 12, 12, 12])

    // Negative control: inherited radii matching template are normalized back to [0, 0, 0, 0].
    const inheritedAfter = structuredClone(before)
    inheritedAfter.nodes[master.id].radii = [6, 6, 6, 6]
    const instInherited = node('frame', 10, 10, 80, 40)
    instInherited.radii = [6, 6, 6, 6]
    instInherited.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    inheritedAfter.nodes[instInherited.id] = instInherited
    inheritedAfter.nodes[root.id].children = [instInherited.id]
    const inheritedBefore = structuredClone(before)
    inheritedBefore.nodes[master.id].radii = [6, 6, 6, 6]
    const inheritedDelta = sourceSubtreeEdits(inheritedBefore, inheritedAfter, root.id)
    expect(inheritedDelta?.subtree[instInherited.id]?.radii).toEqual([0, 0, 0, 0])

    // Locale propagation into remapInstance when swap fails under English locale.
    const swapBefore = blank('Swap locale')
    const compA = node('frame', 0, 0, 60, 40)
    compA.component = { variants: {}, properties: {} }
    const childA = node('text', 0, 0, 50, 20)
    childA.componentKey = 'label'
    compA.children = [childA.id]
    const compB = node('frame', 100, 0, 60, 40)
    compB.component = { variants: {}, properties: {} }
    const instSwap = node('frame', 0, 100, 60, 40)
    instSwap.instance = { componentId: compA.id, overrides: { label: { text: 'Hi' } }, propertyValues: {} }
    swapBefore.nodes = { [compA.id]: compA, [childA.id]: childA, [compB.id]: compB, [instSwap.id]: instSwap }
    swapBefore.pages[0].children = [compA.id, compB.id, instSwap.id]
    const swapAfter = structuredClone(swapBefore)
    swapAfter.nodes[instSwap.id].instance = { componentId: compB.id, overrides: {}, propertyValues: {} }
    spyLocale('en-US')
    expect(() => sourceSceneEdits(swapBefore, swapAfter)).toThrow(/No unique matching layer/)
  })
})
