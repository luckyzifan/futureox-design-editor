import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { MAX_CLIPBOARD_BYTES } from './clipboard-adapter'
import { copySelectionAsset, cssCopyNotice } from './clipboard-export'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import * as assets from './export'
import {
  createHomeFolder,
  deleteHomeFolder,
  moveHomeEntries,
  nextHomeSelection,
  parseHomeOrganization,
  saveHomeOrganization,
  visibleHomeEntries,
  type HomeListEntry,
  type HomeOrganization,
} from './home-organization'
import { applyFigVariableCollectionRetention } from './import-fig-variable-retention'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, validateDocument, type Network } from './model'
import { registerPendingEdit } from './pending-edits'
import type { PrototypeState } from './prototype'
import {
  releasePrototypeDragScrub,
  resolveDragScrubDistance,
  resolveSmartAnimateDragDelta,
  selectDragBranchCandidate,
  type DragBranchCandidate,
  type PrototypeDragReleaseOptions,
  type PrototypeDragScrub,
} from './prototype-drag-scrub'
import * as motion from './prototype-motion'
import {
  assetLink,
  bindLibraryActions,
  librarySource,
  registerLibrarySource,
  unlinkAsset,
  visitSketchSource,
} from './sketch-library-links'
import { resetSketchLibraryRegistryForTests } from './sketch-library-registry'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { installTestGlobals } from './test-dom'
import {
  buildTextPathPolyline,
  OPENTYPE_GROUPS,
  openTypeFeatureState,
  openTypeGroupsForFont,
  projectPointOntoTextPathPolyline,
  sampleTextPathAtDistance,
  setOpenTypeFeature,
  type TextPathPolyline,
} from './typography-advanced'

const editors: Editor[] = []
const makeEditor = (doc = blank('Test')) => {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  resetSketchLibraryRegistryForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ===========================================================================
// Issue #8021: import-fig-variable-retention.ts
// ===========================================================================
describe('#8021 import-fig-variable-retention.ts', () => {
  test('1. remaps prototype call.args, elseIf conditions/actions, and open-link linkParam', () => {
    const doc = blank('FIG retention prototype remap')
    doc.schemaVersion = 42
    const screen = node('frame', 0, 0, 300, 200)
    const trigger = node('rectangle', 10, 10, 80, 40)
    screen.children = [trigger.id]
    doc.nodes = { [screen.id]: screen, [trigger.id]: trigger }
    doc.pages[0].children = [screen.id]

    const sys = (doc.designSystem = emptySystem())
    sys.collections['1:1'] = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes['1:1'] = 'Light'
    sys.variables['var-imported'] = {
      name: 'flag',
      collection: '1:1',
      kind: 'boolean',
      values: { Light: true },
    }
    sys.variables['var-url-imported'] = {
      name: 'url',
      collection: '1:1',
      kind: 'string',
      values: { Light: 'https://example.com' },
    }
    sys.variables['var-len-imported'] = {
      name: 'urlLen',
      collection: '1:1',
      kind: 'number',
      values: { Light: 0 },
    }
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [trigger.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: { kind: 'variable', id: 'var-imported' },
            thenActions: [
              { kind: 'set-variable', target: 'var-imported', value: false },
              {
                kind: 'set-variable',
                target: 'var-len-imported',
                expression: {
                  kind: 'call',
                  func: 'length',
                  args: [{ kind: 'variable', id: 'var-url-imported' }],
                },
              },
            ],
            elseIf: [{
              condition: {
                kind: 'unary',
                op: 'not',
                arg: { kind: 'variable', id: 'var-imported' },
              },
              actions: [
                { kind: 'set-variable', target: 'var-imported', value: true },
              ],
            }],
            elseActions: [
              {
                kind: 'open-link',
                url: 'https://example.com',
                linkParam: { kind: 'variable', id: 'var-url-imported' },
              },
            ],
          }],
        }],
      },
    }

    const records = new Map<string, unknown>([
      ['1:1', { type: 'VARIABLE_SET', guid: { sessionID: 1, localID: 1 }, key: '1:1' }],
      ['var-imported', { type: 'VARIABLE', guid: { sessionID: 1, localID: 10 } }],
      ['var-url-imported', { type: 'VARIABLE', guid: { sessionID: 1, localID: 11 } }],
      ['var-len-imported', { type: 'VARIABLE', guid: { sessionID: 1, localID: 12 } }],
    ])
    const meta = {
      generator: 'futureox-design',
      futureox_variable_collections: {
        version: 1,
        collections: [{ id: 'tokens-orig', guid: [1, 1] }],
        variables: [
          ['var-orig', [1, 10]],
          ['var-url-orig', [1, 11]],
          ['var-len-orig', [1, 12]],
        ],
      },
    }

    applyFigVariableCollectionRetention(doc, records, meta)

    const ifAction = doc.prototype?.interactions[trigger.id]?.[0]?.actions[0]
    expect(ifAction?.expression).toEqual({ kind: 'variable', id: 'var-orig' })
    expect(ifAction?.thenActions?.[0]?.target).toBe('var-orig')
    expect(ifAction?.thenActions?.[1]?.target).toBe('var-len-orig')
    expect(ifAction?.thenActions?.[1]?.expression).toEqual({
      kind: 'call',
      func: 'length',
      args: [{ kind: 'variable', id: 'var-url-orig' }],
    })
    expect(ifAction?.elseIf?.[0]?.condition).toEqual({
      kind: 'unary',
      op: 'not',
      arg: { kind: 'variable', id: 'var-orig' },
    })
    expect(ifAction?.elseIf?.[0]?.actions[0]?.target).toBe('var-orig')
    expect(ifAction?.elseActions?.[0]?.linkParam).toEqual({ kind: 'variable', id: 'var-url-orig' })

    // Confirm the resulting document passes real Rust WASM admission.
    const editor = makeEditor(doc)
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  })

  test('2. rejects __proto__, constructor, and prototype identifiers without prototype pollution or collection loss', () => {
    const doc = blank('FIG retention prototype pollution guard')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections['col-imported'] = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    sys.collections['col-other'] = { name: 'Other', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes['col-imported'] = 'Light'
    sys.activeModes['col-other'] = 'Light'
    sys.variables['var-imported'] = {
      name: 'primary',
      collection: 'col-imported',
      kind: 'color',
      values: { Light: '#2563eb' },
    }

    const records = new Map<string, unknown>([
      ['col-imported', { type: 'VARIABLE_SET', guid: { sessionID: 1, localID: 1 }, key: 'col-imported' }],
      ['col-other', { type: 'VARIABLE_SET', guid: { sessionID: 1, localID: 2 }, key: 'col-other' }],
      ['var-imported', { type: 'VARIABLE', guid: { sessionID: 1, localID: 10 } }],
    ])
    const meta = {
      generator: 'futureox-design',
      futureox_variable_collections: {
        version: 1,
        collections: [
          { id: '__proto__', guid: [1, 1], modes: ['__proto__'] },
          { id: 'constructor', guid: [1, 2] },
        ],
        variables: [['prototype', [1, 10]]],
      },
    }

    applyFigVariableCollectionRetention(doc, records, meta)

    expect(Object.getPrototypeOf(doc.designSystem.collections)).toBe(Object.prototype)
    expect(Object.keys(doc.designSystem.collections).sort()).toEqual(['col-imported', 'col-other'])
    expect(Object.hasOwn(doc.designSystem.collections, '__proto__')).toBe(false)
    expect(Object.hasOwn(doc.designSystem.collections, 'constructor')).toBe(false)
    expect(doc.designSystem.variables['var-imported']?.collection).toBe('col-imported')
    expect(validateDocument(doc)).toBeTruthy()
  })

  test('3. resolves extends, overrides, and aliases when parent collection or variables already exist outside retained list', () => {
    const doc = blank('FIG retention existing parent')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections['parent-existing'] = { name: 'Parent', modes: ['Light'], defaultMode: 'Light' }
    sys.collections['1:20'] = { name: 'Child', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes['parent-existing'] = 'Light'
    sys.activeModes['1:20'] = 'Light'
    sys.variables['var-parent'] = {
      name: 'Bg',
      collection: 'parent-existing',
      kind: 'color',
      values: { Light: '#ffffff' },
    }
    sys.variables['var-accent'] = {
      name: 'Accent',
      collection: 'parent-existing',
      kind: 'color',
      values: { Light: '#10b981' },
    }

    const records = new Map<string, unknown>([
      ['1:20', { type: 'VARIABLE_SET', guid: { sessionID: 1, localID: 20 }, key: '1:20' }],
    ])
    const meta = {
      generator: 'futureox-design',
      futureox_variable_collections: {
        version: 1,
        collections: [{
          id: 'child-orig',
          guid: [1, 20],
          extends: 'parent-existing',
          overrides: {
            'var-parent': { Light: { alias: 'var-accent' } },
          },
        }],
      },
    }

    applyFigVariableCollectionRetention(doc, records, meta)

    expect(doc.designSystem.collections['child-orig']?.extendsCollectionId).toBe('parent-existing')
    expect(doc.designSystem.collections['child-orig']?.overrides).toEqual({
      'var-parent': { Light: { alias: 'var-accent' } },
    })
    expect(validateDocument(doc)).toBeTruthy()
  })

  test('4. keeps #fig-opacity companion paired with primary variable on conflict and renames both when conflict-free', () => {
    const buildDoc = (extraVarId: string) => {
      const doc = blank('FIG opacity companion')
      doc.schemaVersion = 42
      const sys = (doc.designSystem = emptySystem())
      sys.collections['c1'] = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
      sys.activeModes['c1'] = 'Light'
      sys.variables['v-base'] = { name: 'Fill', collection: 'c1', kind: 'color', values: { Light: '#2563eb' } }
      sys.variables['v-base#fig-opacity'] = { name: 'Fill opacity', collection: 'c1', kind: 'number', values: { Light: 0.5 } }
      sys.variables[extraVarId] = { name: 'Taken', collection: 'c1', kind: 'color', values: { Light: '#000000' } }
      return doc
    }

    // 4a. Primary conflicts with existing 'v-taken': neither primary nor companion renames.
    const conflictDoc = buildDoc('v-taken')
    const conflictRecords = new Map<string, unknown>([
      ['v-base', { type: 'VARIABLE', guid: { sessionID: 1, localID: 10 } }],
    ])
    applyFigVariableCollectionRetention(conflictDoc, conflictRecords, {
      generator: 'futureox-design',
      futureox_variable_collections: {
        version: 1,
        variables: [['v-taken', [1, 10]]],
      },
    })
    expect(Object.hasOwn(conflictDoc.designSystem!.variables, 'v-base')).toBe(true)
    expect(Object.hasOwn(conflictDoc.designSystem!.variables, 'v-base#fig-opacity')).toBe(true)
    expect(Object.hasOwn(conflictDoc.designSystem!.variables, 'v-taken#fig-opacity')).toBe(false)

    // 4b. Companion target conflicts with existing 'v-free#fig-opacity': neither renames (atomic).
    const companionConflictDoc = buildDoc('v-free#fig-opacity')
    applyFigVariableCollectionRetention(companionConflictDoc, conflictRecords, {
      generator: 'futureox-design',
      futureox_variable_collections: {
        version: 1,
        variables: [['v-free', [1, 10]]],
      },
    })
    expect(Object.hasOwn(companionConflictDoc.designSystem!.variables, 'v-base')).toBe(true)
    expect(Object.hasOwn(companionConflictDoc.designSystem!.variables, 'v-base#fig-opacity')).toBe(true)
    expect(Object.hasOwn(companionConflictDoc.designSystem!.variables, 'v-free')).toBe(false)

    // 4c. Negative control: conflict-free rename updates both primary and companion together.
    const cleanDoc = buildDoc('v-other')
    applyFigVariableCollectionRetention(cleanDoc, conflictRecords, {
      generator: 'futureox-design',
      futureox_variable_collections: {
        version: 1,
        variables: [['v-renamed', [1, 10]]],
      },
    })
    expect(Object.hasOwn(cleanDoc.designSystem!.variables, 'v-renamed')).toBe(true)
    expect(Object.hasOwn(cleanDoc.designSystem!.variables, 'v-renamed#fig-opacity')).toBe(true)
    expect(Object.hasOwn(cleanDoc.designSystem!.variables, 'v-base')).toBe(false)
    expect(Object.hasOwn(cleanDoc.designSystem!.variables, 'v-base#fig-opacity')).toBe(false)
  })
})

// ===========================================================================
// Issue #8023: prototype-drag-scrub.ts
// ===========================================================================
describe('#8023 prototype-drag-scrub.ts', () => {
  function makeReleaseHarness(overrides: Partial<PrototypeDragReleaseOptions> = {}, scrubOverrides: Partial<PrototypeDragScrub> = {}) {
    const doc = blank('Drag scrub release')
    const f1 = node('frame', 0, 0, 300, 300)
    const f2 = node('frame', 400, 0, 300, 300)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]
    const sourceState: PrototypeState = { current: f1.id, history: [], overlays: [], values: {}, transitionMs: 0 }
    const targetState: PrototypeState = {
      current: f2.id,
      history: [f1.id],
      overlays: [],
      values: {},
      transitionMs: 300,
    }
    let activeCancel: (() => void) | null = null
    let clockActive = false
    const setCancel = vi.fn((cancel: (() => void) | null) => { activeCancel = cancel })
    const setClockActive = vi.fn((active: boolean) => { clockActive = active })
    const setDragPreview = vi.fn()
    const setScrollOffset = vi.fn()
    const setProgress = vi.fn()
    const scrub: PrototypeDragScrub = {
      hotspotId: f1.id,
      sourceState,
      targetState,
      startX: 0,
      startY: 0,
      lastX: 50,
      lastY: 0,
      lastTime: 0,
      axis: 'x',
      sign: 1,
      distance: 100,
      progress: 0.5,
      velocity: 0,
      started: true,
      departingScroll: { left: 12, top: 24 },
      ...scrubOverrides,
    }
    const options: PrototypeDragReleaseOptions = {
      scrub,
      commit: false,
      previewState: targetState,
      committedState: sourceState,
      settledDoc: doc,
      sourceDoc: doc,
      animationInput: undefined,
      canAnimate: true,
      captureScroll: () => ({ left: 0, top: 0 }),
      scrollElement: null,
      setScrollOffset,
      setDragPreview,
      commitState: vi.fn(),
      restoreState: vi.fn(),
      lockTransition: vi.fn(() => { clockActive = true }),
      setClockActive,
      setCancel,
      isCurrentCancel: (cancel) => activeCancel === cancel,
      setProgress,
      setError: vi.fn(),
      ...overrides,
    }
    return {
      options,
      getActiveCancel: () => activeCancel,
      getClockActive: () => clockActive,
      setCancel,
      setClockActive,
      setDragPreview,
      setScrollOffset,
      setProgress,
    }
  }

  test('1. releasePrototypeDragScrub cleans up on NaN progress and synchronous startTransitionClock completion without deadlock', () => {
    // 1a. NaN progress with commit: false must never deadlock preview/scroll/clock.
    const nanRevert = makeReleaseHarness({ commit: false }, { progress: Number.NaN })
    releasePrototypeDragScrub(nanRevert.options)
    expect(nanRevert.setDragPreview).toHaveBeenCalledWith(null)
    expect(nanRevert.setClockActive).toHaveBeenCalledWith(false)
    expect(nanRevert.setScrollOffset).toHaveBeenCalledWith({ left: 12, top: 24 })
    expect(nanRevert.setProgress).toHaveBeenCalledWith(1)
    expect(nanRevert.getActiveCancel()).toBeNull()
    expect(nanRevert.getClockActive()).toBe(false)

    // 1b. NaN progress with commit: true settles immediately.
    const nanCommit = makeReleaseHarness({ commit: true }, { progress: Number.NaN })
    releasePrototypeDragScrub(nanCommit.options)
    expect(nanCommit.setProgress).toHaveBeenCalledWith(1)
    expect(nanCommit.getActiveCancel()).toBeNull()
    expect(nanCommit.getClockActive()).toBe(false)

    // 1c. Synchronous startTransitionClock completion registers handle BEFORE starting clock
    // and never overwrites activeCancel with a dead callback afterward.
    vi.spyOn(motion, 'startTransitionClock').mockImplementation((_durationMs, onProgress) => {
      onProgress(1)
      return () => {}
    })
    for (const commit of [false, true] as const) {
      const syncHarness = makeReleaseHarness({ commit }, { progress: 0.5 })
      releasePrototypeDragScrub(syncHarness.options)
      expect(syncHarness.setClockActive).toHaveBeenCalledWith(true)
      expect(syncHarness.setClockActive).toHaveBeenLastCalledWith(false)
      expect(syncHarness.getClockActive()).toBe(false)
      expect(syncHarness.getActiveCancel()).toBeNull()
      expect(syncHarness.setProgress).toHaveBeenLastCalledWith(1)
      if (!commit) {
        expect(syncHarness.setDragPreview).toHaveBeenCalledWith(null)
        expect(syncHarness.setScrollOffset).toHaveBeenCalledWith({ left: 12, top: 24 })
      }
    }
  })

  test('2. resolveDragScrubDistance guards non-finite viewport/zoom and uses diagonal layerDelta on free axis', () => {
    // Negative control
    expect(resolveDragScrubDistance('x', [120, 0], 1, 800, 600)).toBe(120)

    // Non-finite viewport dimensions or zoom must always return a finite positive distance.
    expect(resolveDragScrubDistance('x', [120, 0], 1, Number.NaN, 600)).toBe(120)
    expect(resolveDragScrubDistance('y', undefined, 1, 800, Number.NaN)).toBe(80)
    expect(resolveDragScrubDistance('x', [120, 0], Number.NaN, Number.POSITIVE_INFINITY, -10)).toBe(120)
    expect(resolveDragScrubDistance('free', undefined, Number.NaN, Number.NaN, Number.NaN)).toBe(80)

    // Diagonal layerDelta on free axis uses Euclidean distance instead of falling back to 0.7 * viewportWidth.
    const freeDist = resolveDragScrubDistance('free', [24, 24], 1, 800, 600)
    expect(freeDist).toBeCloseTo(Math.hypot(24, 24), 5)
    expect(freeDist).toBeLessThan(40)
    expect(resolveDragScrubDistance('free', [24, 24], 2, 800, 600)).toBeCloseTo(Math.hypot(24, 24) * 2, 5)
  })

  test('3. resolveSmartAnimateDragDelta resolves rotated nested variant via owner::key in fromStates', () => {
    const doc = blank('Nested rotated variant drag')
    doc.schemaVersion = 39
    const set = node('section', 0, 400, 220, 120)
    set.componentSet = true
    const v1 = node('frame', 0, 0, 100, 40)
    v1.name = 'State=Off'
    v1.component = { variants: { State: 'Off' }, properties: {} }
    const k1 = node('ellipse', 10, 10, 20, 20)
    k1.name = 'Knob'
    v1.children = [k1.id]

    const v2 = node('frame', 120, 0, 100, 40)
    v2.name = 'State=On'
    v2.component = { variants: { State: 'On' }, properties: {} }
    const k2 = node('ellipse', 70, 10, 20, 20)
    k2.name = 'Knob'
    v2.children = [k2.id]
    set.children = [v1.id, v2.id]

    const outerMaster = node('frame', 0, 600, 160, 120)
    outerMaster.component = { variants: {}, properties: {} }
    const slotInMaster = node('frame', 0, 0, 100, 40)
    // Rotated 90 degrees clockwise: local +X maps to screen +Y.
    slotInMaster.transform = [0, 1, -1, 0, 80, 10]
    slotInMaster.componentKey = 'toggle'
    // Master points at v2 so resolution MUST use fromStates[`${outerInst.id}::toggle`] === v1.id.
    slotInMaster.instance = { componentId: v2.id, overrides: {}, propertyValues: {} }
    outerMaster.children = [slotInMaster.id]

    const screen = node('frame', 0, 0, 320, 320)
    const outerInst = node('frame', 0, 0, 160, 120)
    outerInst.instance = { componentId: outerMaster.id, overrides: {}, propertyValues: {} }
    screen.children = [outerInst.id]

    for (const item of [set, v1, k1, v2, k2, outerMaster, slotInMaster, screen, outerInst]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screen.id, set.id, outerMaster.id]
    const editor = makeEditor(doc)
    const authored = editor.authoredDocument
    const nestedToggle = Object.values(authored.nodes).find(
      n => n.instanceOrigin?.owner === outerInst.id && n.instanceOrigin?.key === 'toggle',
    )
    expect(nestedToggle).toBeDefined()
    expect(nestedToggle?.instance?.componentId).toBe(v2.id)

    const targetState: PrototypeState = {
      current: screen.id,
      history: [],
      overlays: [],
      values: {},
      transitionMs: 250,
      transition: { from: v1.id, to: v2.id, magicMove: [], dissolveStart: [], dissolveEnd: [], frameDelta: [120, 0] },
      changeToTransition: {
        root: screen.id,
        fromStates: { [`${outerInst.id}::toggle`]: v1.id },
        serial: 1,
      },
    }

    const delta = resolveSmartAnimateDragDelta(authored, targetState, nestedToggle!.id)
    expect(delta).toBeDefined()
    expect(delta?.[0]).toBeCloseTo(0, 5)
    expect(delta?.[1]).toBeCloseTo(60, 5)
  })

  test('4. selectDragBranchCandidate rejects non-finite dx/dy even with a single candidate', () => {
    const state: PrototypeState = { current: 'f2', history: [], overlays: [], values: {}, transitionMs: 200 }
    const single: DragBranchCandidate = { targetState: state, axis: 'x', sign: 1, distance: 100 }
    expect(selectDragBranchCandidate([single], Number.NaN, Number.NaN)).toBeUndefined()
    expect(selectDragBranchCandidate([single], Number.POSITIVE_INFINITY, 0)).toBeUndefined()
    expect(selectDragBranchCandidate([single], 0, Number.NEGATIVE_INFINITY)).toBeUndefined()
    expect(selectDragBranchCandidate([single], 12, 0)).toBe(single)
  })
})

// ===========================================================================
// Issue #8024: clipboard-export.ts
// ===========================================================================
describe('#8024 clipboard-export.ts', () => {
  function setupClipboardDoc(uiMode: 'figma' | 'sketch' = 'figma') {
    const doc = blank('Clipboard export #8024')
    delete doc.colorManagement
    const hiddenGroup = node('group', 0, 0, 120, 80)
    hiddenGroup.visible = false
    const hiddenChild = node('rectangle', 10, 10, 100, 60)
    hiddenChild.name = 'HiddenChild'
    hiddenChild.visible = true
    hiddenChild.fills = [paint('#2563eb')]
    hiddenGroup.children = [hiddenChild.id]

    const visibleBox = node('rectangle', 200, 0, 120, 60)
    visibleBox.name = 'VisibleBox'
    visibleBox.visible = true
    visibleBox.fills = [paint('#00aa55')]

    doc.nodes = {
      [hiddenGroup.id]: hiddenGroup,
      [hiddenChild.id]: hiddenChild,
      [visibleBox.id]: visibleBox,
    }
    doc.pages[0].children = [hiddenGroup.id, visibleBox.id]
    const editor = makeEditor(doc)
    interfacePreference.set({ locale: 'en', uiMode })
    const write = vi.fn(async (_payload: { text?: string; svg?: string }) => ({ status: 'ok' as const }))
    installTestGlobals({ window: { coreDesktop: { version: 1, clipboard: { write } } } })
    const notify = vi.spyOn(editor, 'notify')
    return { editor, hiddenGroup, hiddenChild, visibleBox, write, notify }
  }

  test.each(['css', 'css-all', 'html', 'tailwind', 'swiftui', 'compose'] as const)(
    '1. %s blocks layers inside hidden parent groups and writes 0 times to clipboard',
    async (format) => {
      const { editor, hiddenChild, write, notify } = setupClipboardDoc('figma')
      editor.select([hiddenChild.id])
      await copySelectionAsset(editor, format)
      expect(write).not.toHaveBeenCalled()
      expect(notify).toHaveBeenCalledWith(
        expect.stringMatching(/visible/i),
        expect.objectContaining({ key: 'cssNoVisibleLayers' }),
      )
    },
  )

  test('1b. mixed visible + hidden-ancestor selection exports only visible layers', async () => {
    const { editor, hiddenChild, visibleBox, write } = setupClipboardDoc('figma')
    editor.select([hiddenChild.id, visibleBox.id])
    for (const format of ['css', 'html', 'tailwind'] as const) {
      write.mockClear()
      await copySelectionAsset(editor, format)
      expect(write).toHaveBeenCalledOnce()
      const written = String(write.mock.calls[0]?.[0]?.text ?? '')
      expect(written).toContain('#00aa55')
      expect(written).not.toContain('#2563eb')
    }
  })

  test('2. css-all honors Sketch layout dimension isolation (omits width/height in Sketch, keeps in Figma)', async () => {
    const { editor, visibleBox, write } = setupClipboardDoc('sketch')
    editor.select([visibleBox.id])
    await copySelectionAsset(editor, 'css')
    await copySelectionAsset(editor, 'css-all')
    expect(write).toHaveBeenCalledTimes(2)
    const sketchCss = String(write.mock.calls[0]?.[0]?.text ?? '')
    const sketchCssAll = String(write.mock.calls[1]?.[0]?.text ?? '')
    expect(sketchCss).not.toContain('width: 120px')
    expect(sketchCssAll).not.toContain('width: 120px')
    expect(sketchCssAll).not.toContain('height: 60px')
    expect(sketchCssAll).toContain('#00aa55')

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    write.mockClear()
    await copySelectionAsset(editor, 'css-all')
    const figmaCssAll = String(write.mock.calls[0]?.[0]?.text ?? '')
    expect(figmaCssAll).toContain('width: 120px')
    expect(figmaCssAll).toContain('height: 60px')
  })

  test('3. native clipboard cancelled status reports Copy cancelled and SVG enforces assertClipboardSize', async () => {
    const { editor, visibleBox } = setupClipboardDoc('figma')
    editor.change('add clip', draft => {
      draft.animations = [createClip(draft, draft.pages[0].id, [visibleBox.id])]
    })
    editor.select([visibleBox.id])

    const writeCancelled = vi.fn(async () => ({ status: 'cancelled' as const }))
    installTestGlobals({ window: { coreDesktop: { version: 1, clipboard: { write: writeCancelled } } } })
    vi.spyOn(assets, 'exportImage').mockResolvedValue({ name: 'box.svg', blob: new Blob(['<svg></svg>']) })

    for (const format of ['css', 'css-all', 'html', 'tailwind', 'swiftui', 'compose', 'animated-svg', 'svg'] as const) {
      await expect(copySelectionAsset(editor, format)).rejects.toThrow('Copy cancelled.')
    }

    // Oversized SVG must fail assertClipboardSize before reaching native clipboard write.
    const writeOk = vi.fn(async () => ({ status: 'ok' as const }))
    installTestGlobals({ window: { coreDesktop: { version: 1, clipboard: { write: writeOk } } } })
    const oversizedSvg = `<svg>${'a'.repeat(MAX_CLIPBOARD_BYTES + 64)}</svg>`
    vi.spyOn(assets, 'exportImage').mockResolvedValue({ name: 'huge.svg', blob: new Blob([oversizedSvg]) })
    await expect(copySelectionAsset(editor, 'svg')).rejects.toThrow(/exceeds/i)
    expect(writeOk).not.toHaveBeenCalled()
  })

  test('4. cssCopyNotice matches warning codes case-insensitively', () => {
    expect(cssCopyNotice(['GRADIENT_LOSS'], true)).toContain('gradients')
    expect(cssCopyNotice(['gradient_loss'], true)).toContain('gradients')
    expect(cssCopyNotice(['gradient_loss'], true)).not.toContain('effects')
    expect(cssCopyNotice(['textOverflow'], true)).toContain('typography')
    expect(cssCopyNotice(['textOverflow'], true)).not.toContain('effects')
    expect(cssCopyNotice(['borderStroke'], false)).toContain('边框')
    expect(cssCopyNotice(['approximate_html'], true)).not.toContain('effects')
  })
})

// ===========================================================================
// Issue #8025: typography-advanced.ts
// ===========================================================================
describe('#8025 typography-advanced.ts', () => {
  const specByTag = (tag: string) => OPENTYPE_GROUPS.flatMap(g => g.items).find(s => s.tag === tag)!

  test('1. openTypeGroupsForFont returns empty for fonts with only non-panel GSUB features and trims blank uiName', () => {
    // Non-empty GSUB with only non-panel features returns empty instead of 19 static items.
    expect(openTypeGroupsForFont([{ tag: 'locl' }, { tag: 'ccmp' }], 'en')).toEqual([])
    // Negative control: empty features (no GSUB bytes) preserves static fallback.
    expect(openTypeGroupsForFont([], 'en')).toBe(OPENTYPE_GROUPS)
    // Blank uiName keeps localized default labels; padded uiName is trimmed.
    const blankUi = openTypeGroupsForFont([{ tag: 'liga', uiName: '   ' }], 'en')
    expect(blankUi[0]?.items[0]?.en).toBe('Standard')
    expect(blankUi[0]?.items[0]?.zh).toBe('标准连字')
    const trimmedUi = openTypeGroupsForFont([{ tag: 'liga', uiName: '  Fancy Ligatures  ' }], 'en')
    expect(trimmedUi[0]?.items[0]?.en).toBe('Fancy Ligatures')
  })

  test('2. setOpenTypeFeature drops invalid entries and deduplicates repeated tags before applying the 16-tag cap', () => {
    const liga = specByTag('liga')
    const tnum = specByTag('tnum')

    const bloatedInvalid = Array.from({ length: 16 }, () => 'not-a-valid-tag!!')
    const disabledLiga = setOpenTypeFeature(bloatedInvalid, liga, false)
    expect(disabledLiga).toEqual(['-liga'])
    expect(openTypeFeatureState(disabledLiga, 'liga', true)).toBe(false)

    const dupTags = Array.from({ length: 16 }, () => 'ss01')
    const withTnum = setOpenTypeFeature(dupTags, tnum, true)
    expect(withTnum).toEqual(['ss01', 'tnum'])
    expect(openTypeFeatureState(withTnum, 'tnum', false)).toBe(true)
  })

  test('3. buildTextPathPolyline clamps subdivisions to [1, 256] and fails closed on non-finite coordinates', () => {
    const curve: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 100 },
        { id: 'v1', x: 120, y: 100 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 40, y: 0 }, c2: { x: 80, y: 0 } }],
      fillRule: 'nonzero',
    }
    expect(buildTextPathPolyline(curve, false, 24).totalLength).toBeGreaterThan(120)
    expect(buildTextPathPolyline(curve, false, 0).totalLength).toBeGreaterThanOrEqual(120)
    expect(buildTextPathPolyline(curve, false, -4).totalLength).toBeGreaterThanOrEqual(120)
    expect(buildTextPathPolyline(curve, false, Number.NaN).totalLength).toBeGreaterThan(120)
    const bounded = buildTextPathPolyline(curve, false, 50000)
    expect(bounded.points.length).toBeLessThanOrEqual(257)
    expect(bounded.totalLength).toBeGreaterThan(120)

    const badCurve: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 120, y: 0 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: Number.NaN, y: 0 }, c2: { x: 80, y: 0 } }],
      fillRule: 'nonzero',
    }
    expect(buildTextPathPolyline(badCurve, false)).toEqual({ points: [], distances: [], totalLength: 0, closed: false })
  })

  test('4. sampleTextPathAtDistance skips duplicate vertices and projectPointOntoTextPathPolyline fails closed on zero-length polylines', () => {
    const dummyNetwork: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    const dupStartPoly: TextPathPolyline = {
      points: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 }],
      distances: [0, 0, 100],
      totalLength: 100,
      closed: false,
    }
    const sample = sampleTextPathAtDistance(dummyNetwork, 0, 20, false, dupStartPoly)
    expect(sample).not.toBeNull()
    expect(sample?.tangent).toEqual({ x: 1, y: 0 })
    expect(sample?.normalVec).toEqual({ x: 0, y: 1 })
    expect(sample?.baselinePoint).toEqual({ x: 0, y: 20 })

    const degeneratePoly: TextPathPolyline = {
      points: [{ x: 10, y: 10 }, { x: 10, y: 10 }],
      distances: [0, 0],
      totalLength: 0,
      closed: false,
    }
    expect(projectPointOntoTextPathPolyline(degeneratePoly, { x: 20, y: 30 })).toBeNull()
  })
})

// ===========================================================================
// Issue #8026: sketch-library-links.ts
// ===========================================================================
describe('#8026 sketch-library-links.ts', () => {
  test('1. uppercase UUID library resolves librarySource, visitSketchSource, and clears componentIds/nodeMap on unlink', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const upperLibId = 'CCCCCCCC-3333-4333-8333-333333333333'
    const doc = blank('Uppercase Sketch Library')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    const libPage = { id: uid(), name: 'External Symbols', background: '#ffffff', children: [] as string[] }
    const sym = node('frame', 0, 0, 100, 40)
    sym.name = 'PrimaryButton'
    sym.component = { variants: {}, properties: {} }
    setSketchNodeBinding(doc, sym, 'sketchForeignLibraryID', upperLibId)
    const symMapped = node('frame', 150, 0, 100, 40)
    symMapped.name = 'SecondaryButton'
    symMapped.component = { variants: {}, properties: {} }
    setSketchNodeBinding(doc, symMapped, 'sketchForeignLibraryID', upperLibId)
    libPage.children.push(sym.id, symMapped.id)

    const inst = node('frame', 20, 20, 100, 40)
    inst.instance = { componentId: sym.id, overrides: {}, propertyValues: {} }
    doc.nodes = { [sym.id]: sym, [symMapped.id]: symMapped, [inst.id]: inst }
    doc.pages[0].children = [inst.id]
    doc.pages.push(libPage)
    sys.libraries[upperLibId] = {
      name: 'Brand Kit',
      version: 1,
      digest: 'digest-upper',
      pageId: libPage.id,
      componentIds: [sym.id, symMapped.id],
      nodeMap: { 'remote-sym-mapped': symMapped.id },
    }

    const editor = makeEditor(doc)
    const srcFile = new File(['{}'], 'brand-kit.sketch')
    registerLibrarySource(editor, upperLibId, srcFile)

    // assetLink returns lowercase library ID from sketchForeignLibraryID.
    const symLink = assetLink(editor.authoredDocument, 'symbols', sym.id)!
    expect(symLink.library).toBe(upperLibId.toLowerCase())
    expect(librarySource(editor, upperLibId)?.file).toBe(srcFile)
    expect(librarySource(editor, symLink.library)?.file).toBe(srcFile)

    const edit = vi.fn()
    const notify = vi.spyOn(editor, 'notify')
    const unbind = bindLibraryActions(editor, { edit, visit: vi.fn() })
    expect(visitSketchSource(editor, sym.id, inst.id)).toBe(true)
    expect(edit).toHaveBeenCalledOnce()
    expect(notify).not.toHaveBeenCalled()
    unbind()

    // Unlink with lowercase link.library clears uppercase library record's componentIds.
    const unlinked = unlinkAsset(editor, editor.authoredDocument, symLink)
    expect(unlinked).toBe(sym.id)
    expect(editor.authoredDocument.designSystem?.libraries[upperLibId]?.componentIds).not.toContain(sym.id)
    expect(editor.undoLabel).toBe('Unlink from Library')
    expect(editor.state.message).toBe('"PrimaryButton" was moved to the Components page')

    // Unlinking nodeMap-backed symbol with lowercase link.library also clears nodeMap & componentIds.
    const mappedLink = { library: upperLibId.toLowerCase(), category: 'symbols' as const, id: symMapped.id }
    expect(unlinkAsset(editor, editor.authoredDocument, mappedLink)).toBe(symMapped.id)
    expect(editor.authoredDocument.designSystem?.libraries[upperLibId]?.componentIds).not.toContain(symMapped.id)
    expect(editor.authoredDocument.designSystem?.libraries[upperLibId]?.nodeMap['remote-sym-mapped']).toBeUndefined()
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  })

  test('2. unlinkAsset enforces readOnly, commitPendingEdits, effective ancestor lock on updateFrom, and localized undo label', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const libId = 'lib-lock-test'
    const styleKey = `${libId}/card`
    const buildLayerDoc = () => {
      const doc = blank('Unlink guards')
      doc.schemaVersion = 26
      const sys = (doc.designSystem = emptySystem())
      sys.styles[styleKey] = { kind: 'paint', name: 'Card', value: [paint('#ff0000')], strokes: [], effects: [] }
      const lockedParent = node('frame', 0, 0, 200, 200)
      lockedParent.locked = true
      const lockedBox = node('rectangle', 10, 10, 80, 50)
      lockedBox.locked = false
      lockedBox.fills = [paint('#00ff00')]
      lockedBox.styleRefs = { fills: styleKey }
      lockedBox.sketchLayerStyleOverridden = true
      lockedParent.children = [lockedBox.id]

      const unlockedBox = node('rectangle', 220, 10, 80, 50)
      unlockedBox.fills = [paint('#0000ff')]
      unlockedBox.styleRefs = { fills: styleKey }
      unlockedBox.sketchLayerStyleOverridden = true

      doc.nodes = { [lockedParent.id]: lockedParent, [lockedBox.id]: lockedBox, [unlockedBox.id]: unlockedBox }
      doc.pages[0].children = [lockedParent.id, unlockedBox.id]
      return { doc, lockedBox, unlockedBox }
    }

    const { doc, lockedBox, unlockedBox } = buildLayerDoc()
    const editor = makeEditor(doc)
    const link = assetLink(editor.authoredDocument, 'layer', styleKey)!

    // Locked ancestor blocks updateFrom unlink.
    expect(unlinkAsset(editor, editor.authoredDocument, link, lockedBox.id)).toBeUndefined()
    expect(editor.authoredDocument.nodes[lockedBox.id].sketchLayerStyleOverridden).toBe(true)
    expect(Object.keys(editor.authoredDocument.designSystem!.styles)).toEqual([styleKey])

    // Read-only editor blocks unlink.
    editor.setMutationRestriction('Read-only test')
    expect(unlinkAsset(editor, editor.authoredDocument, link, unlockedBox.id)).toBeUndefined()
    editor.setMutationRestriction(undefined)

    // Failing pending edit blocks unlink.
    const unregisterFail = registerPendingEdit(editor, { dirty: () => true, commit: () => false })
    expect(unlinkAsset(editor, editor.authoredDocument, link, unlockedBox.id)).toBeUndefined()
    unregisterFail()

    // Succeeding unlink in English uses English undo title and preserves lockedBox styleRef untouched.
    const createdId = unlinkAsset(editor, editor.authoredDocument, link, unlockedBox.id)
    expect(createdId).toBeTruthy()
    expect(editor.undoLabel).toBe('Unlink from Library')
    expect(editor.state.message).toBe('Unlink from Library')
    expect(editor.authoredDocument.nodes[unlockedBox.id].styleRefs?.fills).toBe(createdId)
    expect(editor.authoredDocument.nodes[lockedBox.id].styleRefs?.fills).toBe(styleKey)
  })

  test('3. color variable unlink protects locked consumers and migrates style bindings, variable aliases, and prototype refs', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const libId = 'lib-color-8026'
    const colorVarId = `${libId}/primary`
    const doc = blank('Color variable unlink')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections[`${libId}/Colors`] = { name: 'Lib Colors', modes: ['Light'], defaultMode: 'Light' }
    sys.collections['local-sem'] = { name: 'Semantic', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes[`${libId}/Colors`] = 'Light'
    sys.activeModes['local-sem'] = 'Light'
    sys.variables[colorVarId] = {
      name: 'Brand/Primary',
      collection: `${libId}/Colors`,
      kind: 'color',
      values: { Light: '#2563eb' },
    }
    sys.variables['sem-alias'] = {
      name: 'Semantic/Primary',
      collection: 'local-sem',
      kind: 'color',
      values: { Light: { alias: colorVarId } },
    }
    sys.styles['local-style'] = {
      kind: 'paint',
      name: 'Local Fill',
      value: [paint('#2563eb')],
      bindings: { 'fills.0.color': colorVarId },
    }

    const screen = node('frame', 0, 0, 300, 300)
    const unlockedConsumer = node('rectangle', 10, 10, 60, 40)
    unlockedConsumer.fills = [paint('#2563eb')]
    unlockedConsumer.bindings = { 'fills.0.color': colorVarId }

    const lockedConsumer = node('rectangle', 80, 10, 60, 40)
    lockedConsumer.locked = true
    lockedConsumer.fills = [paint('#2563eb')]
    lockedConsumer.bindings = { 'fills.0.color': colorVarId }

    const lockedFrame = node('frame', 10, 70, 100, 60)
    lockedFrame.locked = true
    const lockedChildConsumer = node('rectangle', 10, 10, 40, 30)
    lockedChildConsumer.fills = [paint('#2563eb')]
    lockedChildConsumer.bindings = { 'fills.0.color': colorVarId }
    lockedFrame.children = [lockedChildConsumer.id]

    screen.children = [unlockedConsumer.id, lockedConsumer.id, lockedFrame.id]
    doc.nodes = {
      [screen.id]: screen,
      [unlockedConsumer.id]: unlockedConsumer,
      [lockedConsumer.id]: lockedConsumer,
      [lockedFrame.id]: lockedFrame,
      [lockedChildConsumer.id]: lockedChildConsumer,
    }
    doc.pages[0].children = [screen.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [unlockedConsumer.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            target: colorVarId,
            value: '#1d4ed8',
          }],
        }],
      },
    }

    const editor = makeEditor(doc)
    const link = assetLink(editor.authoredDocument, 'color', colorVarId)!
    const newSwatchId = unlinkAsset(editor, editor.authoredDocument, link)
    expect(newSwatchId).toBeTruthy()
    expect(newSwatchId).not.toBe(colorVarId)

    const after = editor.authoredDocument
    expect(after.nodes[unlockedConsumer.id].bindings?.['fills.0.color']).toBe(newSwatchId)
    expect(after.nodes[lockedConsumer.id].bindings?.['fills.0.color']).toBe(colorVarId)
    expect(after.nodes[lockedChildConsumer.id].bindings?.['fills.0.color']).toBe(colorVarId)
    expect(after.designSystem?.styles['local-style']?.bindings?.['fills.0.color']).toBe(newSwatchId)
    expect(after.designSystem?.variables['sem-alias']?.values.Light).toEqual({ alias: newSwatchId })
    expect(after.prototype?.interactions[unlockedConsumer.id]?.[0]?.actions[0]?.target).toBe(newSwatchId)
    expect(validateDocument(after)).toBeTruthy()
  })
})

// ===========================================================================
// Issue #8027: home-organization.ts
// ===========================================================================
describe('#8027 home-organization.ts', () => {
  test('1. prototype-key IDs remain visible in Drafts and __proto__/constructor/prototype are rejected', () => {
    const entries: HomeListEntry[] = [
      { id: 'toString', name: 'ToString Draft', updatedAt: 3, deleted: false },
      { id: 'constructor', name: 'Constructor Draft', updatedAt: 2, deleted: false },
      { id: 'normal-draft', name: 'Normal Draft', updatedAt: 1, deleted: false },
    ]
    const org: HomeOrganization = { folders: [{ id: 'f1', name: 'Work' }], membership: {}, starred: [] }
    const drafts = visibleHomeEntries(entries, {
      section: 'drafts',
      query: '',
      format: 'all',
      sort: 'updated',
      direction: 'desc',
      organization: org,
      locale: 'en',
    })
    expect(drafts.map(e => e.id)).toEqual(['toString', 'constructor', 'normal-draft'])

    const parsed = parseHomeOrganization({
      folders: [
        { id: '__proto__', name: 'BadProto' },
        { id: 'constructor', name: 'BadCtor' },
        { id: 'prototype', name: 'BadPrototype' },
        { id: 'toString', name: 'BadToString' },
        { id: 'f1', name: 'Good' },
      ],
      membership: { '__proto__': 'f1', constructor: 'f1', doc1: 'f1' },
      starred: ['__proto__', 'constructor', 'toString', 'doc1'],
      pinnedFolders: ['__proto__', 'f1'],
      pinnedDocuments: ['prototype', 'doc1'],
    })
    expect(parsed.folders).toEqual([{ id: 'f1', name: 'Good' }])
    expect(parsed.membership).toEqual({ doc1: 'f1' })
    expect(parsed.starred).toEqual(['doc1'])
    expect(parsed.pinnedFolders).toEqual(['f1'])
    expect(parsed.pinnedDocuments).toEqual(['doc1'])

    const moved = moveHomeEntries(org, ['__proto__', 'constructor', 'doc1'], 'f1')
    expect(Object.getPrototypeOf(moved.membership)).toBe(Object.prototype)
    expect(Object.keys(moved.membership)).toEqual(['doc1'])
  })

  test('2. saveHomeOrganization catches storage QuotaExceededError and returns false', () => {
    const throwingStorage = {
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      },
    }
    expect(saveHomeOrganization(throwingStorage, { folders: [], membership: {}, starred: [] })).toBe(false)
  })

  test('3. nextHomeSelection supports expanding, shrinking, and reversing Shift+Click ranges and clears anchor when empty', () => {
    const ordered = ['a', 'b', 'c', 'd']
    const s1 = nextHomeSelection([], ordered, 'a', false, null)
    expect(s1).toEqual({ selected: ['a'], anchor: 'a' })

    const s2 = nextHomeSelection(s1.selected, ordered, 'd', true, s1.anchor)
    expect(s2).toEqual({ selected: ['a', 'b', 'c', 'd'], anchor: 'a' })

    // Shrinking range from [a..d] back to [a..b] deselects c and d.
    const s3 = nextHomeSelection(s2.selected, ordered, 'b', true, s2.anchor)
    expect(s3).toEqual({ selected: ['a', 'b'], anchor: 'a' })

    // Reversing across anchor c: [a..c] then [c..d].
    const r1 = nextHomeSelection([], ordered, 'c', false, null)
    const r2 = nextHomeSelection(r1.selected, ordered, 'a', true, r1.anchor)
    expect(r2).toEqual({ selected: ['a', 'b', 'c'], anchor: 'c' })
    const r3 = nextHomeSelection(r2.selected, ordered, 'd', true, r2.anchor)
    expect(r3).toEqual({ selected: ['c', 'd'], anchor: 'c' })

    // Deselecting the last selected item clears anchor to null.
    const cleared = nextHomeSelection(['a'], ordered, 'a', false, 'a')
    expect(cleared).toEqual({ selected: [], anchor: null })
  })

  test('4. visibleHomeEntries in projects root (folderId: null) returns all documents in valid folders', () => {
    let org: HomeOrganization = { folders: [], membership: {}, starred: [] }
    org = createHomeFolder(org, 'Project A', 'f1')
    org = createHomeFolder(org, 'Project B', 'f2')
    org = moveHomeEntries(org, ['doc-in-f1'], 'f1')
    org = moveHomeEntries(org, ['doc-in-f2'], 'f2')
    org.membership['doc-orphan'] = 'missing-folder'

    const entries: HomeListEntry[] = [
      { id: 'doc-in-f1', name: 'In F1', updatedAt: 30, deleted: false },
      { id: 'doc-in-f2', name: 'In F2', updatedAt: 20, deleted: false },
      { id: 'doc-draft', name: 'Draft', updatedAt: 40, deleted: false },
      { id: 'doc-orphan', name: 'Orphan', updatedAt: 50, deleted: false },
      { id: 'doc-trashed', name: 'Trashed', updatedAt: 60, deleted: true },
    ]
    const allProjects = visibleHomeEntries(entries, {
      section: 'projects',
      folderId: null,
      query: '',
      format: 'all',
      sort: 'updated',
      direction: 'desc',
      organization: org,
      locale: 'en',
    })
    expect(allProjects.map(e => e.id)).toEqual(['doc-in-f1', 'doc-in-f2'])

    const onlyF1 = visibleHomeEntries(entries, {
      section: 'projects',
      folderId: 'f1',
      query: '',
      format: 'all',
      sort: 'updated',
      direction: 'desc',
      organization: org,
      locale: 'en',
    })
    expect(onlyF1.map(e => e.id)).toEqual(['doc-in-f1'])
  })

  test('5. deleteHomeFolder preserves reference on no-op and never creates self-loops or cycles on cyclic folders', () => {
    const org = createHomeFolder({ folders: [], membership: {}, starred: [] }, 'Alpha', 'f1')
    expect(deleteHomeFolder(org, 'nonexistent')).toBe(org)

    // 2-node cycle A <-> B: deleting A promotes B to root (no self-loop B -> B).
    const cyclic2: HomeOrganization = {
      folders: [
        { id: 'A', name: 'A', parentId: 'B' },
        { id: 'B', name: 'B', parentId: 'A' },
      ],
      membership: {},
      starred: [],
    }
    const after2 = deleteHomeFolder(cyclic2, 'A')
    expect(after2.folders).toEqual([{ id: 'B', name: 'B' }])

    // 3-node cycle A -> C -> B -> A: deleting A yields acyclic B (root) and C -> B.
    const cyclic3: HomeOrganization = {
      folders: [
        { id: 'A', name: 'A', parentId: 'C' },
        { id: 'B', name: 'B', parentId: 'A' },
        { id: 'C', name: 'C', parentId: 'B' },
      ],
      membership: {},
      starred: [],
    }
    const after3 = deleteHomeFolder(cyclic3, 'A')
    expect(after3.folders).toEqual([
      { id: 'B', name: 'B' },
      { id: 'C', name: 'C', parentId: 'B' },
    ])
  })
})
