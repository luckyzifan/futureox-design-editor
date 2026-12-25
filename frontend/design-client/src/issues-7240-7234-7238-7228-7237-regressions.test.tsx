// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { insertInstance, stampKeys } from './components'
import {
  emptySystem,
  installLibrary,
  publishLibrary,
  remapDesignDependencies,
  uninstallLibrary,
  variableValue,
} from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultLayoutGrid,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import {
  appendCopiedPaintRow,
  copyPaintRow,
  moveEffectRowInSlots,
  pruneInvalidIndexedBindings,
  reconcilePaintRowBindings,
  resetPaintRowClipboard,
} from './paint-row-clipboard'
import { resourceLimits } from './resource-budget'
import { initialPrototype, prototypeDocument, prototypeEvent, type Interaction } from './prototype'
import { validateLogicActions } from './prototype-logic'
import {
  detachAndUninstallLibrary,
  releaseLibraryKeepingInstances,
} from './sketch-library-operations'
import { installTestGlobals } from './test-dom'
import {
  addVariableMode,
  deleteVariable,
  deleteVariableMode,
  forceDeleteVariable,
  modeReferences,
  renameVariableMode,
} from './variable-editing'
import { VariablesPanel } from './VariablesPanel'

const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0sQAAAAASUVORK5CYII='
const ALT_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  resetPaintRowClipboard()
  interfacePreference.reset()
  Element.prototype.scrollIntoView = vi.fn()
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  resetPaintRowClipboard()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function buildLibraryAndConsumerFixture() {
  const libDoc = blank('Lib')
  libDoc.id = uid()
  libDoc.schemaVersion = 38
  const libSys = (libDoc.designSystem = emptySystem())
  libSys.collections.cTheme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  libSys.activeModes.cTheme = 'Light'
  libSys.variables.vNum = { name: 'Count', collection: 'cTheme', kind: 'number', values: { Light: 1, Dark: 10 } }
  libSys.variables.vAccent = { name: 'Accent', collection: 'cTheme', kind: 'color', values: { Light: '#ff0000', Dark: '#00ff00' } }
  libSys.variables.vDur = { name: 'Dur', collection: 'cTheme', kind: 'timing', values: { Light: 200, Dark: 400 } }
  libSys.variables.vEase = { name: 'Ease', collection: 'cTheme', kind: 'easing', values: { Light: 'ease-out', Dark: 'linear' } }

  const libBtn = node('frame', 0, 0, 80, 32)
  libBtn.name = 'Button'
  libBtn.component = { variants: {}, properties: {} }
  libDoc.nodes[libBtn.id] = libBtn
  libDoc.pages[0].children = [libBtn.id]
  stampKeys(libDoc, libBtn.id)
  const pkg = await publishLibrary(libDoc, 1)

  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const libBtnId = consumer.designSystem!.libraries[pkg.id].nodeMap[libBtn.id]
  const libColId = `${pkg.id}/cTheme`
  const libNumId = `${pkg.id}/vNum`
  const libAccentId = `${pkg.id}/vAccent`
  const libDurId = `${pkg.id}/vDur`
  const libEaseId = `${pkg.id}/vEase`

  const fallbackIcon = node('frame', 0, 0, 20, 20)
  fallbackIcon.name = 'FallbackIcon'
  fallbackIcon.component = { variants: {}, properties: {} }
  consumer.nodes[fallbackIcon.id] = fallbackIcon
  consumer.pages[0].children.push(fallbackIcon.id)
  stampKeys(consumer, fallbackIcon.id)

  const innerCard = node('frame', 100, 0, 100, 40)
  innerCard.name = 'InnerCard'
  innerCard.component = { variants: {}, properties: {} }
  consumer.nodes[innerCard.id] = innerCard
  consumer.pages[0].children.push(innerCard.id)
  const iconSlotId = insertInstance(consumer, fallbackIcon.id, consumer.pages[0].id, { x: 0, y: 0 }, innerCard.id)
  consumer.nodes[iconSlotId].componentKey = 'icon-slot'
  innerCard.component.properties.iconProp = {
    kind: 'instance-swap',
    name: 'Icon',
    targetKey: 'icon-slot',
    defaultValue: fallbackIcon.id,
    preferredValues: [fallbackIcon.id, libBtnId],
  }
  stampKeys(consumer, innerCard.id)

  const outerCard = node('frame', 240, 0, 160, 80)
  outerCard.name = 'OuterCard'
  outerCard.component = { variants: {}, properties: {} }
  consumer.nodes[outerCard.id] = outerCard
  consumer.pages[0].children.push(outerCard.id)
  const nestedInnerId = insertInstance(consumer, innerCard.id, consumer.pages[0].id, { x: 4, y: 4 }, outerCard.id)
  const btnRect = node('rectangle', 4, 48, 80, 24)
  btnRect.name = 'BtnRect'
  btnRect.componentKey = 'btn-rect'
  outerCard.children.push(btnRect.id)
  consumer.nodes[btnRect.id] = btnRect
  stampKeys(consumer, outerCard.id)
  const nestedInnerKey = consumer.nodes[nestedInnerId].componentKey ?? nestedInnerId

  const screen = node('frame', 440, 0, 320, 240)
  screen.name = 'Screen'
  consumer.nodes[screen.id] = screen
  consumer.pages[0].children.push(screen.id)

  const outerInstId = insertInstance(consumer, outerCard.id, consumer.pages[0].id, { x: 10, y: 10 }, screen.id)
  const overrideInteractions: Interaction[] = [
    {
      trigger: 'click',
      actions: [
        {
          kind: 'set-variable',
          targetVariable: libNumId,
          targetVariableData: { id: libNumId, modeId: 'Light' },
          targetVariableSetId: libColId,
          targetVariableSetKey: libColId,
          expression: {
            kind: 'binary',
            op: 'add',
            left: { kind: 'variable', id: libNumId },
            right: { kind: 'literal', value: 1 },
          },
        },
        {
          kind: 'set-variable',
          targetVariable: libAccentId,
          value: '#123456',
          targetVariableSetId: libColId,
        },
      ],
    },
    {
      trigger: 'click',
      condition: { variable: libNumId, equals: 1 },
      actions: [
        {
          kind: 'navigate',
          target: screen.id,
          transitionDurationVar: libDurId,
          transitionEasingVar: libEaseId,
        },
      ],
    },
    {
      trigger: 'while-hovering',
      actions: [
        {
          kind: 'navigate',
          target: screen.id,
          transitionDurationVar: libDurId,
        },
      ],
      endActions: [
        {
          kind: 'set-variable',
          targetVariable: libAccentId,
          value: '#ffffff',
        },
      ],
    },
  ]
  consumer.nodes[outerInstId].instance!.overrides = {
    [nestedInnerKey]: { propertyValues: { iconProp: libBtnId } },
    'btn-rect': { prototypeInteractions: overrideInteractions },
  }
  validateDocument(consumer)
  return {
    pkg,
    consumer,
    screenId: screen.id,
    outerInstId,
    innerCardId: innerCard.id,
    nestedInnerKey,
    libBtnId,
    libColId,
    libNumId,
    libAccentId,
    libDurId,
    libEaseId,
  }
}

describe('#7240 & #7234 library uninstall, release keeping instances, and remapDesignDependencies', () => {
  test('detachAndUninstallLibrary strips nested override propertyValues, preferredValues, and override prototypeInteractions', async () => {
    const fx = await buildLibraryAndConsumerFixture()

    // Direct uninstallLibrary fails closed on override prototypeInteractions and nested override propertyValues.
    expect(() => uninstallLibrary(structuredClone(fx.consumer), fx.pkg.id)).toThrow(/原型/)
    const withoutProto = structuredClone(fx.consumer)
    delete withoutProto.nodes[fx.outerInstId].instance!.overrides['btn-rect']
    expect(() => uninstallLibrary(withoutProto, fx.pkg.id)).toThrow(/本地实例属性/)

    const editor = makeEditor(fx.consumer)
    const base = editor.authoredDocument
    expect(detachAndUninstallLibrary(editor, base, fx.pkg.id, 'en')).toBe(true)

    const doc = editor.authoredDocument
    expect(doc.designSystem?.libraries[fx.pkg.id]).toBeUndefined()
    expect(doc.nodes[fx.libBtnId]).toBeUndefined()
    expect(doc.nodes[fx.innerCardId].component?.properties.iconProp?.preferredValues).toEqual([
      expect.any(String),
    ])
    expect(doc.nodes[fx.innerCardId].component?.properties.iconProp?.preferredValues).not.toContain(fx.libBtnId)

    const overrides = doc.nodes[fx.outerInstId].instance?.overrides ?? {}
    expect(overrides[fx.nestedInnerKey]).toBeUndefined()
    const remainingEvents = overrides['btn-rect']?.prototypeInteractions as Interaction[] | undefined
    expect(remainingEvents).toHaveLength(1)
    expect(remainingEvents?.[0].trigger).toBe('while-hovering')
    expect(remainingEvents?.[0].actions).toEqual([{ kind: 'navigate', target: fx.screenId }])
    expect(remainingEvents?.[0].endActions).toBeUndefined()
    expect(JSON.stringify(overrides)).not.toContain(fx.pkg.id)
    expect(JSON.stringify(overrides)).not.toContain(fx.libBtnId)
    expect(() => validateDocument(doc)).not.toThrow()
    for (const event of remainingEvents ?? []) {
      expect(() => validateLogicActions(doc, event.actions)).not.toThrow()
    }
  })

  test('detachAndUninstallLibrary removes empty prototypeInteractions and empty override objects when all override actions are foreign', async () => {
    const fx = await buildLibraryAndConsumerFixture()
    // Keep only the foreign set-variable interaction on $root override.
    fx.consumer.nodes[fx.outerInstId].instance!.overrides = {
      $root: {
        prototypeInteractions: [
          {
            trigger: 'click',
            actions: [{ kind: 'set-variable', targetVariable: fx.libAccentId, value: '#000000', targetVariableSetId: fx.libColId }],
          },
        ],
      },
    }
    validateDocument(fx.consumer)
    const editor = makeEditor(fx.consumer)
    expect(detachAndUninstallLibrary(editor, editor.authoredDocument, fx.pkg.id, 'en')).toBe(true)
    const doc = editor.authoredDocument
    expect(doc.designSystem?.libraries[fx.pkg.id]).toBeUndefined()
    expect(doc.nodes[fx.outerInstId].instance?.overrides.$root).toBeUndefined()
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('releaseLibraryKeepingInstances remaps instance override prototypeInteractions and prototypeEvent runs cleanly', async () => {
    const fx = await buildLibraryAndConsumerFixture()
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = makeEditor(fx.consumer)

    expect(releaseLibraryKeepingInstances(editor, editor.authoredDocument, fx.pkg.id, 'en')).toBe(true)

    const doc = editor.authoredDocument
    expect(doc.designSystem?.libraries[fx.pkg.id]).toBeUndefined()
    const sys = doc.designSystem!
    const newNumId = Object.entries(sys.variables).find(([, v]) => v.name === 'Count')?.[0]
    const newAccentId = Object.entries(sys.variables).find(([, v]) => v.name === 'Accent')?.[0]
    const newDurId = Object.entries(sys.variables).find(([, v]) => v.name === 'Dur')?.[0]
    const newEaseId = Object.entries(sys.variables).find(([, v]) => v.name === 'Ease')?.[0]
    const newColId = newNumId ? sys.variables[newNumId].collection : undefined
    expect(newNumId).toBeTruthy()
    expect(newNumId).not.toBe(fx.libNumId)
    expect(newAccentId).toBeTruthy()
    expect(newDurId).toBeTruthy()
    expect(newEaseId).toBeTruthy()
    expect(newColId).toBeTruthy()

    const overrideEvents = doc.nodes[fx.outerInstId].instance?.overrides['btn-rect']?.prototypeInteractions as Interaction[]
    expect(overrideEvents).toHaveLength(3)
    expect(JSON.stringify(overrideEvents)).not.toContain(fx.pkg.id)
    expect(overrideEvents[0].actions[0].targetVariable).toBe(newNumId)
    expect(overrideEvents[0].actions[0].targetVariableData?.id).toBe(newNumId)
    expect(overrideEvents[0].actions[0].targetVariableSetId).toBe(newColId)
    expect(overrideEvents[0].actions[0].targetVariableSetKey).toBe(newColId)
    expect(overrideEvents[0].actions[1].targetVariable).toBe(newAccentId)
    expect(overrideEvents[1].condition?.variable).toBe(newNumId)
    expect(overrideEvents[1].actions[0].transitionDurationVar).toBe(newDurId)
    expect(overrideEvents[1].actions[0].transitionEasingVar).toBe(newEaseId)
    expect(overrideEvents[2].actions[0].transitionDurationVar).toBe(newDurId)
    expect(overrideEvents[2].endActions?.[0].targetVariable).toBe(newAccentId)
    expect(() => validateDocument(doc)).not.toThrow()
    for (const event of overrideEvents) {
      expect(() => validateLogicActions(doc, event.actions)).not.toThrow()
      const endActions = event.endActions
      if (endActions) expect(() => validateLogicActions(doc, endActions)).not.toThrow()
    }

    // Prototype preview click on the materialized btn-rect child executes without throwing and updates Count.
    const liveDoc = editor.state.doc
    const btnChild = Object.values(liveDoc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === fx.outerInstId && candidate.instanceOrigin.key === 'btn-rect',
    )
    expect(btnChild).toBeTruthy()
    const state0 = initialPrototype(liveDoc, fx.screenId, liveDoc.pages[0].id, true)
    const state1 = prototypeEvent(liveDoc, state0, btnChild!.id, 'click')
    expect(state1.modeValues?.[newNumId!]?.Light).toBe(2)
    expect(state1.values[newAccentId!]).toBe('#123456')
    const afterClickDoc = prototypeDocument(liveDoc, state1)
    expect(variableValue(afterClickDoc.designSystem!, newNumId!)).toBe(2)
    expect(variableValue(afterClickDoc.designSystem!, newAccentId!)).toBe('#123456')
  })

  test('remapDesignDependencies remaps nested if/endActions/expression variables in instance overrides', () => {
    const inst = node('frame', 0, 0, 100, 40)
    inst.instance = {
      componentId: uid(),
      propertyValues: {},
      overrides: {
        $root: {
          prototypeInteractions: [
            {
              trigger: 'while-hovering',
              condition: { variable: 'oldV1', equals: true },
              actions: [
                {
                  kind: 'if',
                  expression: { kind: 'variable', id: 'oldV1' },
                  thenActions: [
                    {
                      kind: 'set-variable',
                      target: 'oldV2',
                      targetVariable: 'oldV2',
                      targetVariableData: { id: 'oldV2', modeId: 'M1' },
                      targetVariableSetId: 'oldCol',
                      targetVariableSetKey: 'oldCol',
                      expression: {
                        kind: 'ternary',
                        cond: { kind: 'unary', op: 'not', arg: { kind: 'variable', id: 'oldV1' } },
                        thenExpr: { kind: 'variable', id: 'oldV2' },
                        elseExpr: { kind: 'literal', value: 0 },
                      },
                    },
                  ],
                  elseActions: [
                    {
                      kind: 'navigate',
                      target: 'screen-2',
                      transitionDurationVar: 'oldDur',
                      transitionEasingVar: 'oldEase',
                    },
                  ],
                },
              ],
              endActions: [
                { kind: 'set-variable', target: 'oldV2', value: 5 },
              ],
            },
          ],
        },
      },
    }
    remapDesignDependencies(inst, {
      collections: new Map([['oldCol', 'newCol']]),
      variables: new Map([
        ['oldV1', 'newV1'],
        ['oldV2', 'newV2'],
        ['oldDur', 'newDur'],
        ['oldEase', 'newEase'],
      ]),
      styles: new Map(),
    })
    const events = inst.instance.overrides.$root.prototypeInteractions as Interaction[]
    expect(events[0].condition?.variable).toBe('newV1')
    const ifAct = events[0].actions[0]
    expect(ifAct.expression).toEqual({ kind: 'variable', id: 'newV1' })
    expect(ifAct.thenActions?.[0].target).toBe('newV2')
    expect(ifAct.thenActions?.[0].targetVariable).toBe('newV2')
    expect(ifAct.thenActions?.[0].targetVariableData?.id).toBe('newV2')
    expect(ifAct.thenActions?.[0].targetVariableSetId).toBe('newCol')
    expect(ifAct.thenActions?.[0].targetVariableSetKey).toBe('newCol')
    expect(JSON.stringify(ifAct.thenActions?.[0].expression)).not.toContain('oldV')
    expect(ifAct.elseActions?.[0].transitionDurationVar).toBe('newDur')
    expect(ifAct.elseActions?.[0].transitionEasingVar).toBe('newEase')
    expect(events[0].endActions?.[0].target).toBe('newV2')
  })
})

function extendedHierarchyDoc() {
  const doc = blank('Extended Modes')
  doc.schemaVersion = 38
  const sys = (doc.designSystem = emptySystem())
  sys.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  sys.collections.brand = {
    name: 'Brand',
    modes: ['Light', 'Dark'],
    defaultMode: 'Light',
    extendsCollectionId: 'base',
    overrides: { bg: { Dark: '#111122' } },
  }
  sys.collections.sub = {
    name: 'SubBrand',
    modes: ['Light', 'Dark'],
    defaultMode: 'Light',
    extendsCollectionId: 'brand',
    overrides: { bg: { Dark: '#223344' } },
  }
  sys.activeModes = { base: 'Light', brand: 'Dark', sub: 'Dark' }
  sys.variables.bg = { name: 'bg', collection: 'base', kind: 'color', values: { Light: '#ffffff', Dark: '#000000' } }
  sys.variables.fg = { name: 'fg', collection: 'base', kind: 'color', values: { Light: '#111111', Dark: '#eeeeee' } }
  sys.variables.brandOwn = { name: 'accent', collection: 'brand', kind: 'color', values: { Light: '#aa0000', Dark: '#bb0000' } }
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.variableModes = { brand: 'Dark' }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  doc.prototype = {
    interactions: {
      [rect.id]: [
        {
          trigger: 'click',
          actions: [{ kind: 'set-variable', targetVariableSetId: 'brand', targetVariableModeId: 'Dark' }],
        },
      ],
    },
  }
  validateDocument(doc)
  return { doc, rectId: rect.id }
}

describe('#7238 & #7228 extended collection mode lifecycle and VariablesPanel dedup', () => {
  test('renameVariableMode cascades across extended descendants and preserves inherited values', () => {
    const { doc, rectId } = extendedHierarchyDoc()
    const editor = makeEditor(doc)
    expect(variableValue(editor.authoredDocument.designSystem!, 'fg', editor.authoredDocument.designSystem!.activeModes, new Set(), 'brand')).toBe('#eeeeee')

    const res = editor.change('Rename Dark to Night', draft => renameVariableMode(draft, 'base', 'Dark', 'Night'))
    expect(res.status).toBe('committed')

    const next = editor.authoredDocument
    const sys = next.designSystem!
    expect(sys.collections.base.modes).toEqual(['Light', 'Night'])
    expect(sys.collections.brand.modes).toEqual(['Light', 'Night'])
    expect(sys.collections.sub.modes).toEqual(['Light', 'Night'])
    expect(sys.activeModes.brand).toBe('Night')
    expect(sys.activeModes.sub).toBe('Night')
    expect(sys.collections.brand.overrides?.bg).toEqual({ Night: '#111122' })
    expect(sys.collections.sub.overrides?.bg).toEqual({ Night: '#223344' })
    expect(sys.variables.brandOwn.values).toEqual({ Light: '#aa0000', Night: '#bb0000' })
    expect(next.nodes[rectId].variableModes?.brand).toBe('Night')
    expect(next.prototype?.interactions[rectId][0].actions[0].targetVariableModeId).toBe('Night')
    expect(variableValue(sys, 'fg', sys.activeModes, new Set(), 'brand')).toBe('#eeeeee')
    expect(variableValue(sys, 'bg', sys.activeModes, new Set(), 'brand')).toBe('#111122')
    expect(variableValue(sys, 'bg', sys.activeModes, new Set(), 'sub')).toBe('#223344')
    expect(() => validateDocument(next)).not.toThrow()
  })

  test('renameVariableMode fails closed atomically when an extended descendant already has the target mode name', () => {
    const { doc } = extendedHierarchyDoc()
    doc.designSystem!.collections.brand.modes.push('Night')
    doc.designSystem!.variables.brandOwn.values.Night = '#cc0000'
    const snapshot = JSON.stringify(doc)
    expect(() => renameVariableMode(doc, 'base', 'Dark', 'Night')).toThrow(/已存在/)
    expect(JSON.stringify(doc)).toBe(snapshot)
  })

  test('modeReferences detects extended descendant usage and deleteVariableMode cascades when unreferenced', () => {
    const { doc, rectId } = extendedHierarchyDoc()
    // Base itself is on Light, only descendants reference Dark.
    const zhRefs = modeReferences(doc, 'base', 'Dark', 'zh-CN')
    const enRefs = modeReferences(doc, 'base', 'Dark', 'en')
    expect(zhRefs.some(r => r.includes('Brand') && r.includes('当前模式'))).toBe(true)
    expect(zhRefs.some(r => r.includes('Brand') && r.includes('覆盖'))).toBe(true)
    expect(zhRefs.some(r => r.includes('SubBrand'))).toBe(true)
    expect(enRefs.some(r => r.includes('Brand') && r.includes('active mode'))).toBe(true)
    expect(enRefs.some(r => r.includes('Brand') && r.includes('override'))).toBe(true)

    const beforeSnapshot = JSON.stringify(doc)
    expect(() => deleteVariableMode(doc, 'base', 'Dark')).toThrow(/仍有/)
    expect(JSON.stringify(doc)).toBe(beforeSnapshot)

    // Clear all Dark references in descendants, then deleteVariableMode cascades cleanly.
    const sys = doc.designSystem!
    sys.activeModes.brand = 'Light'
    sys.activeModes.sub = 'Light'
    delete sys.collections.brand.overrides
    delete sys.collections.sub.overrides
    delete doc.nodes[rectId].variableModes
    delete doc.prototype
    expect(modeReferences(doc, 'base', 'Dark')).toEqual([])

    const editor = makeEditor(doc)
    const res = editor.change('Delete unreferenced Dark', draft => deleteVariableMode(draft, 'base', 'Dark'))
    expect(res.status).toBe('committed')
    const nextSys = editor.authoredDocument.designSystem!
    expect(nextSys.collections.base.modes).toEqual(['Light'])
    expect(nextSys.collections.brand.modes).toEqual(['Light'])
    expect(nextSys.collections.sub.modes).toEqual(['Light'])
    expect(nextSys.variables.brandOwn.values).toEqual({ Light: '#aa0000' })
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('addVariableMode cascades new mode, own variable values, and overrides to extended descendants', () => {
    const { doc } = extendedHierarchyDoc()
    const editor = makeEditor(doc)
    const res = editor.change('Add HighContrast mode', draft => addVariableMode(draft, 'base', 'HighContrast', 'Dark'))
    expect(res.status).toBe('committed')
    const sys = editor.authoredDocument.designSystem!
    expect(sys.collections.base.modes).toEqual(['Light', 'Dark', 'HighContrast'])
    expect(sys.collections.brand.modes).toEqual(['Light', 'Dark', 'HighContrast'])
    expect(sys.collections.sub.modes).toEqual(['Light', 'Dark', 'HighContrast'])
    expect(sys.variables.bg.values.HighContrast).toBe('#000000')
    expect(sys.variables.brandOwn.values.HighContrast).toBe('#bb0000')
    expect(sys.collections.brand.overrides?.bg?.HighContrast).toBe('#111122')
    expect(sys.collections.sub.overrides?.bg?.HighContrast).toBe('#223344')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('addVariableMode fails closed atomically when an extended descendant is already at maxVariableModes', () => {
    const { doc } = extendedHierarchyDoc()
    const limit = resourceLimits().maxVariableModes
    const sys = doc.designSystem!
    while (sys.collections.brand.modes.length < limit) {
      const m = `Extra${sys.collections.brand.modes.length}`
      sys.collections.brand.modes.push(m)
      sys.variables.brandOwn.values[m] = '#cccccc'
    }
    const snapshot = JSON.stringify(doc)
    expect(() => addVariableMode(doc, 'base', 'OverflowMode', 'Dark')).toThrow(/模式上限/)
    expect(JSON.stringify(doc)).toBe(snapshot)
  })

  test('VariablesPanel collection deletion confirmation lists each extending collection only once', async () => {
    const { doc } = extendedHierarchyDoc()
    delete doc.prototype
    const editor = makeEditor(doc)
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(<VariablesPanel editor={editor} />)
      await Promise.resolve()
    })
    const deleteColBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('删除集合'))
    expect(deleteColBtn).toBeTruthy()
    await act(async () => {
      deleteColBtn?.click()
      await Promise.resolve()
    })
    const dialog = host.querySelector('[role="alertdialog"]')
    expect(dialog).toBeTruthy()
    const items = [...(dialog?.querySelectorAll('li') ?? [])].map(li => li.textContent ?? '')
    const brandMatches = items.filter(text => text === '扩展集合「Brand」')
    expect(brandMatches).toHaveLength(1)
  })
})

describe('#7228 forceDeleteVariable numeric schema clamping', () => {
  test.each([
    { label: 'width=0', path: 'width', raw: 0, kind: 'rectangle' as const, check: (n: DesignNode) => expect(n.width).toBe(0.01) },
    { label: 'width=-10', path: 'width', raw: -10, kind: 'rectangle' as const, check: (n: DesignNode) => expect(n.width).toBe(0.01) },
    { label: 'height=0', path: 'height', raw: 0, kind: 'rectangle' as const, check: (n: DesignNode) => expect(n.height).toBe(0.01) },
    { label: 'fontSize=0', path: 'fontSize', raw: 0, kind: 'text' as const, check: (n: DesignNode) => expect(n.fontSize).toBe(1) },
    { label: 'fontSize=5000', path: 'fontSize', raw: 5000, kind: 'text' as const, check: (n: DesignNode) => expect(n.fontSize).toBe(4096) },
  ])('forceDeleteVariable clamps $label and commits cleanly in WASM Editor', ({ path, raw, kind, check }) => {
    const doc = blank(`Clamp ${path}`)
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.tokens = 'Default'
    sys.variables.vNum = { name: 'spacing/edge', collection: 'tokens', kind: 'number', values: { Default: raw } }
    const target = node(kind, 10, 10, 120, 48)
    target.bindings = { [path]: 'vNum' }
    doc.nodes[target.id] = target
    doc.pages[0].children = [target.id]
    validateDocument(doc)

    const editor = makeEditor(doc)
    const result = editor.change('Force delete bound numeric variable', draft => forceDeleteVariable(draft, 'vNum'))
    expect(result.status).toBe('committed')
    const after = editor.authoredDocument
    expect(after.designSystem?.variables.vNum).toBeUndefined()
    expect(after.nodes[target.id].bindings).toBeUndefined()
    check(after.nodes[target.id])
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('forceDeleteVariable clamps nested node, layout, effect, textStyle, sizing, grid, and shared style numeric bounds', () => {
    // 1. WASM Editor round-trip on bindings that resolve with clamped/valid values at load time
    //    or have out-of-range values in an inactive mode / general token.
    const doc = blank('Comprehensive numeric clamping')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Nums', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c1 = 'Default'
    sys.variables.vNeg = { name: 'neg', collection: 'c1', kind: 'number', values: { Default: -25 } }
    sys.variables.vHuge = { name: 'huge', collection: 'c1', kind: 'number', values: { Default: 500000 } }

    const frame = node('frame', 0, 0, 200, 120)
    frame.fills = [paint('#336699')]
    frame.strokes = [stroke('#112233', 2)]
    frame.effects = [effect('shadow')]
    frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
    frame.sizing = { ...defaultSizing(), minWidth: 50, maxWidth: 400 }
    frame.layoutGrids = [{ ...defaultLayoutGrid(), count: 4, sectionSize: undefined }]
    frame.bindings = {
      width: 'vNeg',
      height: 'vNeg',
      opacity: 'vNeg',
      'fills.0.opacity': 'vHuge',
      'strokes.0.paint.opacity': 'vNeg',
      'strokes.0.width': 'vNeg',
      'radii.0': 'vNeg',
      'layout.padding.0': 'vNeg',
      'layout.gap': 'vHuge',
      'effects.0.radius': 'vHuge',
      'effects.0.opacity': 'vHuge',
      'sizing.maxWidth': 'vNeg',
      'layoutGrids.0.count': 'vNeg',
      'layoutGrids.0.gutterSize': 'vNeg',
      'layoutGrids.0.offset': 'vNeg',
    }

    const txt = node('text', 0, 0, 160, 40)
    txt.text = 'Hello'
    txt.textStyle = defaultTextStyle()
    txt.bindings = {
      fontSize: 'vHuge',
      'textStyle.weight': 'vNeg',
      'textStyle.lineHeight': 'vNeg',
      'textStyle.letterSpacing': 'vHuge',
      'textStyle.paragraphSpacing': 'vNeg',
      'textStyle.paragraphIndent': 'vHuge',
    }

    sys.styles.tStyle = {
      name: 'Body',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 16 },
      bindings: {
        fontSize: 'vHuge',
        opacity: 'vHuge',
        'textStyle.weight': 'vHuge',
        'textStyle.lineHeight': 'vHuge',
      },
    }
    const styledTxt = node('text', 0, 50, 120, 30)
    styledTxt.text = 'Styled'
    styledTxt.styleRefs = { textStyle: 'tStyle' }

    doc.nodes[frame.id] = frame
    doc.nodes[txt.id] = txt
    doc.nodes[styledTxt.id] = styledTxt
    doc.pages[0].children = [frame.id, txt.id, styledTxt.id]
    validateDocument(doc)

    // Materialize and force-delete directly, then load into real Rust WASM Editor to prove full admission!
    forceDeleteVariable(doc, 'vNeg')
    forceDeleteVariable(doc, 'vHuge')
    expect(doc.nodes[frame.id].width).toBe(0.01)
    expect(doc.nodes[frame.id].height).toBe(0.01)
    expect(() => validateDocument(doc)).not.toThrow()
    const editor = makeEditor(doc)
    const after = editor.authoredDocument
    const f = after.nodes[frame.id]
    expect(f.width).toBeGreaterThanOrEqual(0.01)
    expect(f.height).toBe(0.01)
    expect(f.opacity).toBe(0)
    expect(f.fills[0].opacity).toBe(1)
    expect(f.strokes[0].paint.opacity).toBe(0)
    expect(f.strokes[0].width).toBe(0)
    expect(f.radii[0]).toBe(0)
    expect(f.layout?.padding[0]).toBe(0)
    expect(f.layout?.gap).toBe(1e5)
    expect(f.effects[0].radius).toBe(1000)
    expect(f.effects[0].opacity).toBe(1)
    expect(f.sizing?.maxWidth).toBe(50)
    expect(f.layoutGrids?.[0].count).toBe(1)
    expect(f.layoutGrids?.[0].gutter).toBe(0)
    expect(f.layoutGrids?.[0].margin).toBe(0)

    const t = after.nodes[txt.id]
    expect(t.fontSize).toBe(4096)
    expect(t.textStyle?.weight).toBe(1)
    expect(t.textStyle?.lineHeight).toBe(0.1)
    expect(t.textStyle?.letterSpacing).toBe(1000)
    expect(t.textStyle?.paragraphSpacing).toBe(0)
    expect(t.textStyle?.paragraphIndent).toBe(10000)

    const styleVal = after.designSystem?.styles.tStyle.value as Record<string, unknown>
    expect(styleVal.fontSize).toBe(4096)
    expect(styleVal.weight).toBe(1000)
    expect(styleVal.lineHeightPixels).toBe(40960)
    expect(after.nodes[styledTxt.id].opacity).toBe(1)
  })
})

describe('#7237 paint-row-clipboard fd-raster copy/paste, solid-to-non-solid unbind, and effect slot reorder', () => {
  test('cross-document and post-cleanup copy/paste of fd-raster image fill and stroke commits cleanly in WASM Editor', () => {
    const rasterKey = 'fd-raster:00000000-0000-4000-8000-000000007237'
    const docA = blank('Source A')
    docA.schemaVersion = 42
    docA.designSystem = { ...emptySystem(), rasterAssets: { [rasterKey]: ONE_PIXEL_PNG } }
    const srcNode = node('rectangle', 0, 0, 80, 80)
    srcNode.fills = [{ ...paint('#ffffff', 'image'), image: rasterKey }]
    srcNode.strokes = [{ ...stroke('#ffffff', 4), paint: { ...paint('#ffffff', 'image'), image: rasterKey } }]
    docA.nodes[srcNode.id] = srcNode
    docA.pages[0].children = [srcNode.id]
    validateDocument(docA)

    const docB = blank('Target B')
    docB.schemaVersion = 42
    const dstNode = node('rectangle', 0, 0, 80, 80)
    dstNode.fills = []
    dstNode.strokes = []
    docB.nodes[dstNode.id] = dstNode
    docB.pages[0].children = [dstNode.id]
    const edB = makeEditor(docB)

    // 1. Copy fill from docA, paste into docB (no designSystem yet).
    copyPaintRow('fills', srcNode.fills[0], { node: srcNode, index: 0, document: docA })
    const fillPaste = edB.change('Paste raster fill', draft => {
      expect(appendCopiedPaintRow(draft.nodes[dstNode.id], 'fills', !!draft.colorManagement, draft)).toBe(0)
    })
    expect(fillPaste.status).toBe('committed')
    expect(edB.authoredDocument.designSystem?.rasterAssets?.[rasterKey]).toBe(ONE_PIXEL_PNG)
    expect(edB.authoredDocument.nodes[dstNode.id].fills[0].image).toBe(rasterKey)
    expect(() => validateDocument(edB.authoredDocument)).not.toThrow()

    // 2. Copy stroke from docA, paste into docC that already has a DIFFERENT image under the same rasterKey.
    const docC = blank('Target C collision')
    docC.schemaVersion = 42
    docC.designSystem = { ...emptySystem(), rasterAssets: { [rasterKey]: ALT_PIXEL_PNG } }
    const colNode = node('rectangle', 0, 0, 80, 80)
    colNode.fills = [{ ...paint('#ffffff', 'image'), image: rasterKey }]
    colNode.strokes = []
    docC.nodes[colNode.id] = colNode
    docC.pages[0].children = [colNode.id]
    const edC = makeEditor(docC)

    copyPaintRow('strokes', srcNode.strokes[0], { node: srcNode, index: 0, document: docA })
    const strokePaste = edC.change('Paste colliding raster stroke', draft => {
      expect(appendCopiedPaintRow(draft.nodes[colNode.id], 'strokes', !!draft.colorManagement, draft)).toBe(0)
    })
    expect(strokePaste.status).toBe('committed')
    const pastedStrokeKey = edC.authoredDocument.nodes[colNode.id].strokes[0].paint.image!
    expect(pastedStrokeKey).not.toBe(rasterKey)
    expect(edC.authoredDocument.designSystem?.rasterAssets?.[rasterKey]).toBe(ALT_PIXEL_PNG)
    expect(edC.authoredDocument.designSystem?.rasterAssets?.[pastedStrokeKey]).toBe(ONE_PIXEL_PNG)
    expect(() => validateDocument(edC.authoredDocument)).not.toThrow()

    // 3. Copy fill, purge source raster table, then paste back into source doc -> still succeeds from snapshot.
    copyPaintRow('fills', srcNode.fills[0], { node: srcNode, index: 0, document: docA })
    delete docA.designSystem.rasterAssets
    const freshTarget = node('rectangle', 100, 0, 40, 40)
    freshTarget.fills = []
    docA.nodes[freshTarget.id] = freshTarget
    expect(appendCopiedPaintRow(freshTarget, 'fills', !!docA.colorManagement, docA)).toBe(0)
    expect(docA.designSystem.rasterAssets?.[rasterKey]).toBe(ONE_PIXEL_PNG)

    // 4. Copying a raw fd-raster without source document fails closed when target doc lacks the asset.
    copyPaintRow('fills', srcNode.fills[0])
    const docD = blank('Target D missing')
    const missingNode = node('rectangle', 0, 0, 40, 40)
    missingNode.fills = []
    docD.nodes[missingNode.id] = missingNode
    expect(() => appendCopiedPaintRow(missingNode, 'fills', false, docD)).toThrow(/缺少文档内嵌图片/)
    expect(missingNode.fills).toHaveLength(0)
  })

  test('switching solid fill/stroke to linear/image/mesh/pattern unbinds .color and solid Sketch receipts so variables can be deleted', () => {
    const doc = blank('Unbind non-solid color')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c1 = 'Default'
    sys.variables.vFill = { name: 'FillColor', collection: 'c1', kind: 'color', values: { Default: '#ff0000' } }
    sys.variables.vStroke = { name: 'StrokeColor', collection: 'c1', kind: 'color', values: { Default: '#00ff00' } }
    sys.variables.vOpacity = { name: 'Alpha', collection: 'c1', kind: 'number', values: { Default: 0.8 } }

    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#ff0000')]
    rect.strokes = [stroke('#00ff00', 2)]
    rect.bindings = {
      'fills.0.color': 'vFill',
      'fills.0.opacity': 'vOpacity',
      'strokes.0.paint.color': 'vStroke',
      'strokes.0.paint.opacity': 'vOpacity',
    }
    sys.sketchContainers = {
      nodeMetadata: {
        [rect.id]: {
          bindings: {
            'sketchSwatchID.fill.0': 'swatch-fill',
            'sketchAdaptableColor.fill.0': '{}',
            'sketchColorModel.fill.0': '{}',
            'sketchSwatchID.border.0': 'swatch-border',
          },
        },
      },
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    validateDocument(doc)

    const editor = makeEditor(doc)
    const switchResult = editor.change('Switch solid fill and stroke to gradient/image', draft => {
      const target = draft.nodes[rect.id]
      const prevFillStops = target.fills[0].stops
      target.fills[0] = {
        ...paint('#ff0000', 'linear'),
        id: target.fills[0].id,
        stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      }
      reconcilePaintRowBindings(target, 'fills', 0, prevFillStops, draft)

      const prevStrokeStops = target.strokes[0].paint.stops
      target.strokes[0].paint = {
        ...paint('#ffffff', 'image'),
        id: target.strokes[0].paint.id,
        image: ONE_PIXEL_PNG,
      }
      reconcilePaintRowBindings(target, 'strokes', 0, prevStrokeStops, draft)
      pruneInvalidIndexedBindings(target)
    })
    expect(switchResult.status).toBe('committed')

    const afterSwitch = editor.authoredDocument
    expect(afterSwitch.nodes[rect.id].bindings).toEqual({
      'fills.0.opacity': 'vOpacity',
      'strokes.0.paint.opacity': 'vOpacity',
    })
    const metaBindings = (afterSwitch.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }>)[rect.id]?.bindings
    expect(metaBindings).toBeUndefined()

    // Deleting vFill and vStroke now succeeds without ghost references locking deletion.
    const deleteResult = editor.change('Delete unbound color variables', draft => {
      deleteVariable(draft, 'vFill')
      deleteVariable(draft, 'vStroke')
    })
    expect(deleteResult.status).toBe('committed')
    expect(editor.authoredDocument.designSystem?.variables.vFill).toBeUndefined()
    expect(editor.authoredDocument.designSystem?.variables.vStroke).toBeUndefined()

    // Direct pruneInvalidIndexedBindings drops ghost solid bindings for mesh/pattern too.
    const meshNode = node('rectangle', 0, 0, 50, 50)
    meshNode.fills = [paint('#ffffff', 'mesh'), paint('#ffffff', 'pattern')]
    meshNode.strokes = [{ ...stroke('#ffffff', 1), paint: paint('#ffffff', 'pattern') }]
    meshNode.bindings = {
      'fills.0.color': 'v1',
      'fills.0.opacity': 'vOp',
      'fills.1.color': 'v2',
      'sketchSwatchID.fill.0': 'sw0',
      'strokes.0.paint.color': 'v3',
      'sketchSwatchID.border.0': 'swB0',
    }
    pruneInvalidIndexedBindings(meshNode)
    expect(meshNode.bindings).toEqual({ 'fills.0.opacity': 'vOp' })
  })

  test('moveEffectRowInSlots preserves bindings when effect rows share duplicate or empty IDs', () => {
    const dupNode = node('rectangle', 0, 0, 80, 80)
    const sh1 = { ...effect('shadow'), id: 'same', color: '#111111' }
    const blur = { ...effect('blur'), id: 'b1' }
    const sh2 = { ...effect('shadow'), id: 'same', color: '#222222' }
    dupNode.effects = [sh1, blur, sh2]
    dupNode.bindings = { 'effects.0.color': 'v0', 'effects.2.color': 'v2' }

    expect(moveEffectRowInSlots(dupNode, [0, 2], 0, 1)).toBe(true)
    expect(dupNode.effects[0]).toBe(sh2)
    expect(dupNode.effects[1]).toBe(blur)
    expect(dupNode.effects[2]).toBe(sh1)
    expect(dupNode.bindings).toEqual({ 'effects.0.color': 'v2', 'effects.2.color': 'v0' })

    const emptyIdNode = node('rectangle', 0, 0, 80, 80)
    const e0 = { ...effect('shadow'), id: '', color: '#aa0000' }
    const e1 = { ...effect('blur'), id: 'b1' }
    const e2 = { ...effect('shadow'), id: '', color: '#00aa00' }
    const e3 = { ...effect('shadow'), id: '', color: '#0000aa' }
    emptyIdNode.effects = [e0, e1, e2, e3]
    emptyIdNode.bindings = {
      'effects.0.color': 'v0',
      'effects.1.radius': 'vBlur',
      'effects.2.color': 'v2',
      'effects.3.color': 'v3',
    }
    expect(moveEffectRowInSlots(emptyIdNode, [0, 2, 3], 0, 2)).toBe(true)
    expect(emptyIdNode.effects).toEqual([e2, e1, e3, e0])
    expect(emptyIdNode.bindings).toEqual({
      'effects.0.color': 'v2',
      'effects.1.radius': 'vBlur',
      'effects.2.color': 'v3',
      'effects.3.color': 'v0',
    })
  })
})
