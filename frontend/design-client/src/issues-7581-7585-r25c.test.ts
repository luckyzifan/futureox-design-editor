// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { compositorSpecialization, specializeWgslEntry } from './kernel/gpu/wgsl-specialization'
import {
  collectRotationGestureObstacles,
  rotationCompositePlan,
  rotationSourcePlan,
} from './rotation-source-preview'
import { assembleFigPrototype } from './fig-prototype'
import { effectivePrototypeInteractions, prototypeEvent, initialPrototype } from './prototype'
import { resolvePrototypeInteractionKey } from './prototype-key-bindings'
import {
  pastePreviewDesignLayers,
  previewSnapshotToDocument,
} from './preview-design-layers'
import type { PreviewLayerSnapshot } from './code-preview-source'
import {
  acceptCanvasColor,
  applySampledColorToNode,
  pickSelectionColor,
  previewSampledColorOnSelection,
  requestScreenColor,
} from './canvas-color-picker'
import { rememberPaintChannel } from './eyedropper-target'
import { Editor } from './engine'
import * as Components from './components'
import { scene } from './geometry'
import { emptySystem } from './design-system'
import { resourceLimits } from './resource-budget'
import { blank, effect, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode } from './model'
import { validate_document_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function assertRustValid(doc: DesignDocument) {
  validateDocument(doc)
  const raw = validate_document_json(JSON.stringify(doc))
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (parsed && typeof parsed === 'object' && 'ok' in parsed && parsed.ok === false) {
    throw new Error(`Rust kernel rejected document: ${JSON.stringify(parsed)}`)
  }
}

describe('#7581 GPU WGSL shader specialization', () => {
  test('overrideLocal rejects compound initializers instead of silently dropping arithmetic or casts', () => {
    const mk = (stmt: string) => `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn helper()->i32{${stmt}return m;}
@fragment fn main()->@location(0) vec4<f32>{return vec4<f32>(f32(helper()));}
`
    expect(() => specializeWgslEntry(mk('let m = MODE + 1;'), 'main', [{ kind: 'override', name: 'MODE', value: 2 }]))
      .toThrow(/cannot bind MODE/)
    expect(() => specializeWgslEntry(mk('let m = u32(MODE);'), 'main', [{ kind: 'override', name: 'MODE', value: 2 }]))
      .toThrow(/cannot bind MODE/)
    expect(() => specializeWgslEntry(mk('let m = select(0, 1, MODE == 2);'), 'main', [{ kind: 'override', name: 'MODE', value: 2 }]))
      .toThrow(/cannot bind MODE/)
    expect(() => specializeWgslEntry(mk('let m = select(i32(u(4).x), MODE, MODE >= 0);'), 'main', [{ kind: 'override', name: 'MODE', value: -1 }]))
      .toThrow(/cannot bind MODE/)

    // Positive controls: exact pure assignment, typed assignment, and non-negative guarded select.
    const exact = specializeWgslEntry(mk('let m = MODE;'), 'main', [{ kind: 'override', name: 'MODE', value: 2 }])
    expect(exact?.entryPoint).toBe('main_MODE2')
    expect(exact?.code).toContain('let m=2;return m;')

    const typed = specializeWgslEntry(mk('let m: i32 = MODE;'), 'main', [{ kind: 'override', name: 'MODE', value: 2 }])
    expect(typed?.code).toContain('let m:i32=2;return m;')

    const guarded = specializeWgslEntry(mk('let m = select(i32(u(4).x), MODE, MODE >= 0);'), 'main', [{ kind: 'override', name: 'MODE', value: 2 }])
    expect(guarded?.code).toContain('let m=2;return m;')
  })

  test('single-argument function call specialization keeps closing parenthesis', () => {
    const src = `
fn onlyMode(mode:i32)->i32{if (mode == 0) { return 42; } return 1;}
@fragment fn main()->@location(0) vec4<f32>{let v = onlyMode(0);return vec4<f32>(f32(v));}
`
    const res = specializeWgslEntry(src, 'main', [{ kind: 'argument', fn: 'onlyMode', variable: 'mode', value: 0 }])
    expect(res?.entryPoint).toBe('main_mode0')
    expect(res?.code).toContain('let v = onlyMode_mode0();')
    expect(res?.code).not.toContain('onlyMode_mode0(;')
    expect(res?.code).toContain('fn onlyMode_mode0()->i32{let mode=0;')
  })

  test('standard WGSL parenthesis-free if statements parse and prune accurately', () => {
    const src = `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn foo(x:f32)->vec4<f32>{return vec4<f32>(x);}
fn bar(x:f32)->vec4<f32>{return vec4<f32>(x * 2.);}
fn shade(x:f32)->vec4<f32>{
  let mode = MODE;
  if mode == 1 { return foo(x); }
  else if (mode == 2) && (u(1).x > 0.5) { return bar(x); }
  else { return vec4<f32>(0.); }
}
@fragment fn main()->@location(0) vec4<f32>{return shade(1.);}
`
    const m1 = specializeWgslEntry(src, 'main', [{ kind: 'override', name: 'MODE', value: 1 }])
    expect(m1?.code).toContain('return foo(x);')
    expect(m1?.code.slice(src.length)).not.toContain('return bar(x);')

    const m2 = specializeWgslEntry(src, 'main', [{ kind: 'override', name: 'MODE', value: 2 }])
    expect(m2?.code.slice(src.length)).toContain('if (mode == 2) && (u(1).x > 0.5) { return bar(x); }')
    expect(m2?.code.slice(src.length)).not.toContain('return foo(x);')
  })

  test('negative integer suffix uses valid WGSL identifier and multi-constants specialize or safely fall back', () => {
    const src = `
override MODE:i32=-1;
override EXTRA:i32=0;
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if mode == 19 { return min(b, s); } return s + b;}
fn shade()->vec4<f32>{
  let m = MODE;
  let e = EXTRA;
  if m == -1 { return over(vec4<f32>(1.), vec4<f32>(2.), 0); }
  if m == 1 && e == 2 { return over(vec4<f32>(3.), vec4<f32>(4.), 0); }
  return vec4<f32>(0.);
}
@fragment fn main()->@location(0) vec4<f32>{return shade();}
`
    const comp = compositorSpecialization(src, [
      { entryPoint: 'main', constants: { MODE: -1 } },
      { entryPoint: 'main', constants: { MODE: 1, EXTRA: 2 } },
    ])
    expect(comp.entries).toBe(2)
    const negEntry = comp.entry('main', { MODE: -1 })
    expect(negEntry.entryPoint).toBe('main_MODEn1_mode0')
    expect(negEntry.entryPoint).toMatch(/^[A-Za-z_]\w*$/)
    expect(negEntry.constants).toBeUndefined()

    const multiEntry = comp.entry('main', { MODE: 1, EXTRA: 2 })
    expect(multiEntry.entryPoint).toBe('main_EXTRA2_MODE1_mode0')
    expect(multiEntry.constants).toBeUndefined()
    // Key-order independent lookup.
    expect(comp.entry('main', { EXTRA: 2, MODE: 1 })).toEqual(multiEntry)

    // Unbindable second override in compositorSpecialization falls back cleanly to generic entry.
    const unbindable = `
override MODE:i32=-1;
override EXTRA:i32=0;
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{return s+b;}
fn shade()->vec4<f32>{let m = MODE; let e = EXTRA + 1; return vec4<f32>(f32(m + e));}
@fragment fn main()->@location(0) vec4<f32>{return shade();}
`
    const fallback = compositorSpecialization(unbindable, [
      { entryPoint: 'main', constants: { MODE: 1, EXTRA: 2 } },
    ])
    expect(fallback.entries).toBe(0)
    expect(fallback.entry('main', { MODE: 1, EXTRA: 2 })).toEqual({
      entryPoint: 'main',
      constants: { MODE: 1, EXTRA: 2 },
    })
  })
})

describe('#7582 canvas rotation source and composite preview', () => {
  test('rotationCompositePlan rejects overlapping child merge when union box swallows unclipped parent frame', () => {
    const doc = blank('Merge parent backdrop')
    doc.pages[0].background = '#ffffff'
    const parent = node('frame', 0, 0, 100, 100)
    parent.clip = false
    parent.fills = [paint('#ff0000')]
    const childA = node('rectangle', -80, 0, 80, 120)
    childA.fills = [paint('#0000ff')]
    const childB = node('rectangle', -20, 100, 120, 80)
    childB.fills = [paint('#00ff00')]
    const isolatedChild = node('rectangle', -80, -100, 50, 50)
    isolatedChild.fills = [paint('#111111')]
    parent.children = [childA.id, childB.id, isolatedChild.id]
    doc.nodes = { [parent.id]: parent, [childA.id]: childA, [childB.id]: childB, [isolatedChild.id]: isolatedChild }
    doc.pages[0].children = [parent.id]
    const entries = scene(doc, doc.pages[0].id)

    // A non-overlapping child strictly outside P on the white page is allowed.
    expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [isolatedChild.id], entries })).not.toBeNull()
    // Merging overlapping {A, B} yields union (-80, 0, 180, 180) which encloses red parent P (0, 0, 100, 100) -> MUST return null!
    expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [childA.id, childB.id], entries })).toBeNull()

    // Positive control: overlapping children on a uniform backdrop still merge with complete union holes.
    const cleanDoc = blank('Uniform merge')
    cleanDoc.pages[0].background = '#ffffff'
    const r1 = node('rectangle', 0, 0, 80, 80)
    const r2 = node('rectangle', 40, 40, 80, 80)
    cleanDoc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    cleanDoc.pages[0].children = [r1.id, r2.id]
    const merged = rotationCompositePlan({
      document: cleanDoc,
      pageId: cleanDoc.pages[0].id,
      ids: [r1.id, r2.id],
      entries: scene(cleanDoc, cleanDoc.pages[0].id),
    })
    expect(merged).not.toBeNull()
    expect(merged!.sprites).toHaveLength(1)
    expect(merged!.sprites[0].box).toEqual({ x: 0, y: 0, width: 120, height: 120 })
    expect(merged!.sprites[0].holes).toEqual([{ box: { x: 0, y: 0, width: 120, height: 120 }, color: '#ffffff' }])
  })

  test('rotationCompositePlan rejects mask:true root, subtree with mask:true, and visible mask siblings', () => {
    const mask = node('rectangle', 20, 20, 80, 80)
    mask.mask = true
    const maskedSibling = node('rectangle', 200, 20, 80, 80)
    const doc = blank('Top-level mask')
    doc.pages[0].background = '#ffffff'
    doc.nodes = { [mask.id]: mask, [maskedSibling.id]: maskedSibling }
    doc.pages[0].children = [mask.id, maskedSibling.id]
    const entries = scene(doc, doc.pages[0].id)

    expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [mask.id], entries })).toBeNull()
    expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [maskedSibling.id], entries })).toBeNull()

    // Group containing a visible mask descendant must also be rejected.
    const grp = node('group', 0, 0, 100, 100)
    const innerMask = node('rectangle', 10, 10, 40, 40)
    innerMask.mask = true
    const innerFill = node('rectangle', 10, 10, 60, 60)
    grp.children = [innerMask.id, innerFill.id]
    const grpDoc = blank('Subtree mask')
    grpDoc.pages[0].background = '#ffffff'
    grpDoc.nodes = { [grp.id]: grp, [innerMask.id]: innerMask, [innerFill.id]: innerFill }
    grpDoc.pages[0].children = [grp.id]
    expect(rotationCompositePlan({
      document: grpDoc,
      pageId: grpDoc.pages[0].id,
      ids: [grp.id],
      entries: scene(grpDoc, grpDoc.pages[0].id),
    })).toBeNull()

    // Negative control: hidden mask does not block unrelated sibling.
    mask.visible = false
    const visibleOnlyEntries = scene(doc, doc.pages[0].id)
    expect(rotationCompositePlan({
      document: doc,
      pageId: doc.pages[0].id,
      ids: [maskedSibling.id],
      entries: visibleOnlyEntries,
    })).not.toBeNull()
  })

  test('collectRotationGestureObstacles includes stationary sibling shadow and outer stroke extents', () => {
    const doc = blank('Shadow obstacle')
    doc.pages[0].background = '#ffffff'
    const movingRect = node('rectangle', 0, 0, 100, 100)
    movingRect.fills = [paint('#3b82f6')]
    const shadowedSib = node('rectangle', 130, 0, 100, 100)
    shadowedSib.fills = [paint('#10b981')]
    shadowedSib.effects = [{ ...effect('shadow'), radius: 25, spread: 15, x: -20, y: 0 }]
    doc.nodes = { [movingRect.id]: movingRect, [shadowedSib.id]: shadowedSib }
    doc.pages[0].children = [movingRect.id, shadowedSib.id]

    const listed = scene(doc, doc.pages[0].id)
    const center = { x: 50, y: 50 }
    const candidateBox = { x: 0, y: 0, width: 100, height: 100 }
    const obs = collectRotationGestureObstacles(doc.nodes, listed, [movingRect.id], candidateBox, center)
    expect(obs).not.toBeNull()
    expect(obs!.others.length).toBe(4)

    const plan = rotationSourcePlan({
      node: movingRect,
      world: movingRect.transform,
      others: obs!.others,
      center,
      degrees: 30,
      pageBackground: '#ffffff',
      documentSpace: 'srgb',
      parent: null,
      grid: false,
      checkerboard: false,
      pixelPreview: false,
    })
    expect(plan).toBeNull()

    // Negative control: unshadowed sibling outside sweep radius stays culled and rotationSourcePlan succeeds.
    shadowedSib.effects = []
    const cleanListed = scene(doc, doc.pages[0].id)
    const cleanObs = collectRotationGestureObstacles(doc.nodes, cleanListed, [movingRect.id], candidateBox, center)
    expect(cleanObs!.others.length).toBe(0)
    expect(rotationSourcePlan({
      node: movingRect,
      world: movingRect.transform,
      others: cleanObs!.others,
      center,
      degrees: 30,
      pageBackground: '#ffffff',
      documentSpace: 'srgb',
      parent: null,
      grid: false,
      checkerboard: false,
      pixelPreview: false,
    })).not.toBeNull()
  })
})

describe('#7583 FIG prototype importer', () => {
  test('isolates modeGuidToName per variable collection so shared local GUIDs never collide', () => {
    const doc = blank('FIG mode guid isolation')
    const board = node('frame', 0, 0, 320, 240)
    board.name = '画板'
    doc.nodes = { [board.id]: board }
    doc.pages[0].children = [board.id]
    doc.designSystem = {
      ...emptySystem(),
      collections: {
        'col-theme': { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' },
        'col-density': { name: 'Density', modes: ['Compact', 'Comfortable'], defaultMode: 'Compact' },
      },
      activeModes: { 'col-theme': 'Light', 'col-density': 'Compact' },
    }
    const records = new Map<string, unknown>([
      ['10:1', {
        type: 'VARIABLE_SET',
        key: 'col-theme',
        variableSetModes: [
          { id: { sessionID: 1, localID: 0 }, name: 'Light' },
          { id: { sessionID: 1, localID: 1 }, name: 'Dark' },
        ],
      }],
      ['10:2', {
        type: 'VARIABLE_SET',
        key: 'col-density',
        variableSetModes: [
          { id: { sessionID: 1, localID: 0 }, name: 'Compact' },
          { id: { sessionID: 1, localID: 1 }, name: 'Comfortable' },
        ],
      }],
      ['1:2', {
        type: 'FRAME',
        prototypeInteractions: [{
          event: { interactionType: 'ON_CLICK' },
          actions: [
            {
              connectionType: 'SET_VARIABLE_MODE',
              targetVariableSetKey: 'col-theme',
              targetVariableModeID: { sessionID: 1, localID: 0 },
            },
            {
              connectionType: 'SET_VARIABLE_MODE',
              targetVariableSetKey: 'col-density',
              targetVariableModeID: { sessionID: 1, localID: 0 },
            },
          ],
        }],
      }],
    ])
    const imported = assembleFigPrototype(doc, records, new Map([['1:2', board.id]]))
    expect(imported.status).toBe('playable')
    expect(imported.receipts).toEqual([])
    expect(doc.prototype?.interactions[board.id][0].actions).toEqual([
      { kind: 'set-variable', targetVariableSetId: 'col-theme', targetVariableModeId: 'Light' },
      { kind: 'set-variable', targetVariableSetId: 'col-density', targetVariableModeId: 'Compact' },
    ])
    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    assertRustValid(doc)
  })

  test('preserves overlayPositionType, backdrop appearance, and close-on-click-outside for non-manual OVERLAY and SWAP_OVERLAY', () => {
    const doc = blank('FIG non-manual overlay')
    const screen = node('frame', 0, 0, 390, 844)
    const modal = node('frame', 440, 0, 300, 200)
    const swapTarget = node('frame', 800, 0, 300, 200)
    doc.nodes = { [screen.id]: screen, [modal.id]: modal, [swapTarget.id]: swapTarget }
    doc.pages[0].children = [screen.id, modal.id, swapTarget.id]
    const records = new Map<string, unknown>([
      ['1:2', {
        type: 'FRAME',
        prototypeInteractions: [
          {
            event: { interactionType: 'ON_CLICK' },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'OVERLAY',
              transitionNodeID: { sessionID: 1, localID: 3 },
              transitionType: 'DISSOLVE',
              transitionDuration: 0.2,
            }],
          },
        ],
      }],
      ['1:3', {
        type: 'FRAME',
        overlayPositionType: 'CENTER',
        overlayBackgroundInteraction: 'CLOSE_ON_CLICK_OUTSIDE',
        overlayBackgroundAppearance: {
          backgroundType: 'SOLID_COLOR',
          backgroundColor: { r: 0, g: 0, b: 0, a: 0.6 },
        },
        prototypeInteractions: [{
          event: { interactionType: 'ON_CLICK' },
          actions: [{
            connectionType: 'INTERNAL_NODE',
            navigationType: 'SWAP_OVERLAY',
            transitionNodeID: { sessionID: 1, localID: 4 },
          }],
        }],
      }],
      ['1:4', {
        type: 'FRAME',
        overlayPositionType: 'BOTTOM_RIGHT',
        overlayBackgroundInteraction: 'NONE',
        overlayBackgroundAppearance: { backgroundType: 'NONE' },
      }],
    ])
    const imported = assembleFigPrototype(doc, records, new Map([['1:2', screen.id], ['1:3', modal.id], ['1:4', swapTarget.id]]))
    expect(imported.status).toBe('playable')
    expect(imported.schemaFloor).toBeGreaterThanOrEqual(39)
    expect(doc.prototype?.interactions[screen.id][0].actions[0].overlayPosition).toEqual({
      origin: 'center',
      padding: 0,
      background: true,
      backgroundColor: '#000000',
      backgroundOpacity: 0.6,
      closeOnOutsideClick: true,
    })
    expect(doc.prototype?.interactions[modal.id][0].actions[0].overlayPosition).toEqual({
      origin: 'bottom-right',
      padding: 0,
      background: false,
      closeOnOutsideClick: false,
    })
    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    assertRustValid(doc)
  })

  test('while-hovering multi-action preserves both close-overlay and change-to revert with spring and variable fields', () => {
    const doc = blank('FIG hover multi-action')
    doc.designSystem = {
      ...emptySystem(),
      collections: { c1: { name: 'Motion', modes: ['Default'], defaultMode: 'Default' } },
      variables: {
        '20:1': { name: 'dur', collection: 'c1', kind: 'number', values: { Default: 250 } },
        '20:2': { name: 'ease', collection: 'c1', kind: 'easing', values: { Default: 'ease-out' } },
        '30:1': { name: 'brandColor', collection: 'c1', kind: 'color', values: { Default: '#ff0000' } },
      },
      activeModes: { c1: 'Default' },
    }
    const baseVariant = node('frame', 0, 0, 120, 44)
    baseVariant.component = { variants: { State: 'Default' }, properties: {} }
    const hoverVariant = node('frame', 160, 0, 120, 44)
    hoverVariant.component = { variants: { State: 'Hover' }, properties: {} }
    const tooltip = node('frame', 320, 0, 140, 40)
    doc.nodes = { [baseVariant.id]: baseVariant, [hoverVariant.id]: hoverVariant, [tooltip.id]: tooltip }
    doc.pages[0].children = [baseVariant.id, hoverVariant.id, tooltip.id]

    const records = new Map<string, unknown>([
      ['20:1', { type: 'VARIABLE', variableResolvedType: 'FLOAT' }],
      ['20:2', { type: 'VARIABLE', variableResolvedType: 'EASING' }],
      ['30:1', { type: 'VARIABLE', variableResolvedType: 'COLOR' }],
      ['1:1', {
        type: 'SYMBOL',
        prototypeInteractions: [
          {
            event: { interactionType: 'ON_HOVER', interactionMaintained: true },
            actions: [
              {
                connectionType: 'INTERNAL_NODE',
                navigationType: 'OVERLAY',
                transitionNodeID: { sessionID: 1, localID: 3 },
              },
              {
                connectionType: 'INTERNAL_NODE',
                navigationType: 'CHANGE_TO',
                transitionNodeID: { sessionID: 1, localID: 2 },
                transitionDuration: 0.3,
                easingType: 'CUSTOM_SPRING',
                easingFunction: [1, 240, 22, 0.5],
                transitionDurationVar: { value: { alias: { sessionID: 20, localID: 1 } } },
                transitionEasingVar: { value: { alias: { sessionID: 20, localID: 2 } } },
              },
            ],
          },
          {
            event: { interactionType: 'ON_CLICK' },
            actions: [{
              connectionType: 'INTERNAL_NODE',
              navigationType: 'CHANGE_TO',
              transitionNodeID: { sessionID: 1, localID: 2 },
              transitionEasingVar: { value: { alias: { sessionID: 30, localID: 1 } } },
            }],
          },
        ],
      }],
      ['1:2', { type: 'SYMBOL' }],
      ['1:3', { type: 'FRAME' }],
    ])
    const imported = assembleFigPrototype(doc, records, new Map([
      ['1:1', baseVariant.id],
      ['1:2', hoverVariant.id],
      ['1:3', tooltip.id],
    ]))
    expect(imported.status).toBe('playable')
    const hoverEvent = doc.prototype!.interactions[baseVariant.id][0]
    expect(hoverEvent.endActions).toEqual([
      { kind: 'close-overlay' },
      {
        kind: 'change-to',
        target: baseVariant.id,
        durationMs: 300,
        easingCurve: 'custom-spring',
        springPreset: 'custom',
        springParams: { mass: 1, stiffness: 240, damping: 22, initialVelocity: 0.5 },
        transitionDurationVar: '20:1',
        transitionEasingVar: '20:2',
      },
    ])
    // COLOR variable must NEVER be accepted as transitionEasingVar.
    const clickEvent = doc.prototype!.interactions[baseVariant.id][1]
    expect(clickEvent.actions[0].transitionEasingVar).toBeUndefined()

    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    assertRustValid(doc)
  })

  test('prototypeKey parses modifier combos and Delete/Home/End/PageUp/PageDown/F1-F12 while staying Rust-valid', () => {
    const doc = blank('FIG key combos')
    const start = node('frame', 0, 0, 200, 200)
    const target = node('frame', 260, 0, 200, 200)
    doc.nodes = { [start.id]: start, [target.id]: target }
    doc.pages[0].children = [start.id, target.id]
    const nav = {
      connectionType: 'INTERNAL_NODE',
      navigationType: 'NAVIGATE',
      transitionNodeID: { sessionID: 1, localID: 3 },
    }
    const keyCases: Array<[number[], string]> = [
      [[16, 65], 'Shift+A'],
      [[17, 16, 112], 'Ctrl+Shift+F1'],
      [[91, 75], 'Cmd+K'],
      [[18, 38], 'Alt+ArrowUp'],
      [[46], 'Delete'],
      [[36], 'Home'],
      [[35], 'End'],
      [[33], 'PageUp'],
      [[34], 'PageDown'],
      [[123], 'F12'],
    ]
    const records = new Map<string, unknown>([
      ['1:2', {
        type: 'FRAME',
        prototypeInteractions: [
          ...keyCases.map(([keyCodes]) => ({
            event: { interactionType: 'ON_KEY_DOWN', keyTrigger: { keyCodes, triggerDevice: 'KEYBOARD' } },
            actions: [nav],
          })),
          // Negative control: modifier-only cannot trigger on its own.
          {
            event: { interactionType: 'ON_KEY_DOWN', keyTrigger: { keyCodes: [16], triggerDevice: 'KEYBOARD' } },
            actions: [nav],
          },
        ],
      }],
      ['1:3', { type: 'FRAME' }],
    ])
    const imported = assembleFigPrototype(doc, records, new Map([['1:2', start.id], ['1:3', target.id]]))
    expect(imported.status).toBe('partial')
    expect(imported.receipts).toHaveLength(1)

    const hydrated = effectivePrototypeInteractions(doc, start.id)
    expect(hydrated.map(event => event.key)).toEqual(keyCases.map(([, expected]) => expected))
    const rawEvents = doc.prototype!.interactions[start.id]
    keyCases.forEach(([, expected], index) => {
      expect(resolvePrototypeInteractionKey(doc, start.id, rawEvents[index], index)).toBe(expected)
    })

    // Runtime trigger matches Shift+A and does NOT fire on bare A.
    const state0 = initialPrototype(doc, start.id)
    expect(prototypeEvent(doc, state0, start.id, 'key', undefined, { key: 'A' }).current).toBe(start.id)
    expect(prototypeEvent(doc, state0, start.id, 'key', undefined, { key: 'Shift+A' }).current).toBe(target.id)

    doc.schemaVersion = imported.schemaFloor as DesignDocument['schemaVersion']
    assertRustValid(doc)
  })
})

describe('#7584 code preview to design layers converter', () => {
  test('parses nested color-mix shadows, elliptical border-radius, single-side borders, root shadow/opacity, and % units', () => {
    const snapshot: PreviewLayerSnapshot = {
      width: 400,
      height: 300,
      background: '#ffffff',
      root: {
        tag: 'body',
        name: 'Preview Root',
        rect: { x: 0, y: 0, width: 400, height: 300 },
        style: {
          display: 'block',
          'background-color': '#ffffff',
          'box-shadow': '0 4px 12px color-mix(in srgb, rgba(255, 0, 0, 0.5) 50%, transparent)',
          opacity: '50%',
        },
        children: [
          {
            tag: 'div',
            name: 'EllipticalCard',
            rect: { x: 20, y: 20, width: 200, height: 60 },
            style: {
              'background-color': '#f8fafc',
              'border-radius': '10px 20px / 30px 40px',
              'border-top-width': '0px',
              'border-right-width': '0px',
              'border-bottom-width': '2px',
              'border-left-width': '0px',
              'border-bottom-color': '#e11d48',
              'box-shadow': '0 4px 12px color-mix(in srgb, rgba(255, 0, 0, 0.5) 50%, transparent)',
            },
            children: [],
          },
          {
            tag: 'div',
            name: 'SingleSlashRadii',
            rect: { x: 20, y: 100, width: 100, height: 60 },
            style: {
              'background-color': '#e2e8f0',
              'border-radius': '12px / 24px',
            },
            children: [],
          },
          {
            tag: 'p',
            name: 'PercentText',
            rect: { x: 20, y: 180, width: 240, height: 40 },
            style: {
              color: '#0f172a',
              'font-size': '16px',
              'line-height': '200%',
              opacity: '50%',
            },
            ownText: 'Percent typography',
            children: [],
          },
          {
            tag: 'div',
            name: 'UniformBorder',
            rect: { x: 20, y: 230, width: 100, height: 40 },
            style: {
              'background-color': '#ffffff',
              'border-width': '2px',
              'border-color': '#334155',
            },
            children: [],
          },
        ],
      },
    }

    const converted = previewSnapshotToDocument(snapshot)
    assertRustValid(converted.document)

    const root = converted.document.nodes[converted.roots[0]]
    expect(root.effects).toHaveLength(1)
    expect(root.effects[0]).toMatchObject({
      kind: 'shadow',
      x: 0,
      y: 4,
      radius: 12,
      color: '#ff0000',
      opacity: 0.25,
    })
    expect(root.opacity).toBeCloseTo(0.5, 6)
    expect(converted.shadowCount).toBe(2)

    const nodes = Object.values(converted.document.nodes)
    const card = nodes.find(item => item.name === 'EllipticalCard')!
    expect(card.radii).toEqual([10, 20, 10, 20])
    expect(card.strokes).toHaveLength(1)
    expect(card.strokes[0].width).toBe(2)
    expect(card.strokes[0].sideWeights).toEqual([0, 0, 2, 0])
    expect(card.strokes[0].paint.color).toBe('#e11d48')
    expect(card.effects[0]).toMatchObject({ kind: 'shadow', color: '#ff0000', opacity: 0.25 })

    const singleSlash = nodes.find(item => item.name === 'SingleSlashRadii')!
    expect(singleSlash.radii).toEqual([12, 12, 12, 12])

    const pctText = nodes.find(item => item.name === 'PercentText')!
    expect(pctText.textStyle?.lineHeight).toBeCloseTo(2.0, 6)
    expect(pctText.opacity).toBeCloseTo(0.5, 6)

    const uniform = nodes.find(item => item.name === 'UniformBorder')!
    expect(uniform.strokes[0].sideWeights).toBeUndefined()

    // Also verify atomic paste into a schema-22 Editor promotes schema for sideWeights and respects read-only.
    const editorDoc = blank('Paste target')
    const editor = new Editor(editorDoc)
    editors.push(editor)
    const report = pastePreviewDesignLayers(editor, snapshot)
    expect(report.shadowCount).toBe(2)
    assertRustValid(editor.state.doc)

    editor.setMutationRestriction('file-readonly', 'Read-only')
    expect(() => pastePreviewDesignLayers(editor, snapshot)).toThrow(/file-readonly|Read-only/)
  })
})

describe('#7585 canvas eyedropper color picker', () => {
  test('stroke channel never mutates fills when target has no visible stroke', () => {
    const rectNoStroke = node('rectangle', 0, 0, 100, 100)
    rectNoStroke.fills = [paint('#112233')]
    rectNoStroke.strokes = []
    expect(applySampledColorToNode(rectNoStroke, '#ff0000', 'stroke', null)).toBe(true)
    expect(rectNoStroke.fills[0].color).toBe('#112233')
    expect(rectNoStroke.strokes).toHaveLength(1)
    expect(rectNoStroke.strokes[0].paint.color).toBe('#ff0000')

    // Hidden stroke updates strokes[0] rather than leaking into fills.
    const rectHiddenStroke = node('rectangle', 0, 0, 100, 100)
    rectHiddenStroke.fills = [paint('#112233')]
    const hidden = stroke('#445566')
    hidden.visible = false
    rectHiddenStroke.strokes = [hidden]
    expect(applySampledColorToNode(rectHiddenStroke, '#00cc88', 'stroke', null)).toBe(true)
    expect(rectHiddenStroke.fills[0].color).toBe('#112233')
    expect(rectHiddenStroke.strokes).toHaveLength(1)
    expect(rectHiddenStroke.strokes[0].paint.color).toBe('#00cc88')
  })

  test('enforces disabledOverrides, ancestor lock, and protected pages in applySampledColorToNode and pickSelectionColor', async () => {
    // 1. Ancestor lock on direct applySampledColorToNode
    const lockDoc = blank('Ancestor lock')
    const lockedFrame = node('frame', 0, 0, 200, 200)
    lockedFrame.locked = true
    const unlockedChild = node('rectangle', 10, 10, 80, 80)
    unlockedChild.fills = [paint('#222222')]
    lockedFrame.children = [unlockedChild.id]
    lockDoc.nodes = { [lockedFrame.id]: lockedFrame, [unlockedChild.id]: unlockedChild }
    lockDoc.pages[0].children = [lockedFrame.id]
    expect(applySampledColorToNode(unlockedChild, '#abcdef', 'fill', null, lockDoc)).toBe(false)
    expect(unlockedChild.fills[0].color).toBe('#222222')

    // 2. Protected page guard
    const protectedDoc = blank('Protected page')
    protectedDoc.pages[0].name = 'External Library'
    protectedDoc.designSystem = {
      ...emptySystem(),
      sketchContainers: {
        figDocument: { internalPages: [protectedDoc.pages[0].id] },
      },
    }
    const protectedRect = node('rectangle', 0, 0, 80, 80)
    protectedRect.fills = [paint('#444444')]
    protectedDoc.nodes = { [protectedRect.id]: protectedRect }
    protectedDoc.pages[0].children = [protectedRect.id]
    expect(applySampledColorToNode(protectedRect, '#ff0000', 'fill', null, protectedDoc)).toBe(false)
    expect(protectedRect.fills[0].color).toBe('#444444')

    // 3. Component instance disabledOverrides blocked across direct call, previewSampledColorOnSelection, and pickSelectionColor
    const doc = blank('Disabled overrides')
    const comp = node('frame', 0, 0, 100, 100)
    const compChild = node('rectangle', 10, 10, 60, 60)
    compChild.fills = [paint('#111111')]
    comp.children = [compChild.id]
    comp.component = { variants: {}, properties: {}, disabledOverrides: [compChild.id] }
    doc.nodes = { [comp.id]: comp, [compChild.id]: compChild }
    doc.pages[0].children = [comp.id]
    const instId = Components.insertInstance(doc, comp.id, doc.pages[0].id, { x: 160, y: 0 })

    const editor = new Editor(doc)
    editors.push(editor)
    const liveInstChildId = editor.state.doc.nodes[instId].children[0]
    expect(liveInstChildId).toBeDefined()
    const directClone = structuredClone(editor.state.doc.nodes[liveInstChildId])
    expect(applySampledColorToNode(directClone, '#00ff88', 'fill', null, editor.state.doc)).toBe(false)
    expect(directClone.fills[0].color).toBe('#111111')
    expect(applySampledColorToNode(directClone, '#00ff88', 'stroke', null, editor.state.doc)).toBe(false)
    expect(directClone.strokes).toHaveLength(0)

    editor.select([liveInstChildId])
    rememberPaintChannel(editor, 'fill')
    // Live drag preview must also honor disabledOverrides.
    editor.begin('画布取色')
    previewSampledColorOnSelection(editor, [liveInstChildId], '#00ff88', 'fill', null)
    expect(editor.state.doc.nodes[liveInstChildId].fills[0].color).toBe('#111111')
    editor.cancel()

    const pickPromise = pickSelectionColor(editor)
    acceptCanvasColor(editor, '#00ff88')
    await pickPromise
    expect(editor.state.doc.nodes[liveInstChildId].fills[0].color).toBe('#111111')
  })

  test('requestScreenColor throws AbortError only on cancelled and explicit Error on invalid sRGBHex', async () => {
    const prevDesktop = Object.getOwnPropertyDescriptor(window, 'coreDesktop')
    const setBridge = (pickScreenColor: () => Promise<{ status: string; sRGBHex?: string; message?: string }>) => {
      Object.defineProperty(window, 'coreDesktop', {
        configurable: true,
        value: { version: 1, pickScreenColor },
      })
    }
    try {
      setBridge(async () => ({ status: 'cancelled' }))
      await expect(requestScreenColor()).rejects.toMatchObject({ name: 'AbortError' })

      setBridge(async () => ({ status: 'ok', sRGBHex: 'not-a-color-xyz' }))
      let invalidErr: unknown
      try { await requestScreenColor() } catch (error) { invalidErr = error }
      expect(invalidErr).toBeInstanceOf(Error)
      expect((invalidErr as Error).name).not.toBe('AbortError')

      setBridge(async () => ({ status: 'ok' }))
      let missingErr: unknown
      try { await requestScreenColor() } catch (error) { missingErr = error }
      expect(missingErr).toBeInstanceOf(Error)
      expect((missingErr as Error).name).not.toBe('AbortError')

      setBridge(async () => ({ status: 'ok', sRGBHex: '#2563eb' }))
      await expect(requestScreenColor()).resolves.toEqual({ sRGBHex: '#2563eb' })
    } finally {
      if (prevDesktop) Object.defineProperty(window, 'coreDesktop', prevDesktop)
      else Reflect.deleteProperty(window, 'coreDesktop')
    }
  })

  test('maxFillsPerLayer guard prevents a full layer from rolling back a multi-selection eyedropper batch', async () => {
    const maxFills = resourceLimits().maxFillsPerLayer
    const doc = blank('Max fills batch')
    const fullNode: DesignNode = node('rectangle', 0, 0, 80, 80)
    fullNode.fills = Array.from({ length: maxFills }, () => {
      const p = paint('#111111')
      p.visible = false
      return p
    })
    const siblingNode = node('rectangle', 100, 0, 80, 80)
    siblingNode.fills = [paint('#333333')]
    doc.nodes = { [fullNode.id]: fullNode, [siblingNode.id]: siblingNode }
    doc.pages[0].children = [fullNode.id, siblingNode.id]
    assertRustValid(doc)

    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([fullNode.id, siblingNode.id])
    rememberPaintChannel(editor, 'fill')
    const picked = pickSelectionColor(editor)
    acceptCanvasColor(editor, '#ff5500')
    await picked

    expect(editor.state.doc.nodes[fullNode.id].fills).toHaveLength(maxFills)
    expect(editor.state.doc.nodes[siblingNode.id].fills[0].color).toBe('#ff5500')
    assertRustValid(editor.state.doc)
  })
})
