import { afterEach, describe, expect, test } from 'vitest'
import { createClip, pose } from './animation'
import {
  encodeAnimatedPng,
  exportAnimationCss,
  exportAnimationLottieJson,
  exportAnimationSvgSmil,
} from './animation-export'
import {
  clearCodeConnectStore,
  codeConnectMappingKey,
  listCodeConnectMappings,
  loadCodeConnectMappings,
  removeCodeConnectMappingPersisted,
  saveCodeConnectMapping,
  saveCodeConnectMappingPersisted,
} from './code-connect'
import {
  createExtendedCollection,
  emptySystem,
  importDesignDependencies,
  publishLibrary,
  setCollectionOverride,
  validateCollectionInheritance,
  verifyLibrary,
} from './design-system'
import { devHandoffCode, devTokenRows } from './dev-handoff'
import {
  applySketchExportPreset,
  formatLayerExportPath,
  nextLayerExportSetting,
  pdfVectorIssues,
  type SketchExportPresetId,
} from './export-metadata'
import { safeAssetRelativePath } from './export-names'
import { assembleFigPrototype } from './fig-prototype'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Effect,
  type Network,
} from './model'
import {
  applyNodeNavigationReactions,
  parsePluginReactions,
  validateSetReactionsTarget,
} from './plugins/rich-host/prototype-reactions'
import { prototypeEase, pruneDemotedFrameTargets, type Interaction } from './prototype'
import { readPrototypeExtendedKey, writePrototypeInteractionKey } from './prototype-key-bindings'
import {
  forgetSketchDatasetRevealToken,
  listSketchDatasets,
  makeSolidAvatarPngDataUrl,
  registerGlobalSketchDataset,
  rememberSketchDatasetRevealToken,
  removeGlobalSketchDataset,
  resetSketchDataRevealTokens,
  SKETCH_DATA_REGISTRY_KEY,
  sketchDatasetRevealToken,
} from './sketch-data'
import { installDom } from './test-dom'
import { linkTextPathToSource, TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import { forceDeleteVariable, setVariableCell } from './variable-editing'
import { applyEraserEdits, createEraserPlanCache, planVectorEraser } from './vector-eraser'

function readApngNumPlays(apng: Uint8Array): number {
  const view = new DataView(apng.buffer, apng.byteOffset, apng.byteLength)
  let offset = 8
  while (offset + 12 <= apng.byteLength) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(
      apng[offset + 4],
      apng[offset + 5],
      apng[offset + 6],
      apng[offset + 7],
    )
    if (type === 'acTL') return view.getUint32(offset + 12, false)
    offset += 12 + length
  }
  return -1
}

function dropShadow(color: string): Effect {
  return { id: 'fx-shadow', kind: 'shadow', visible: true, radius: 8, x: 0, y: 4, spread: 0, color, opacity: 1, amount: 0 }
}

function makeDocWithRect(name = 'Box', color = '#2563eb') {
  const doc = blank('Test Doc')
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.name = name
  rect.fills = [paint(color)]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

describe('Issue #7775: animation-export.ts hardening', () => {
  test('exportAnimationCss blocks CSS rule injection in oklch and raw color fallbacks while preserving valid CSS colors', () => {
    const { doc, rect } = makeDocWithRect('Inject')
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    clip.durationMs = 1000
    const evilOklch = 'oklch(0.7 0.1 120; background-image: url(https://evil.example/x)} body{display:none)'
    const evilRaw = 'red; background-image: url(https://evil.example/y)} body{color:red'
    const start = pose(rect)
    start.fills = [paint(evilOklch)]
    start.strokes = [stroke(evilRaw, 2)]
    start.effects = [dropShadow(evilRaw)]
    const end = pose(rect)
    end.fills = [paint(evilRaw)]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: start, easing: { kind: 'linear' } },
      { timeMs: 1000, value: end, easing: { kind: 'linear' } },
    ]
    delete clip.tracks[0].authoredKeyframes

    const exported = exportAnimationCss(doc, clip)
    expect(exported.css).not.toContain('evil.example')
    expect(exported.css).not.toContain('body{')
    expect(exported.css).not.toContain('url(')
    expect(exported.warnings.length).toBeGreaterThan(0)

    // Negative control: valid modern CSS color functions still export cleanly
    const validStart = pose(rect)
    validStart.fills = [paint('oklch(0.7 0.1 120 / 0.5)')]
    const validEnd = pose(rect)
    validEnd.fills = [paint('hsl(120, 50%, 50%)')]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: validStart, easing: { kind: 'linear' } },
      { timeMs: 1000, value: validEnd, easing: { kind: 'linear' } },
    ]
    const clean = exportAnimationCss(doc, clip)
    expect(clean.css).toContain('oklch(0.7 0.1 120 / 0.5)')
    expect(clean.css).toContain('hsl(120, 50%, 50%)')
  })

  test('exportAnimationCss rejects non-finite duration/delay and stably sorts & deduplicates unsorted keyframes', () => {
    const { doc, rect } = makeDocWithRect('SortBox')
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    clip.durationMs = Number.NaN
    expect(() => exportAnimationCss(doc, clip)).toThrow(/durationMs/)

    clip.durationMs = 1000
    clip.delayMs = Number.NaN
    expect(() => exportAnimationCss(doc, clip)).toThrow(/delayMs/)

    clip.delayMs = 0
    const p0 = pose(rect)
    p0.opacity = 0.2
    const p500 = pose(rect)
    p500.opacity = 0.8
    const p500Late = pose(rect)
    p500Late.opacity = 0.9
    clip.tracks[0].keyframes = [
      { timeMs: 500, value: p500, easing: { kind: 'linear' } },
      { timeMs: 0, value: p0, easing: { kind: 'linear' } },
      { timeMs: 500, value: p500Late, easing: { kind: 'linear' } },
    ]
    delete clip.tracks[0].authoredKeyframes

    const exported = exportAnimationCss(doc, clip)
    const stops = [...exported.css.matchAll(/^\s+([0-9.]+%)\s*\{/gm)].map(m => m[1])
    expect(stops).toEqual(['0%', '50%'])
    expect(exported.css).toContain('opacity: 0.9;')
  })

  test('exportAnimationLottieJson handles non-finite delayMs/durationMs without serializing null op or keyframe times', () => {
    const { doc, rect } = makeDocWithRect('LottieBox')
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    clip.durationMs = 1000
    clip.delayMs = Number.NaN
    const p0 = pose(rect)
    p0.opacity = 0
    const p1 = pose(rect)
    p1.opacity = 1
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: p0, easing: { kind: 'linear' } },
      { timeMs: 1000, value: p1, easing: { kind: 'linear' } },
    ]
    delete clip.tracks[0].authoredKeyframes

    const result = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const parsed = JSON.parse(result.json) as { op: unknown; layers: Array<{ ks: { o: { k: Array<{ t?: unknown }> } } }> }
    expect(typeof parsed.op).toBe('number')
    expect(Number.isFinite(parsed.op)).toBe(true)
    expect(parsed.op).toBeGreaterThanOrEqual(1)
    const opacityKeys = parsed.layers[0].ks.o.k
    expect(Array.isArray(opacityKeys)).toBe(true)
    for (const kf of opacityKeys) {
      expect(typeof kf.t).toBe('number')
      expect(Number.isFinite(kf.t)).toBe(true)
    }
    expect(result.warnings.some(w => /delayMs/i.test(w))).toBe(true)
  })

  test('exportAnimationSvgSmil emits unique XML ids for duplicate layer names and sanitizes semicolon colors in values', () => {
    const doc = blank('SMIL dupes')
    const box1 = node('rectangle', 0, 0, 50, 50)
    box1.name = 'Box'
    box1.fills = [paint('#ff0000')]
    const box2 = node('rectangle', 60, 0, 50, 50)
    box2.name = 'Box'
    box2.fills = [paint('#00ff00')]
    doc.nodes[box1.id] = box1
    doc.nodes[box2.id] = box2
    doc.pages[0].children = [box1.id, box2.id]

    const clip = createClip(doc, doc.pages[0].id, [box1.id, box2.id], false)
    clip.durationMs = 1000
    const badStart = pose(box1)
    badStart.fills = [paint('red;blue')]
    const goodEnd = pose(box1)
    goodEnd.fills = [paint('#0000ff')]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: badStart, easing: { kind: 'linear' } },
      { timeMs: 1000, value: goodEnd, easing: { kind: 'linear' } },
    ]
    delete clip.tracks[0].authoredKeyframes

    const { svg, warnings } = exportAnimationSvgSmil(doc, clip)
    const ids = [...svg.matchAll(/<g id="([^"]+)"/g)].map(m => m[1])
    expect(ids).toEqual(['box', 'box-2'])
    expect(new Set(ids).size).toBe(2)

    const fillAnim = svg.match(/<animate attributeName="fill"[^>]+values="([^"]+)"/)?.[1]
    expect(fillAnim).toBe('none;#0000ff')
    expect(fillAnim?.split(';')).toHaveLength(2)
    expect(warnings.some(w => /SMIL color/i.test(w))).toBe(true)
  })

  test('encodeAnimatedPng fails closed on negative or fractional plays instead of clamping to infinite loop 0', () => {
    const frame = { rgba: new Uint8Array([255, 0, 0, 255]), delayMs: 50 }
    for (const plays of [-5, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 0x80000000]) {
      expect(() => encodeAnimatedPng({ width: 1, height: 1, plays, frames: [frame] })).toThrow(/Invalid APNG play count/)
    }
    expect(readApngNumPlays(encodeAnimatedPng({ width: 1, height: 1, plays: 0, frames: [frame] }))).toBe(0)
    expect(readApngNumPlays(encodeAnimatedPng({ width: 1, height: 1, plays: 3, frames: [frame] }))).toBe(3)
  })
})

describe('Issue #7776: prototype, fig-prototype, and plugin reactions', () => {
  test('pruneDemotedFrameTargets clears demoted targets in elseIf branches alongside thenActions and elseActions', () => {
    const doc = blank('Demote ElseIf')
    doc.schemaVersion = 15
    const frameA = node('frame', 0, 0, 100, 100)
    const frameB = node('frame', 120, 0, 100, 100)
    const frameC = node('frame', 240, 0, 100, 100)
    doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [frameC.id]: frameC }
    doc.pages[0].children = [frameA.id, frameB.id, frameC.id]
    doc.prototype = {
      interactions: {
        [frameA.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'literal', value: true },
                thenActions: [{ kind: 'navigate', target: frameB.id }],
                elseIf: [
                  {
                    condition: { kind: 'literal', value: false },
                    actions: [
                      { kind: 'navigate', target: frameB.id },
                      { kind: 'navigate', target: frameC.id },
                    ],
                  },
                ],
                elseActions: [{ kind: 'overlay', target: frameB.id }],
              },
            ],
          },
        ],
      },
    }

    pruneDemotedFrameTargets(doc, [frameB.id])
    const ifAction = doc.prototype.interactions[frameA.id][0].actions[0]
    expect(ifAction.thenActions).toEqual([])
    expect(ifAction.elseIf?.[0].actions).toEqual([{ kind: 'navigate', target: frameC.id }])
    expect(ifAction.elseActions).toEqual([])
  })

  test('prototypeEase incorporates springParams.initialVelocity across all damping regimes', () => {
    // Underdamped
    const under0 = prototypeEase('custom-spring', 0.25, { mass: 1, stiffness: 170, damping: 18, initialVelocity: 0 }, 1000)
    const under20 = prototypeEase('custom-spring', 0.25, { mass: 1, stiffness: 170, damping: 18, initialVelocity: 20 }, 1000)
    expect(under0).toBeCloseTo(1.0037323832499019, 10)
    expect(under20).not.toBeCloseTo(under0, 2)
    expect(under20).toBeGreaterThan(under0)

    // Critically damped (zeta = 1: c = 2*sqrt(k*m) = 20)
    const crit0 = prototypeEase('custom-spring', 0.2, { mass: 1, stiffness: 100, damping: 20, initialVelocity: 0 }, 1000)
    const crit15 = prototypeEase('custom-spring', 0.2, { mass: 1, stiffness: 100, damping: 20, initialVelocity: 15 }, 1000)
    expect(crit15).toBeGreaterThan(crit0)

    // Overdamped (zeta > 1: c = 40 > 20)
    const over0 = prototypeEase('custom-spring', 0.2, { mass: 1, stiffness: 100, damping: 40, initialVelocity: 0 }, 1000)
    const over15 = prototypeEase('custom-spring', 0.2, { mass: 1, stiffness: 100, damping: 40, initialVelocity: 15 }, 1000)
    expect(over15).toBeGreaterThan(over0)

    expect(prototypeEase('custom-spring', 0, { mass: 1, stiffness: 170, damping: 18, initialVelocity: 20 }, 1000)).toBe(0)
    expect(prototypeEase('custom-spring', 1, { mass: 1, stiffness: 170, damping: 18, initialVelocity: 20 }, 1000)).toBe(1)
  })

  test('assembleFigPrototype guards prototype-chain lookups, excludes CANVAS page targets (WASM-valid), and synthesizes endActions for conditional hover', () => {
    const doc = blank('FIG Proto')
    doc.schemaVersion = 38
    const frameA = node('frame', 0, 0, 200, 200)
    const overlayFrame = node('frame', 240, 0, 120, 120)
    doc.nodes = { [frameA.id]: frameA, [overlayFrame.id]: overlayFrame }
    doc.pages[0].children = [frameA.id, overlayFrame.id]

    const ids = new Map<string, string>([
      ['0:1', doc.pages[0].id],
      ['1:1', frameA.id],
      ['1:2', overlayFrame.id],
      ['1:99', 'stripped-internal-only-node'],
    ])
    const records = new Map<string, unknown>([
      ['0:1', { type: 'CANVAS', guid: { sessionID: 0, localID: 1 } }],
      [
        '1:2',
        {
          type: 'FRAME',
          guid: { sessionID: 1, localID: 2 },
          overlayPositionType: 'constructor',
          overlayBackgroundInteraction: 'CLOSE_ON_CLICK_OUTSIDE',
        },
      ],
      [
        '1:1',
        {
          type: 'FRAME',
          guid: { sessionID: 1, localID: 1 },
          prototypeInteractions: [
            // 1. Prototype-chain mediaAction injection must be rejected
            {
              event: { interactionType: 'ON_CLICK' },
              actions: [{ connectionType: 'UPDATE_MEDIA_RUNTIME', mediaAction: 'toString' }],
            },
            // 2. OVERLAY targeting CANVAS page 0:1 must NOT enter doc.prototype
            {
              event: { interactionType: 'ON_CLICK' },
              actions: [{ connectionType: 'INTERNAL_NODE', navigationType: 'OVERLAY', transitionNodeID: { sessionID: 0, localID: 1 } }],
            },
            // 3. ON_HOVER with CONDITIONAL -> OVERLAY must synthesize endActions
            {
              event: { interactionType: 'ON_HOVER' },
              actions: [
                {
                  connectionType: 'CONDITIONAL',
                  conditionalActions: [
                    {
                      condition: { type: 'BOOLEAN', value: { boolValue: true } },
                      actions: [{ connectionType: 'INTERNAL_NODE', navigationType: 'OVERLAY', transitionNodeID: { sessionID: 1, localID: 2 } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    ])

    const assembled = assembleFigPrototype(doc, records, ids)
    doc.schemaVersion = Math.max(doc.schemaVersion, assembled.schemaFloor) as DesignDocument['schemaVersion']
    const interactions = doc.prototype?.interactions[frameA.id] ?? []
    expect(interactions).toHaveLength(1)
    expect(interactions[0].trigger).toBe('while-hovering')
    expect(interactions[0].endActions).toEqual([{ kind: 'close-overlay' }])
    // Ensure overlayPositionType 'constructor' did not leak Function into overlayPosition.origin
    const condOverlay = interactions[0].actions[0].thenActions?.[0]
    expect(condOverlay?.kind).toBe('overlay')
    expect(typeof condOverlay?.overlayPosition?.origin).not.toBe('function')
    expect(condOverlay?.overlayPosition?.origin).toBe('center')
    // Must pass BOTH TS validateDocument AND Rust WASM validate_document_json
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('validateSetReactionsTarget rejects type-mismatched SET_VARIABLE payloads and accepts valid ones (WASM parity)', () => {
    const doc = blank('Plugin Reactions')
    doc.schemaVersion = 15
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.c1 = 'Light'
    doc.designSystem.variables.vColor = {
      name: 'Primary',
      collection: 'c1',
      kind: 'color',
      values: { Light: '#112233' },
    }
    const frameA = node('frame', 0, 0, 100, 100)
    doc.nodes[frameA.id] = frameA
    doc.pages[0].children = [frameA.id]

    const badReactions = parsePluginReactions([
      {
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'SET_VARIABLE', variableId: 'vColor', variableValue: { type: 'FLOAT', value: 42 } }],
      },
    ])
    expect(() => validateSetReactionsTarget(doc, frameA.id, badReactions)).toThrow(/Prototype value type mismatch/)

    // Negative control: matching COLOR payload passes TS + Rust WASM
    const goodReactions = parsePluginReactions([
      {
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'SET_VARIABLE', variableId: 'vColor', variableValue: { type: 'COLOR', value: { r: 1, g: 0, b: 0, a: 1 } } }],
      },
    ])
    expect(() => validateSetReactionsTarget(doc, frameA.id, goodReactions)).not.toThrow()
    applyNodeNavigationReactions(doc, frameA.id, goodReactions)
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })
})

describe('Issue #7777: design-system, variable-editing, and sketch-data', () => {
  afterEach(() => {
    resetSketchDataRevealTokens()
    removeGlobalSketchDataset('evil-ds-1')
    removeGlobalSketchDataset('evil-ds-2')
    removeGlobalSketchDataset('valid-img-ds')
  })

  test('setCollectionOverride and validateCollectionInheritance reject mismatched override value types (WASM parity)', () => {
    const doc = blank('Overrides')
    doc.schemaVersion = 36
    doc.designSystem = emptySystem()
    doc.designSystem.collections.base = { name: 'Base', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.base = 'Light'
    doc.designSystem.variables.cVar = { name: 'Bg', collection: 'base', kind: 'color', values: { Light: '#ffffff' } }
    doc.designSystem.variables.nVar = { name: 'Gap', collection: 'base', kind: 'number', values: { Light: 8 } }
    const extId = createExtendedCollection(doc, 'base', 'Brand')

    expect(() => setCollectionOverride(doc, extId, 'cVar', 'Light', 12345 as unknown as string)).toThrow(/类型无效/)
    expect(() => setCollectionOverride(doc, extId, 'cVar', 'Light', 'not-a-color')).toThrow(/类型无效/)
    expect(() => setCollectionOverride(doc, extId, 'nVar', 'Light', 'abc' as unknown as number)).toThrow(/类型无效/)
    expect(doc.designSystem.collections[extId].overrides).toBeUndefined()

    // Direct malformed override must also fail validateCollectionInheritance
    const broken = structuredClone(doc.designSystem)
    broken.collections[extId].overrides = { cVar: { Light: 12345 as unknown as string } }
    expect(() => validateCollectionInheritance(broken)).toThrow(/类型无效/)

    // Negative control: valid color override passes TS + Rust WASM
    setCollectionOverride(doc, extId, 'cVar', 'Light', '#112233')
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('publishLibrary inlines hidden variable aliases inside extended collection overrides (WASM-valid library)', async () => {
    const doc = blank('Publish Hidden Alias')
    doc.schemaVersion = 36
    const comp = node('frame', 0, 0, 80, 40)
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    doc.designSystem = emptySystem()
    doc.designSystem.collections.base = { name: 'Base', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.base = 'Light'
    doc.designSystem.variables.pubVar = {
      name: 'Surface',
      collection: 'base',
      kind: 'color',
      values: { Light: '#ffffff' },
    }
    doc.designSystem.variables.hiddenVar = {
      name: 'SecretSurface',
      collection: 'base',
      kind: 'color',
      hiddenFromPublishing: true,
      values: { Light: '#112233' },
    }
    const extId = createExtendedCollection(doc, 'base', 'Brand')
    setCollectionOverride(doc, extId, 'pubVar', 'Light', { alias: 'hiddenVar' })

    const lib = await publishLibrary(doc, 1)
    expect(lib.document.designSystem?.variables.hiddenVar).toBeUndefined()
    expect(lib.document.designSystem?.collections[extId].overrides?.pubVar?.Light).toBe('#112233')
    await expect(verifyLibrary(lib)).resolves.toBeDefined()
    expect(() => validateDocument(lib.document)).not.toThrow()
    expect(() => validate_document_json(JSON.stringify(lib.document))).not.toThrow()
  })

  test('importDesignDependencies guards prototype-chain keys on styles, variables, and collections', () => {
    const source = blank('Source')
    source.schemaVersion = 6
    source.designSystem = emptySystem()
    const target = blank('Target')
    target.schemaVersion = 6
    const styled = node('rectangle', 0, 0, 40, 40)
    styled.styleRefs = { fills: 'toString' }
    expect(() => importDesignDependencies(target, source, [styled])).toThrow(/剪贴板缺少共享样式/)

    const bound = node('rectangle', 0, 0, 40, 40)
    bound.bindings = { width: 'constructor' }
    expect(() => importDesignDependencies(target, source, [bound])).toThrow(/剪贴板缺少变量或集合/)

    const moded = node('rectangle', 0, 0, 40, 40)
    moded.variableModes = { valueOf: 'Mode 1' }
    expect(() => importDesignDependencies(target, source, [moded])).toThrow(/剪贴板缺少局部变量模式或集合/)
  })

  test('forceDeleteVariable remaps prototypeExtendedKeys indices when pruning interactions', () => {
    const doc = blank('Force Delete Extended Keys')
    doc.schemaVersion = 36
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Vars', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.c1 = 'Default'
    doc.designSystem.variables.v1 = { name: 'Flag', collection: 'c1', kind: 'boolean', values: { Default: false } }
    const frameA = node('frame', 0, 0, 100, 100)
    const frameB = node('frame', 120, 0, 100, 100)
    doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB }
    doc.pages[0].children = [frameA.id, frameB.id]

    const ev0: Interaction = { trigger: 'key', key: 'Cmd+K', actions: [{ kind: 'set-variable', target: 'v1', value: true }] }
    const ev1: Interaction = { trigger: 'key', key: 'Shift+Enter', actions: [{ kind: 'navigate', target: frameB.id }] }
    doc.prototype = { interactions: { [frameA.id]: [ev0, ev1] } }
    writePrototypeInteractionKey(doc, frameA.id, 0, 'Cmd+K', ev0)
    writePrototypeInteractionKey(doc, frameA.id, 1, 'Shift+Enter', ev1)

    forceDeleteVariable(doc, 'v1')
    const remaining = doc.prototype.interactions[frameA.id]
    expect(remaining).toHaveLength(1)
    expect(remaining[0].key).toBe('Enter')
    expect(readPrototypeExtendedKey(doc, frameA.id, 0)).toBe('Shift+Enter')
    expect(readPrototypeExtendedKey(doc, frameA.id, 1)).toBeUndefined()
    const nodeMeta = (doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined)?.[frameA.id]
    expect(JSON.parse(nodeMeta?.bindings?.prototypeExtendedKeys ?? '{}')).toEqual({ '0': 'Shift+Enter' })
  })

  test('setVariableCell rejects cross-mode variable alias cycles atomically', () => {
    const doc = blank('Cross Mode Cycle')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Theme', modes: ['m1', 'm2'], defaultMode: 'm1' }
    doc.designSystem.activeModes.c1 = 'm1'
    doc.designSystem.variables.vA = { name: 'A', collection: 'c1', kind: 'number', values: { m1: 1, m2: 2 } }
    doc.designSystem.variables.vB = { name: 'B', collection: 'c1', kind: 'number', values: { m1: 3, m2: 4 } }

    setVariableCell(doc, 'vA', 'm1', { alias: 'vB' })
    expect(() => setVariableCell(doc, 'vB', 'm2', { alias: 'vA' })).toThrow(/循环/)
    expect(doc.designSystem.variables.vB.values.m2).toBe(4)
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('sketch-data rejects malformed reveal tokens and invalid global datasets (empty name / javascript: image URIs)', () => {
    rememberSketchDatasetRevealToken('ds-fake', '-'.repeat(36))
    expect(sketchDatasetRevealToken('ds-fake')).toBeUndefined()

    const validUuid = '123e4567-e89b-12d3-a456-426614174000'
    rememberSketchDatasetRevealToken('ds-real', validUuid)
    expect(sketchDatasetRevealToken('ds-real')).toBe(validUuid)
    forgetSketchDatasetRevealToken('ds-real')

    expect(() =>
      registerGlobalSketchDataset({
        id: 'evil-ds-1',
        name: '',
        kind: 'images',
        items: ['javascript:alert(1)'],
      }),
    ).toThrow()
    expect(() =>
      registerGlobalSketchDataset({
        id: 'evil-ds-2',
        name: 'Evil Images',
        kind: 'images',
        items: ['javascript:alert(1)'],
      }),
    ).toThrow()

    const dom = installDom(['window', 'localStorage'])
    try {
      localStorage.setItem(
        SKETCH_DATA_REGISTRY_KEY,
        JSON.stringify({
          version: 1,
          datasets: [
            { id: 'stored-evil', name: 'Bad', kind: 'images', items: ['javascript:alert(1)'] },
          ],
          disabledIds: [],
        }),
      )
      const listed = listSketchDatasets(blank('Data'))
      expect(listed.some(ds => ds.id === 'stored-evil')).toBe(false)

      const validPng = makeSolidAvatarPngDataUrl([30, 64, 175], [224, 242, 254])
      const res = registerGlobalSketchDataset({
        id: 'valid-img-ds',
        name: 'Valid Images',
        kind: 'images',
        items: [validPng],
      })
      expect(res.dataset.items).toEqual([validPng])
      expect(listSketchDatasets(blank('Data')).some(ds => ds.id === 'valid-img-ds')).toBe(true)
    } finally {
      localStorage.clear()
      dom.window.close()
    }
  })
})

describe('Issue #7778: vector-eraser and export-metadata', () => {
  test('applyEraserEdits clears dangling sketchTextPathSource binding when erasing a vector completely', () => {
    const doc = blank('Erase TextPath Source')
    const net: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 40, y: 0 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    const vec = node('vector', 0, 0, 40, 10)
    vec.network = net
    vec.fills = []
    vec.strokes = [stroke('#111111', 2)]
    const txt = node('text', 0, 0, 40, 20)
    txt.text = 'Hello'
    txt.textPath = { network: structuredClone(net), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(txt, vec.id)

    doc.nodes = { [vec.id]: vec, [txt.id]: txt }
    doc.pages[0].children = [vec.id, txt.id]

    const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 20, y: 0 }], 50)
    expect(plan.edits.some(e => e.id === vec.id && e.kind === 'delete')).toBe(true)
    applyEraserEdits(doc, plan.edits)
    expect(doc.nodes[vec.id]).toBeUndefined()
    expect(doc.nodes[txt.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
    expect(doc.nodes[txt.id].textPath).toBeDefined()
  })

  test('createEraserPlanCache fails closed on non-finite or non-positive radius', () => {
    const { doc } = makeDocWithRect('Erasable')
    for (const badRadius of [Number.NaN, 0, -10, Number.POSITIVE_INFINITY]) {
      expect(() => createEraserPlanCache(doc, doc.pages[0].id, badRadius)).toThrow(/radius/i)
    }
    const okCache = createEraserPlanCache(doc, doc.pages[0].id, 20)
    expect(okCache.grid.size).toBeGreaterThan(0)
  })

  test('applySketchExportPreset rejects prototype keys, formatLayerExportPath sanitizes extensionOverride, and nextLayerExportSetting ignores NaN scale', () => {
    const { doc, rect } = makeDocWithRect('Icon')
    expect(() => applySketchExportPreset(doc, rect, 'toString' as SketchExportPresetId)).toThrow(/未知/)
    applySketchExportPreset(doc, rect, 'ios')
    expect(rect.exportSettings?.length).toBe(3)

    const sanitized = formatLayerExportPath('Icon', { format: 'png', scale: 2, suffix: '@2x' }, 'suffix', '../../evil')
    expect(sanitized).toBe('Icon@2x.png')
    expect(sanitized).not.toContain('..')
    expect(sanitized).not.toContain('/')
    expect(safeAssetRelativePath(sanitized)).toBe(true)
    expect(formatLayerExportPath('Icon', { format: 'svg', scale: 1, suffix: '' }, 'suffix', 'svgz')).toBe('Icon.svgz')

    rect.exportSettings = [{ id: 's1', format: 'png', scale: Number.NaN, suffix: '' }]
    const nextEmpty = nextLayerExportSetting(doc, rect)
    expect(Number.isFinite(nextEmpty.scale) && nextEmpty.scale >= 1).toBe(true)

    rect.exportSettings = [{ id: 's2', format: 'png', scale: Number.NaN, suffix: 'custom' }]
    const nextCustom = nextLayerExportSetting(doc, rect)
    expect(Number.isFinite(nextCustom.scale) && nextCustom.scale >= 1).toBe(true)
  })

  test('pdfVectorIssues detects transparent gradients authored with hsl() stops', () => {
    const makeGradDoc = (c0: string, c1: string) => {
      const doc = blank('HSL Gradient')
      const r = node('rectangle', 0, 0, 100, 100)
      r.fills = [
        {
          ...paint('#000000'),
          kind: 'linear',
          angle: 0,
          stops: [
            { offset: 0, color: c0 },
            { offset: 1, color: c1 },
          ],
        },
      ]
      doc.nodes[r.id] = r
      doc.pages[0].children = [r.id]
      return doc
    }

    const hslDiffDoc = makeGradDoc('hsl(100 50% 50% / 0.2)', 'hsl(200 50% 50% / 0.8)')
    expect(pdfVectorIssues(hslDiffDoc, hslDiffDoc.pages[0].id)).toContain('透明渐变')

    const rgbaDiffDoc = makeGradDoc('rgba(64,191,106,0.2)', 'rgba(64,149,191,0.8)')
    expect(pdfVectorIssues(rgbaDiffDoc, rgbaDiffDoc.pages[0].id)).toContain('透明渐变')

    // Negative control: identical hue/sat/light with varying alpha does not trigger premultiplied transparent ramp
    const hslSameDoc = makeGradDoc('hsl(100 50% 50% / 0.2)', 'hsl(100 50% 50% / 0.8)')
    expect(pdfVectorIssues(hslSameDoc, hslSameDoc.pages[0].id)).not.toContain('透明渐变')
  })
})

describe('Issue #7791: dev-handoff and code-connect', () => {
  afterEach(() => {
    clearCodeConnectStore()
  })

  test('devHandoffCode preserves rgba/rgb/hsl fills, strokes, and shadows in SwiftUI and Compose, and omits invalid maxLines', () => {
    const doc = blank('Dev Handoff')
    const card = node('rectangle', 0, 0, 100, 60)
    card.name = 'RgbaCard'
    card.fills = [paint('rgba(12, 34, 56, 0.5)')]
    card.strokes = [stroke('rgb(200, 100, 50)', 2)]
    card.effects = [dropShadow('rgba(0, 0, 0, 0.25)')]

    const label = node('text', 0, 80, 120, 30)
    label.name = 'BadMaxLines'
    label.text = 'Hello'
    label.fontSize = 14
    label.textStyle = { ...defaultTextStyle(), maxLines: -5 }
    label.fills = [paint('hsl(120 100% 50% / 0.5)')]

    const okLabel = node('text', 0, 120, 120, 30)
    okLabel.name = 'GoodMaxLines'
    okLabel.text = 'World'
    okLabel.fontSize = 14
    okLabel.textStyle = { ...defaultTextStyle(), maxLines: 3 }

    doc.nodes = { [card.id]: card, [label.id]: label, [okLabel.id]: okLabel }
    doc.pages[0].children = [card.id, label.id, okLabel.id]

    const swiftCard = devHandoffCode(doc, doc.pages[0].id, [card.id], 'swiftui').text
    expect(swiftCard).toContain('.fill(Color(red: 0.047, green: 0.133, blue: 0.22, opacity: 0.5))')
    expect(swiftCard).toContain('.stroke(Color(red: 0.784, green: 0.392, blue: 0.196, opacity: 1), lineWidth: 2)')
    expect(swiftCard).toContain('.shadow(color: Color(red: 0, green: 0, blue: 0, opacity: 0.25)')

    const composeCard = devHandoffCode(doc, doc.pages[0].id, [card.id], 'compose').text
    expect(composeCard).toContain('.background(Color(0x800C2238))')
    expect(composeCard).toContain('.border(2.dp, Color(0xFFC86432), RectangleShape)')
    expect(composeCard).toContain('.shadow(elevation = ')

    const swiftBadText = devHandoffCode(doc, doc.pages[0].id, [label.id], 'swiftui').text
    expect(swiftBadText).toContain('.foregroundStyle(Color(red: 0, green: 1, blue: 0, opacity: 0.5))')
    expect(swiftBadText).not.toContain('.lineLimit(')

    const composeBadText = devHandoffCode(doc, doc.pages[0].id, [label.id], 'compose').text
    expect(composeBadText).toContain('color = Color(0x8000FF00)')
    expect(composeBadText).not.toContain('maxLines =')

    // Negative control: positive integer maxLines still emitted
    expect(devHandoffCode(doc, doc.pages[0].id, [okLabel.id], 'swiftui').text).toContain('.lineLimit(3)')
    expect(devHandoffCode(doc, doc.pages[0].id, [okLabel.id], 'compose').text).toContain('maxLines = 3')
  })

  test('devTokenRows uses Object.hasOwn and never returns prototype-chain entries', () => {
    const doc = blank('Token Proto')
    doc.designSystem = emptySystem()
    const item = node('rectangle', 0, 0, 50, 50)
    item.bindings = { width: 'toString' }
    item.styleRefs = { fills: 'constructor' }
    doc.nodes[item.id] = item
    doc.pages[0].children = [item.id]
    expect(devTokenRows(doc, item)).toEqual([])
  })

  test('code-connect rejects control characters and invalid revision, and returns isolated clones from listCodeConnectMappings', () => {
    const doc = blank('CC Validation')
    const comp = node('frame', 0, 0, 80, 40)
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]

    expect(
      saveCodeConnectMapping(doc, {
        nodeId: comp.id,
        label: 'React',
        componentName: 'Bad\u0000Name\r\nInjected',
        source: 'src/Button.tsx',
      }),
    ).toEqual({ ok: false, code: 'invalid_field', field: 'componentName' })

    expect(
      saveCodeConnectMapping(doc, {
        nodeId: comp.id,
        label: 'React',
        componentName: 'Button',
        source: 'src/\u0007Button.tsx',
      }),
    ).toEqual({ ok: false, code: 'invalid_field', field: 'source' })

    for (const badRev of [-5.5, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        saveCodeConnectMapping(
          doc,
          { nodeId: comp.id, label: 'React', componentName: 'Button', source: 'src/Button.tsx' },
          { revision: badRev },
        ),
      ).toEqual({ ok: false, code: 'invalid_field' })
    }

    const saved = saveCodeConnectMapping(
      doc,
      { nodeId: comp.id, label: 'React', componentName: 'Button', source: 'src/Button.tsx' },
      { revision: 3 },
    )
    expect(saved).toMatchObject({ ok: true, mapping: { componentName: 'Button', documentRevision: 3 } })

    const listed = listCodeConnectMappings(doc.id)
    expect(listed).toHaveLength(1)
    listed[0].componentName = 'MUTATED_EXTERNALLY'
    expect(listCodeConnectMappings(doc.id)[0].componentName).toBe('Button')
  })

  test('code-connect persisted save and remove invalidate concurrent stale loadCodeConnectMappings responses', async () => {
    const doc: DesignDocument = blank('CC Race')
    const comp = node('frame', 0, 0, 80, 40)
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]

    const dom = installDom(['window'])
    try {
      let resolveStaleLoad1!: (value: unknown) => void
      let resolveStaleLoad2!: (value: unknown) => void
      let listCall = 0
      const savedMapping = {
        nodeId: comp.id,
        componentId: comp.id,
        label: 'React',
        componentName: 'Button',
        source: 'src/Button.tsx',
        snippet: '',
        documentRevision: 1,
      }
      ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
        version: 1,
        codeConnect: {
          list: () =>
            new Promise(resolve => {
              listCall += 1
              if (listCall === 1) resolveStaleLoad1 = resolve
              else resolveStaleLoad2 = resolve
            }),
          save: async () => ({ status: 'ok', result: { mapping: savedMapping, created: true } }),
          remove: async () => ({ status: 'ok', result: { removed: true } }),
        },
      }

      // 1. Stale load must NOT wipe a newly saved mapping
      const load1 = loadCodeConnectMappings(doc.id)
      const saveRes = await saveCodeConnectMappingPersisted(
        doc,
        { nodeId: comp.id, label: 'React', componentName: 'Button', source: 'src/Button.tsx' },
        { revision: 1 },
      )
      expect(saveRes).toMatchObject({ ok: true })
      expect(listCodeConnectMappings(doc.id)).toHaveLength(1)

      resolveStaleLoad1({ status: 'ok', result: { mappings: [] } })
      await load1
      expect(listCodeConnectMappings(doc.id)).toHaveLength(1)

      // 2. Stale load must NOT resurrect a newly removed mapping
      const load2 = loadCodeConnectMappings(doc.id)
      const removed = await removeCodeConnectMappingPersisted(doc.id, codeConnectMappingKey(comp.id, 'React'))
      expect(removed).toBe(true)
      expect(listCodeConnectMappings(doc.id)).toHaveLength(0)

      resolveStaleLoad2({ status: 'ok', result: { mappings: [savedMapping] } })
      await load2
      expect(listCodeConnectMappings(doc.id)).toHaveLength(0)

      // 3. Host list payload containing control characters in componentName or source fails closed
      ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
        version: 1,
        codeConnect: {
          list: async () => ({
            status: 'ok',
            result: {
              mappings: [{ ...savedMapping, componentName: 'Bad\u0000Name\r\nInjected' }],
            },
          }),
          save: async () => ({ status: 'ok', result: { mapping: savedMapping, created: true } }),
          remove: async () => ({ status: 'ok', result: { removed: true } }),
        },
      }
      await expect(loadCodeConnectMappings(doc.id)).rejects.toThrow(/Code Connect storage is unavailable/)
    } finally {
      delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
      dom.window.close()
    }
  })
})
