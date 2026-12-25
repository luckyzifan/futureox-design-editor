import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { emptySystem, variableValue } from './design-system'
import {
  detach,
  insertInstance,
  instanceHasChanges,
  removeComponentProperty,
  swapInstance,
} from './components'
import { deleteVariable, forceDeleteVariable, variableReferences } from './variable-editing'
import {
  copyProperties,
  pasteProperties,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import {
  applySampledColorToNode,
  bindFigmaColorReference,
  figmaEyedropperReferenceForNode,
} from './canvas-color-picker'
import { presentChrome } from './english-chrome'
import { variantBindingPath } from './variant-binding-paths'

function instantiate(doc: DesignDocument, componentId: string, parentOrPageId: string, x: number, y: number): DesignNode {
  const isPage = doc.pages.some(p => p.id === parentOrPageId)
  const pageId = isPage ? parentOrPageId : doc.pages[0].id
  const instId = insertInstance(doc, componentId, pageId, { x, y }, isPage ? undefined : parentOrPageId)
  return doc.nodes[instId]
}

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function addVarSystem(doc: DesignDocument) {
  const sys = (doc.designSystem = emptySystem())
  sys.collections.col = { name: 'Tokens', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  sys.activeModes.col = 'Light'
  return sys
}

function solidFill(color: string, opacity = 1) {
  return { ...paint(color), opacity }
}

function linearGradientFill(c0: string, c1: string, opacity = 1) {
  return {
    ...paint(c0, 'linear'),
    opacity,
    stops: [
      { offset: 0, color: c0 },
      { offset: 1, color: c1 },
    ],
  }
}

function dropShadowEffect(radius = 8, color = '#000000') {
  return { ...effect('shadow'), radius, color }
}

function buildButtonComponentDoc() {
  const doc = blank('Component property binding hygiene')
  doc.schemaVersion = 42
  const sys = addVarSystem(doc)
  sys.variables.btnLabel = {
    name: 'BtnLabel',
    collection: 'col',
    kind: 'string',
    values: { Light: 'Confirm', Dark: 'Submit' },
  }
  sys.variables.brandBlue = {
    name: 'BrandBlue',
    collection: 'col',
    kind: 'color',
    values: { Light: '#2563eb', Dark: '#60a5fa' },
  }
  sys.variables.sizeVar = {
    name: 'SizeAxis',
    collection: 'col',
    kind: 'string',
    values: { Light: 'Large', Dark: 'Small' },
  }

  const label = node('text', 8, 8, 100, 24)
  label.name = 'Label'
  label.componentKey = 'label-key'
  label.text = 'Default'
  label.fontSize = 14
  label.fills = [solidFill('#111111')]

  const master = node('frame', 0, 0, 140, 44)
  master.name = 'ButtonMaster'
  master.fills = [solidFill('#e5e7eb')]
  master.children = [label.id]
  master.component = {
    description: '',
    variants: {},
    properties: {
      propLabel: {
        name: 'Label',
        kind: 'text',
        targetKey: 'label-key',
        defaultValue: 'Default',
      },
    },
  }

  doc.nodes = { [master.id]: master, [label.id]: label }
  doc.pages[0].children = [master.id]
  return { doc, master, label }
}

describe('#6823 component property removal and detach orphan binding hygiene', () => {
  test('detach clears componentOverrides.* alongside variant.* while preserving unrelated bindings', () => {
    const { doc, master } = buildButtonComponentDoc()
    master.component!.variants = { Size: 'Large' }
    const setNode = node('frame', 0, 0, 200, 80)
    setNode.componentSet = true
    setNode.children = [master.id]
    doc.nodes[setNode.id] = setNode
    doc.pages[0].children = [setNode.id]

    const inst = instantiate(doc, master.id, doc.pages[0].id, 200, 0)
    inst.name = 'BtnInst1'
    inst.bindings = {
      'componentOverrides.propLabel': 'btnLabel',
      [variantBindingPath('Size')]: 'sizeVar',
      'fills.0.color': 'brandBlue',
    }
    inst.instance!.overrides.$root = {
      bindings: {
        'componentOverrides.propLabel': 'btnLabel',
        [variantBindingPath('Size')]: 'sizeVar',
        'fills.0.color': 'brandBlue',
      },
    }
    const editor = makeEditor(doc)
    expect(variableReferences(editor.state.doc, 'btnLabel', 'en').length).toBeGreaterThan(0)

    editor.change('Detach instance', draft => detach(draft, inst.id))
    const detached = editor.state.doc.nodes[inst.id]
    expect(detached.instance).toBeUndefined()
    expect(detached.bindings).toEqual({ 'fills.0.color': 'brandBlue' })
    expect(variableReferences(editor.state.doc, 'btnLabel', 'en')).toEqual([])
    expect(variableReferences(editor.state.doc, 'sizeVar', 'en')).toEqual([])

    editor.change('Delete unlocked variables', draft => {
      deleteVariable(draft, 'btnLabel')
      deleteVariable(draft, 'sizeVar')
    })
    expect(editor.state.doc.designSystem?.variables.btnLabel).toBeUndefined()
    expect(editor.state.doc.designSystem?.variables.sizeVar).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('removing a component property purges instance componentOverrides.* bindings and ghost propertyValues', () => {
    const { doc, master } = buildButtonComponentDoc()
    const boundInst = instantiate(doc, master.id, doc.pages[0].id, 200, 0)
    boundInst.name = 'BtnInstBound'
    boundInst.bindings = { 'componentOverrides.propLabel': 'btnLabel' }
    boundInst.instance!.overrides.$root = {
      bindings: { 'componentOverrides.propLabel': 'btnLabel' },
    }

    const customInst = instantiate(doc, master.id, doc.pages[0].id, 400, 0)
    customInst.name = 'BtnInstCustom'
    customInst.instance!.propertyValues.propLabel = 'Custom Title'

    const editor = makeEditor(doc)
    expect(instanceHasChanges(editor.state.doc, customInst.id)).toBe(true)
    expect(variableReferences(editor.state.doc, 'btnLabel', 'en').length).toBeGreaterThan(0)

    editor.change('Remove component property', draft => {
      removeComponentProperty(draft, master.id, 'propLabel')
    })

    const after = editor.state.doc
    expect(after.nodes[master.id].component?.properties.propLabel).toBeUndefined()
    expect(after.nodes[boundInst.id].bindings).toBeUndefined()
    expect(after.nodes[boundInst.id].instance?.overrides.$root).toBeUndefined()
    expect(after.nodes[customInst.id].instance?.propertyValues).toEqual({})
    expect(instanceHasChanges(after, customInst.id)).toBe(false)
    expect(instanceHasChanges(after, boundInst.id)).toBe(false)
    expect(variableReferences(after, 'btnLabel', 'en')).toEqual([])

    editor.change('Delete BtnLabel', draft => deleteVariable(draft, 'btnLabel'))
    expect(editor.state.doc.designSystem?.variables.btnLabel).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('deleting the bound child inside a master component (detachMissing) purges orphan instance bindings and propertyValues', () => {
    const { doc, master, label } = buildButtonComponentDoc()
    const inst = instantiate(doc, master.id, doc.pages[0].id, 200, 0)
    inst.bindings = { 'componentOverrides.propLabel': 'btnLabel' }
    inst.instance!.overrides.$root = {
      bindings: { 'componentOverrides.propLabel': 'btnLabel' },
    }
    inst.instance!.propertyValues.propLabel = 'Custom'

    const editor = makeEditor(doc)
    editor.change('Delete master label child', draft => {
      draft.nodes[master.id].children = []
      delete draft.nodes[label.id]
    })

    const after = editor.state.doc
    expect(after.nodes[master.id].component?.properties.propLabel).toBeUndefined()
    expect(after.nodes[inst.id].bindings).toBeUndefined()
    expect(after.nodes[inst.id].instance?.propertyValues).toEqual({})
    expect(after.nodes[inst.id].instance?.overrides.$root).toBeUndefined()
    expect(variableReferences(after, 'btnLabel', 'en')).toEqual([])
    expect(instanceHasChanges(after, inst.id)).toBe(false)
  })

  test('removing a componentSetProperty purges all variant instances and nested instance overrides', () => {
    const doc = blank('Component set property removal')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.setLabel = {
      name: 'SetLabel',
      collection: 'col',
      kind: 'string',
      values: { Light: 'Buy', Dark: 'Order' },
    }
    sys.variables.keepColor = {
      name: 'KeepColor',
      collection: 'col',
      kind: 'color',
      values: { Light: '#0ea5e9', Dark: '#38bdf8' },
    }

    const labelA = node('text', 4, 4, 80, 20)
    labelA.componentKey = 'lbl'
    labelA.text = 'Default A'
    const varA = node('frame', 0, 0, 120, 40)
    varA.children = [labelA.id]
    varA.component = { description: '', variants: { State: 'Default' }, properties: {} }

    const labelB = node('text', 4, 4, 80, 20)
    labelB.componentKey = 'lbl'
    labelB.text = 'Default B'
    const varB = node('frame', 140, 0, 120, 40)
    varB.children = [labelB.id]
    varB.component = { description: '', variants: { State: 'Hover' }, properties: {} }

    const setNode = node('frame', 0, 0, 300, 60)
    setNode.componentSet = true
    setNode.componentSetProperties = {
      setProp: {
        name: 'Title',
        kind: 'text',
        targetKey: 'lbl',
        defaultValue: 'Default A',
        variantTargets: { [varA.id]: ['lbl'], [varB.id]: ['lbl'] },
      },
    }
    setNode.children = [varA.id, varB.id]

    const card = node('frame', 0, 100, 200, 100)
    card.component = { description: '', variants: {}, properties: {} }
    doc.nodes = {
      [setNode.id]: setNode,
      [varA.id]: varA,
      [labelA.id]: labelA,
      [varB.id]: varB,
      [labelB.id]: labelB,
      [card.id]: card,
    }
    doc.pages[0].children = [setNode.id, card.id]

    const nestedInCard = instantiate(doc, varA.id, card.id, 10, 10)
    nestedInCard.componentKey = 'nested-btn'
    const cardInst = instantiate(doc, card.id, doc.pages[0].id, 350, 100)
    cardInst.instance!.overrides['nested-btn'] = {
      propertyValues: { setProp: 'Nested Title' },
      bindings: { 'componentOverrides.setProp': 'setLabel' },
    }

    const instB = instantiate(doc, varB.id, doc.pages[0].id, 350, 0)
    instB.bindings = {
      'componentOverrides.setProp': 'setLabel',
      'fills.0.color': 'keepColor',
    }
    instB.instance!.overrides.$root = {
      bindings: {
        'componentOverrides.setProp': 'setLabel',
        'fills.0.color': 'keepColor',
      },
    }

    const editor = makeEditor(doc)
    editor.change('Remove set property', draft => {
      removeComponentProperty(draft, setNode.id, 'setProp')
    })

    const after = editor.state.doc
    expect(after.nodes[setNode.id].componentSetProperties).toBeUndefined()
    expect(after.nodes[instB.id].bindings).toEqual({ 'fills.0.color': 'keepColor' })
    expect(after.nodes[cardInst.id].instance?.overrides['nested-btn']).toBeUndefined()
    expect(variableReferences(after, 'setLabel', 'en')).toEqual([])
    expect(instanceHasChanges(after, cardInst.id)).toBe(false)
    expect(() => validateDocument(after)).not.toThrow()
  })
})

describe('#6810 forceDeleteVariable materializes instance overrides and extended collection aliases', () => {
  test('forceDeleteVariable materializes resolved fill on component instance so blue instance does not snap back to master red', () => {
    const doc = blank('Force delete instance override')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.instBlue = {
      name: 'InstBlue',
      collection: 'col',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#3b82f6' },
    }
    sys.variables.masterRed = {
      name: 'MasterRed',
      collection: 'col',
      kind: 'color',
      values: { Light: '#e11d48', Dark: '#9f1239' },
    }

    const masterPlain = node('frame', 0, 0, 120, 80)
    masterPlain.name = 'RedMaster'
    masterPlain.fills = [solidFill('#e11d48')]
    masterPlain.component = { description: '', variants: {}, properties: {} }

    const masterBound = node('frame', 0, 120, 120, 80)
    masterBound.name = 'BoundRedMaster'
    masterBound.fills = [solidFill('#e11d48')]
    masterBound.bindings = { 'fills.0.color': 'masterRed' }
    masterBound.component = { description: '', variants: {}, properties: {} }

    doc.nodes = { [masterPlain.id]: masterPlain, [masterBound.id]: masterBound }
    doc.pages[0].children = [masterPlain.id, masterBound.id]

    const blueInst = instantiate(doc, masterPlain.id, doc.pages[0].id, 200, 0)
    blueInst.name = 'BlueInst'
    blueInst.instance!.overrides.$root = {
      name: 'BlueInst',
      bindings: { 'fills.0.color': 'instBlue' },
    }

    const blueOverBoundMaster = instantiate(doc, masterBound.id, doc.pages[0].id, 200, 120)
    blueOverBoundMaster.name = 'BlueOverBoundMaster'
    blueOverBoundMaster.bindings = { 'fills.0.color': 'instBlue' }
    blueOverBoundMaster.instance!.overrides.$root = {
      name: 'BlueOverBoundMaster',
      bindings: { 'fills.0.color': 'instBlue' },
    }

    const untouchedInst = instantiate(doc, masterBound.id, doc.pages[0].id, 360, 120)
    untouchedInst.name = 'UntouchedInst'

    const editor = makeEditor(doc)
    expect(editor.state.doc.nodes[blueInst.id].fills[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[blueOverBoundMaster.id].fills[0].color).toBe('#2563eb')

    editor.change('Unbind & delete InstBlue', draft => forceDeleteVariable(draft, 'instBlue'))
    const after = editor.state.doc
    expect(after.designSystem?.variables.instBlue).toBeUndefined()
    expect(after.nodes[blueInst.id].fills[0].color).toBe('#2563eb')
    expect(after.nodes[blueInst.id].bindings).toBeUndefined()
    expect(after.nodes[blueInst.id].instance?.overrides.$root?.fills).toBeDefined()

    // When master carries MasterRed, instance must keep empty bindings override
    // so it does not re-inherit MasterRed even when switching collection mode.
    expect(after.nodes[blueOverBoundMaster.id].fills[0].color).toBe('#2563eb')
    expect(after.nodes[blueOverBoundMaster.id].bindings).toBeUndefined()
    expect(after.nodes[blueOverBoundMaster.id].instance?.overrides.$root?.bindings).toEqual({})

    editor.change('Switch mode to Dark', draft => {
      draft.designSystem!.activeModes.col = 'Dark'
    })
    expect(editor.state.doc.nodes[blueOverBoundMaster.id].fills[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[untouchedInst.id].fills[0].color).toBe('#9f1239')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('forceDeleteVariable materializes child/scalar/property bindings and preserves sibling live variable bindings', () => {
    const doc = blank('Force delete mixed instance bindings')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.childBlue = {
      name: 'ChildBlue',
      collection: 'col',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#1d4ed8' },
    }
    sys.variables.secondGreen = {
      name: 'SecondGreen',
      collection: 'col',
      kind: 'color',
      values: { Light: '#22c55e', Dark: '#15803d' },
    }
    sys.variables.widthVar = {
      name: 'WidthVar',
      collection: 'col',
      kind: 'number',
      values: { Light: 240, Dark: 260 },
    }
    sys.variables.labelVar = {
      name: 'LabelVar',
      collection: 'col',
      kind: 'string',
      values: { Light: 'Saved Text', Dark: 'Dark Text' },
    }

    const bg = node('rectangle', 0, 0, 100, 60)
    bg.componentKey = 'bg'
    bg.fills = [solidFill('#e11d48'), solidFill('#000000')]

    const txt = node('text', 8, 8, 80, 20)
    txt.componentKey = 'txt'
    txt.text = 'Master Text'
    txt.fills = [solidFill('#111111')]

    const master = node('frame', 0, 0, 120, 60)
    master.children = [bg.id, txt.id]
    master.component = {
      description: '',
      variants: {},
      properties: {
        pTxt: { name: 'Text', kind: 'text', targetKey: 'txt', defaultValue: 'Master Text' },
      },
    }
    doc.nodes = { [master.id]: master, [bg.id]: bg, [txt.id]: txt }
    doc.pages[0].children = [master.id]

    const inst = instantiate(doc, master.id, doc.pages[0].id, 200, 0)
    inst.bindings = { 'componentOverrides.pTxt': 'labelVar' }
    inst.instance!.overrides.$root = {
      bindings: { width: 'widthVar', 'componentOverrides.pTxt': 'labelVar' },
    }
    inst.instance!.overrides.bg = {
      bindings: { 'fills.0.color': 'childBlue', 'fills.1.color': 'secondGreen' },
    }

    const editor = makeEditor(doc)
    const childBgId = () =>
      Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === inst.id && n.instanceOrigin.key === 'bg',
      )?.id
    const childTxtId = () =>
      Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === inst.id && n.instanceOrigin.key === 'txt',
      )?.id

    expect(editor.state.doc.nodes[inst.id].width).toBe(240)
    expect(editor.state.doc.nodes[childBgId()!].fills[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[childBgId()!].fills[1].color).toBe('#22c55e')
    expect(editor.state.doc.nodes[childTxtId()!].text).toBe('Saved Text')

    editor.change('Force delete ChildBlue, WidthVar, LabelVar', draft => {
      forceDeleteVariable(draft, 'childBlue')
      forceDeleteVariable(draft, 'widthVar')
      forceDeleteVariable(draft, 'labelVar')
    })

    const after = editor.state.doc
    expect(after.nodes[inst.id].width).toBe(240)
    expect(after.nodes[childTxtId()!].text).toBe('Saved Text')
    expect(after.nodes[childBgId()!].fills[0].color).toBe('#2563eb')
    expect(after.nodes[childBgId()!].fills[1].color).toBe('#22c55e')
    expect(after.nodes[childBgId()!].bindings).toEqual({ 'fills.1.color': 'secondGreen' })

    // Sibling live binding (`secondGreen`) must remain reactive across mode switches.
    editor.change('Switch mode to Dark', draft => {
      draft.designSystem!.activeModes.col = 'Dark'
    })
    expect(editor.state.doc.nodes[childBgId()!].fills[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[childBgId()!].fills[1].color).toBe('#15803d')
  })

  test('forceDeleteVariable materializes extended collection alias overrides instead of deleting them', () => {
    const doc = blank('Extended collection alias force delete')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections.brandExt = {
      name: 'BrandExt',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'base',
      overrides: {
        surface: { Dark: { alias: 'accent' } },
        border: { Dark: { alias: 'accentOverridden' } },
        accentOverridden: { Dark: '#9333ea' },
      },
    }
    sys.activeModes = { base: 'Light', brandExt: 'Light' }
    sys.variables.surface = {
      name: 'Surface',
      collection: 'base',
      kind: 'color',
      values: { Light: '#ffffff', Dark: '#111111' },
    }
    sys.variables.border = {
      name: 'Border',
      collection: 'base',
      kind: 'color',
      values: { Light: '#e5e7eb', Dark: '#374151' },
    }
    sys.variables.accent = {
      name: 'Accent',
      collection: 'base',
      kind: 'color',
      values: { Light: '#3b82f6', Dark: '#60a5fa' },
    }
    sys.variables.accentOverridden = {
      name: 'AccentOverridden',
      collection: 'base',
      kind: 'color',
      values: { Light: '#f43f5e', Dark: '#fb7185' },
    }

    const editor = makeEditor(doc)
    editor.change('Force delete Accent and AccentOverridden', draft => {
      forceDeleteVariable(draft, 'accent')
      forceDeleteVariable(draft, 'accentOverridden')
    })

    const after = editor.state.doc
    const overrides = after.designSystem?.collections.brandExt.overrides
    expect(overrides?.surface?.Dark).toBe('#60a5fa')
    expect(overrides?.border?.Dark).toBe('#9333ea')
    expect(overrides?.accentOverridden).toBeUndefined()
    expect(
      variableValue(after.designSystem!, 'surface', { base: 'Dark', brandExt: 'Dark' }, new Set(), 'brandExt'),
    ).toBe('#60a5fa')
    expect(() => validateDocument(after)).not.toThrow()
    expect(presentChrome('解除引用并删除变量资源', 'en')).toBe('Unbind and delete variable resource')
  })

  test('forceDeleteVariable fails closed when an extended collection override alias is cyclic', () => {
    const doc = blank('Extended collection cyclic alias')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.base = { name: 'Base', modes: ['Dark'], defaultMode: 'Dark' }
    sys.collections.ext = {
      name: 'Ext',
      modes: ['Dark'],
      defaultMode: 'Dark',
      extendsCollectionId: 'base',
      overrides: { surface: { Dark: { alias: 'a' } } },
    }
    sys.activeModes = { base: 'Dark', ext: 'Dark' }
    sys.variables.surface = { name: 'Surface', collection: 'base', kind: 'color', values: { Dark: '#111111' } }
    sys.variables.a = { name: 'A', collection: 'base', kind: 'color', values: { Dark: { alias: 'b' } } }
    sys.variables.b = { name: 'B', collection: 'base', kind: 'color', values: { Dark: { alias: 'a' } } }

    expect(() => forceDeleteVariable(doc, 'a')).toThrow()
    expect(doc.designSystem?.collections.ext.overrides?.surface?.Dark).toEqual({ alias: 'a' })
    expect(doc.designSystem?.variables.a).toBeDefined()
  })
})

describe('#6808 swapInstance prunes out-of-range indexed bindings and resets size bindings', () => {
  test('swapping a 2-fill instance with fills.1.color binding to a 1-fill master succeeds cleanly', () => {
    const doc = blank('Swap root indexed bindings')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.brandGreen = {
      name: 'BrandGreen',
      collection: 'col',
      kind: 'color',
      values: { Light: '#00aa55', Dark: '#16a34a' },
    }
    sys.variables.keepBlue = {
      name: 'KeepBlue',
      collection: 'col',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#1d4ed8' },
    }
    sys.variables.targetRed = {
      name: 'TargetRed',
      collection: 'col',
      kind: 'color',
      values: { Light: '#dc2626', Dark: '#b91c1c' },
    }

    const twoFills = node('frame', 0, 0, 120, 80)
    twoFills.name = 'CompTwoFills'
    twoFills.fills = [solidFill('#cccccc'), solidFill('#ffffff')]
    twoFills.component = { description: '', variants: {}, properties: {} }

    const oneFill = node('frame', 200, 0, 120, 80)
    oneFill.name = 'CompOneFill'
    oneFill.fills = [solidFill('#eeeeee')]
    oneFill.bindings = { 'fills.0.color': 'targetRed' }
    oneFill.component = { description: '', variants: {}, properties: {} }

    doc.nodes = { [twoFills.id]: twoFills, [oneFill.id]: oneFill }
    doc.pages[0].children = [twoFills.id, oneFill.id]

    const instOnlyOutOfRange = instantiate(doc, twoFills.id, doc.pages[0].id, 0, 120)
    instOnlyOutOfRange.instance!.overrides.$root = {
      bindings: { 'fills.1.color': 'brandGreen' },
    }

    const instMixed = instantiate(doc, twoFills.id, doc.pages[0].id, 200, 120)
    instMixed.instance!.overrides.$root = {
      bindings: { 'fills.0.color': 'keepBlue', 'fills.1.color': 'brandGreen' },
    }

    const editor = makeEditor(doc)
    const res1 = editor.change('Swap out-of-range instance', draft =>
      swapInstance(draft, instOnlyOutOfRange.id, oneFill.id),
    )
    expect(res1.status).toBe('committed')
    expect(editor.state.doc.nodes[instOnlyOutOfRange.id].instance?.componentId).toBe(oneFill.id)
    // All old overrides were pruned, so target component's own binding is inherited cleanly.
    expect(editor.state.doc.nodes[instOnlyOutOfRange.id].bindings).toEqual({ 'fills.0.color': 'targetRed' })
    expect(editor.state.doc.nodes[instOnlyOutOfRange.id].fills[0].color).toBe('#dc2626')

    const res2 = editor.change('Swap mixed instance', draft =>
      swapInstance(draft, instMixed.id, oneFill.id),
    )
    expect(res2.status).toBe('committed')
    expect(editor.state.doc.nodes[instMixed.id].instance?.componentId).toBe(oneFill.id)
    expect(editor.state.doc.nodes[instMixed.id].bindings).toEqual({ 'fills.0.color': 'keepBlue' })
    expect(editor.state.doc.nodes[instMixed.id].fills[0].color).toBe('#2563eb')
  })

  test('swapping when a matched child carries effects.0.radius binding onto an effectless target child succeeds cleanly', () => {
    const doc = blank('Swap child indexed bindings')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.blur = {
      name: 'Blur',
      collection: 'col',
      kind: 'number',
      values: { Light: 12, Dark: 20 },
    }

    const boxA = node('rectangle', 10, 10, 80, 50)
    boxA.name = 'Box'
    boxA.componentKey = 'box-a'
    boxA.effects = [dropShadowEffect(8)]

    const compA = node('frame', 0, 0, 100, 70)
    compA.name = 'CompA'
    compA.children = [boxA.id]
    compA.component = { description: '', variants: {}, properties: {} }

    const boxB = node('rectangle', 10, 10, 80, 50)
    boxB.name = 'Box'
    boxB.componentKey = 'box-b'
    boxB.effects = []

    const compB = node('frame', 160, 0, 100, 70)
    compB.name = 'CompB'
    compB.children = [boxB.id]
    compB.component = { description: '', variants: {}, properties: {} }

    doc.nodes = { [compA.id]: compA, [boxA.id]: boxA, [compB.id]: compB, [boxB.id]: boxB }
    doc.pages[0].children = [compA.id, compB.id]

    const inst = instantiate(doc, compA.id, doc.pages[0].id, 0, 120)
    inst.instance!.overrides['box-a'] = {
      bindings: { 'effects.0.radius': 'blur' },
    }

    const editor = makeEditor(doc)
    const res = editor.change('Swap child-bound instance', draft => swapInstance(draft, inst.id, compB.id))
    expect(res.status).toBe('committed')
    expect(editor.state.doc.nodes[inst.id].instance?.componentId).toBe(compB.id)
    expect(editor.state.doc.nodes[inst.id].instance?.overrides).toEqual({})
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('swapInstance preserves fills.1.color when the instance carries its own 2-fill override onto a 1-fill master', () => {
    const doc = blank('Swap keeps valid overridden stack bindings')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.brandGreen = {
      name: 'BrandGreen',
      collection: 'col',
      kind: 'color',
      values: { Light: '#00aa55', Dark: '#16a34a' },
    }

    const twoFills = node('frame', 0, 0, 120, 80)
    twoFills.fills = [solidFill('#cccccc'), solidFill('#ffffff')]
    twoFills.component = { description: '', variants: {}, properties: {} }

    const oneFill = node('frame', 200, 0, 120, 80)
    oneFill.fills = [solidFill('#eeeeee')]
    oneFill.component = { description: '', variants: {}, properties: {} }

    doc.nodes = { [twoFills.id]: twoFills, [oneFill.id]: oneFill }
    doc.pages[0].children = [twoFills.id, oneFill.id]

    const inst = instantiate(doc, twoFills.id, doc.pages[0].id, 0, 120)
    inst.instance!.overrides.$root = {
      fills: [solidFill('#111111'), solidFill('#00aa55')],
      bindings: { 'fills.1.color': 'brandGreen' },
    }

    const editor = makeEditor(doc)
    const res = editor.change('Swap preserving overridden 2-fill stack', draft =>
      swapInstance(draft, inst.id, oneFill.id),
    )
    expect(res.status).toBe('committed')
    const after = editor.state.doc.nodes[inst.id]
    expect(after.fills).toHaveLength(2)
    expect(after.bindings).toEqual({ 'fills.1.color': 'brandGreen' })
    expect(after.fills[1].color).toBe('#00aa55')
  })

  test('swapInstance with keepSize=false clears width/height bindings and resets cleanly to target component dimensions', () => {
    const doc = blank('Swap keepSize false')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.instW = {
      name: 'InstW',
      collection: 'col',
      kind: 'number',
      values: { Light: 220, Dark: 260 },
    }
    sys.variables.instH = {
      name: 'InstH',
      collection: 'col',
      kind: 'number',
      values: { Light: 140, Dark: 160 },
    }

    const compA = node('frame', 0, 0, 120, 60)
    compA.name = 'CompA'
    compA.component = { description: '', variants: {}, properties: {} }

    const compB = node('frame', 200, 0, 180, 90)
    compB.name = 'CompB'
    compB.component = { description: '', variants: {}, properties: {} }

    doc.nodes = { [compA.id]: compA, [compB.id]: compB }
    doc.pages[0].children = [compA.id, compB.id]

    const inst = instantiate(doc, compA.id, doc.pages[0].id, 0, 120)
    inst.instance!.overrides.$root = {
      bindings: { width: 'instW', height: 'instH' },
    }

    const editor = makeEditor(doc)
    expect(editor.state.doc.nodes[inst.id].width).toBe(220)
    expect(editor.state.doc.nodes[inst.id].height).toBe(140)

    const res = editor.change('Swap with keepSize=false', draft =>
      swapInstance(draft, inst.id, compB.id, undefined, false),
    )
    expect(res.status).toBe('committed')
    const swapped = editor.state.doc.nodes[inst.id]
    expect(swapped.instance?.componentId).toBe(compB.id)
    expect(swapped.width).toBe(180)
    expect(swapped.height).toBe(90)
    expect(swapped.bindings).toBeUndefined()
    expect(swapped.instance?.overrides.$root).toBeUndefined()
  })
})

describe('#6807 Copy/Paste Properties and Sketch selective paste variable bindings', () => {
  test('text->text pasteProperties clears textRuns.* bindings and commits without Binding property does not exist', () => {
    const doc = blank('Text to text pasteProperties')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.brandRed = {
      name: 'BrandRed',
      collection: 'col',
      kind: 'color',
      values: { Light: '#ef4444', Dark: '#dc2626' },
    }

    const sourceText = node('text', 0, 0, 160, 40)
    sourceText.text = 'Source Text'
    sourceText.fontSize = 26
    sourceText.fills = [solidFill('#00aa55')]

    const targetText = node('text', 0, 60, 160, 40)
    targetText.text = 'BoundRunText'
    targetText.fontSize = 16
    targetText.fills = [solidFill('#111111')]
    targetText.textRuns = [{ start: 0, end: 12, color: '#ef4444' }]
    targetText.bindings = { 'textRuns.0.color': 'brandRed' }

    doc.nodes = { [sourceText.id]: sourceText, [targetText.id]: targetText }
    doc.pages[0].children = [sourceText.id, targetText.id]

    const editor = makeEditor(doc)
    const packet = readProperties(copyProperties(editor.state.doc, sourceText.id, 'all'))
    const res = editor.change('Paste text properties', draft =>
      pasteProperties(draft, [targetText.id], packet),
    )
    expect(res.status).toBe('committed')
    const after = editor.state.doc.nodes[targetText.id]
    expect(after.fontSize).toBe(26)
    expect(after.fills[0].color).toBe('#00aa55')
    expect(after.textRuns).toBeUndefined()
    expect(after.bindings).toBeUndefined()
  })

  test('shape->text pasteProperties and Sketch fills-replace/fills-append clear textRuns.0.color bindings so pasted fill is visible', () => {
    const doc = blank('Shape to text fill paste')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.brandRed = {
      name: 'BrandRed',
      collection: 'col',
      kind: 'color',
      values: { Light: '#ef4444', Dark: '#dc2626' },
    }

    const greenRect = node('rectangle', 0, 0, 100, 60)
    greenRect.fills = [solidFill('#00aa55')]

    const makeRichText = (y: number): DesignNode => {
      const t = node('text', 0, y, 160, 40)
      t.text = 'BoundRunText'
      t.fontSize = 16
      t.fills = [solidFill('#111111')]
      t.textRuns = [{ start: 0, end: 12, color: '#ef4444' }]
      t.bindings = { 'textRuns.0.color': 'brandRed' }
      return t
    }
    const tAll = makeRichText(80)
    const tReplace = makeRichText(140)
    const tAppend = makeRichText(200)

    doc.nodes = {
      [greenRect.id]: greenRect,
      [tAll.id]: tAll,
      [tReplace.id]: tReplace,
      [tAppend.id]: tAppend,
    }
    doc.pages[0].children = [greenRect.id, tAll.id, tReplace.id, tAppend.id]

    const editor = makeEditor(doc)
    const packet = readProperties(copyProperties(editor.state.doc, greenRect.id, 'all'))

    editor.change('Paste all onto rich text', draft => pasteProperties(draft, [tAll.id], packet))
    editor.change('Selective fills-replace onto rich text', draft =>
      pasteSelectiveProperties(draft, [tReplace.id], packet, 'fills-replace'),
    )
    editor.change('Selective fills-append onto rich text', draft =>
      pasteSelectiveProperties(draft, [tAppend.id], packet, 'fills-append'),
    )

    for (const id of [tAll.id, tReplace.id, tAppend.id]) {
      const n = editor.state.doc.nodes[id]
      expect(n.bindings?.['textRuns.0.color']).toBeUndefined()
      expect(n.textRuns?.[0]?.color).toBeUndefined()
      expect(n.fills.at(-1)?.color).toBe('#00aa55')
    }
  })

  test('Sketch selective paste size and layout unbind width/height/layout.*/sizing.* so pasted values do not snap back', () => {
    const doc = blank('Selective paste size and layout')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.wVar = { name: 'W', collection: 'col', kind: 'number', values: { Light: 120, Dark: 140 } }
    sys.variables.hVar = { name: 'H', collection: 'col', kind: 'number', values: { Light: 120, Dark: 140 } }
    sys.variables.gapVar = { name: 'Gap', collection: 'col', kind: 'number', values: { Light: 8, Dark: 12 } }
    sys.variables.padVar = { name: 'Pad', collection: 'col', kind: 'number', values: { Light: 10, Dark: 14 } }
    sys.variables.minWVar = { name: 'MinW', collection: 'col', kind: 'number', values: { Light: 80, Dark: 90 } }
    sys.variables.keepFill = { name: 'KeepFill', collection: 'col', kind: 'color', values: { Light: '#10b981', Dark: '#059669' } }

    const src = node('frame', 0, 0, 320, 240)
    src.layout = { ...defaultLayout(), mode: 'horizontal', gap: 36, padding: [24, 24, 24, 24] }
    src.sizing = { ...defaultSizing(), minWidth: 200 }

    const dst = node('frame', 400, 0, 120, 120)
    dst.fills = [solidFill('#10b981')]
    dst.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, padding: [10, 10, 10, 10] }
    dst.sizing = { ...defaultSizing(), minWidth: 80 }
    dst.bindings = {
      width: 'wVar',
      height: 'hVar',
      'layout.gap': 'gapVar',
      'layout.padding.0': 'padVar',
      'sizing.minWidth': 'minWVar',
      'fills.0.color': 'keepFill',
    }

    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]

    const editor = makeEditor(doc)
    const packet = readProperties(copyProperties(editor.state.doc, src.id, 'all'))

    editor.change('Selective paste size', draft =>
      pasteSelectiveProperties(draft, [dst.id], packet, 'size'),
    )
    expect(editor.state.doc.nodes[dst.id].width).toBe(320)
    expect(editor.state.doc.nodes[dst.id].height).toBe(240)
    expect(editor.state.doc.nodes[dst.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[dst.id].bindings?.height).toBeUndefined()
    expect(editor.state.doc.nodes[dst.id].bindings?.['fills.0.color']).toBe('keepFill')

    editor.change('Selective paste layout', draft =>
      pasteSelectiveProperties(draft, [dst.id], packet, 'layout'),
    )
    const after = editor.state.doc.nodes[dst.id]
    expect(after.layout?.mode).toBe('horizontal')
    expect(after.layout?.gap).toBe(36)
    expect(after.layout?.padding).toEqual([24, 24, 24, 24])
    expect(after.sizing?.minWidth).toBe(200)
    expect(after.bindings).toEqual({ 'fills.0.color': 'keepFill' })
  })
})

describe('#6806 Eyedropper and Figma Shift+Click variable eyedropper binding preservation', () => {
  test('applySampledColorToNode preserves unrelated gradient stops and fill/stroke opacity & width bindings', () => {
    const doc = blank('Eyedropper preserve bindings')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.red = { name: 'Red', collection: 'col', kind: 'color', values: { Light: '#ef4444', Dark: '#dc2626' } }
    sys.variables.blue = { name: 'Blue', collection: 'col', kind: 'color', values: { Light: '#3b82f6', Dark: '#2563eb' } }
    sys.variables.op = { name: 'Op', collection: 'col', kind: 'number', values: { Light: 0.65, Dark: 0.5 } }
    sys.variables.sw = { name: 'SW', collection: 'col', kind: 'number', values: { Light: 4, Dark: 6 } }

    const grad = node('rectangle', 0, 0, 100, 80)
    grad.fills = [linearGradientFill('#ef4444', '#3b82f6', 0.65)]
    grad.bindings = {
      'fills.0.stops.0.color': 'red',
      'fills.0.stops.1.color': 'blue',
      'fills.0.opacity': 'op',
    }

    const solid = node('rectangle', 140, 0, 100, 80)
    solid.fills = [solidFill('#ef4444', 0.65)]
    solid.strokes = [stroke('#ef4444', 4)]
    solid.bindings = {
      'fills.0.color': 'red',
      'fills.0.opacity': 'op',
      'strokes.0.paint.color': 'red',
      'strokes.0.paint.opacity': 'op',
      'strokes.0.width': 'sw',
    }

    doc.nodes = { [grad.id]: grad, [solid.id]: solid }
    doc.pages[0].children = [grad.id, solid.id]

    const editor = makeEditor(doc)
    editor.change('Sample gradient stop 0', draft => {
      applySampledColorToNode(draft.nodes[grad.id], '#00ff00', 'fill', { channel: 'fill', stopIndex: 0 })
    })
    const afterGrad = editor.state.doc.nodes[grad.id]
    expect(afterGrad.fills[0].kind).toBe('linear')
    expect(afterGrad.fills[0].stops[0].color).toBe('#00ff00')
    expect(afterGrad.fills[0].stops[1].color).toBe('#3b82f6')
    expect(afterGrad.bindings).toEqual({
      'fills.0.stops.1.color': 'blue',
      'fills.0.opacity': 'op',
    })

    editor.change('Sample solid fill and stroke', draft => {
      applySampledColorToNode(draft.nodes[solid.id], '#00aa55', 'fill', null)
      applySampledColorToNode(draft.nodes[solid.id], '#22c55e', 'stroke', null)
    })
    const afterSolid = editor.state.doc.nodes[solid.id]
    expect(afterSolid.fills[0].color).toBe('#00aa55')
    expect(afterSolid.strokes[0].paint.color).toBe('#22c55e')
    expect(afterSolid.bindings).toEqual({
      'fills.0.opacity': 'op',
      'strokes.0.paint.opacity': 'op',
      'strokes.0.width': 'sw',
    })
  })

  test('Figma Shift+Click bindFigmaColorReference preserves cross-row fill/stroke weight & opacity, converts gradients to solid, and clears rich text run colors', () => {
    const doc = blank('Figma Shift+Click eyedropper')
    doc.schemaVersion = 42
    const sys = addVarSystem(doc)
    sys.variables.brandRed = { name: 'BrandRed', collection: 'col', kind: 'color', values: { Light: '#ef4444', Dark: '#dc2626' } }
    sys.variables.brandGreen = { name: 'BrandGreen', collection: 'col', kind: 'color', values: { Light: '#00aa55', Dark: '#16a34a' } }
    sys.variables.brandBlue = { name: 'BrandBlue', collection: 'col', kind: 'color', values: { Light: '#3b82f6', Dark: '#2563eb' } }
    sys.variables.fillOp = { name: 'FillOp', collection: 'col', kind: 'number', values: { Light: 0.7, Dark: 0.5 } }
    sys.variables.strokeW = { name: 'StrokeW', collection: 'col', kind: 'number', values: { Light: 3, Dark: 5 } }

    const greenSource = node('rectangle', 0, 0, 80, 80)
    greenSource.fills = [solidFill('#00aa55')]
    greenSource.strokes = [stroke('#00aa55', 2)]
    greenSource.bindings = {
      'fills.0.color': 'brandGreen',
      'strokes.0.paint.color': 'brandGreen',
    }

    const twoFillTarget = node('rectangle', 100, 0, 80, 80)
    twoFillTarget.fills = [solidFill('#ef4444', 0.7), solidFill('#888888', 0.7)]
    twoFillTarget.bindings = {
      'fills.0.color': 'brandRed',
      'fills.0.opacity': 'fillOp',
      'fills.1.opacity': 'fillOp',
    }

    const strokeTarget = node('rectangle', 200, 0, 80, 80)
    strokeTarget.fills = [solidFill('#ffffff')]
    strokeTarget.strokes = [stroke('#ef4444', 3), stroke('#999999', 2)]
    strokeTarget.bindings = {
      'strokes.0.paint.color': 'brandRed',
      'strokes.0.width': 'strokeW',
      'strokes.1.width': 'strokeW',
      'strokes.1.paint.opacity': 'fillOp',
    }

    const gradTarget = node('rectangle', 300, 0, 80, 80)
    gradTarget.fills = [linearGradientFill('#ef4444', '#3b82f6', 0.7)]
    gradTarget.bindings = {
      'fills.0.stops.0.color': 'brandRed',
      'fills.0.stops.1.color': 'brandBlue',
      'fills.0.opacity': 'fillOp',
    }

    const richText = node('text', 400, 0, 140, 40)
    richText.text = 'Hello'
    richText.fills = [solidFill('#111111')]
    richText.textRuns = [{ start: 0, end: 5, color: '#ef4444' }]
    richText.bindings = { 'textRuns.0.color': 'brandRed' }

    doc.nodes = {
      [greenSource.id]: greenSource,
      [twoFillTarget.id]: twoFillTarget,
      [strokeTarget.id]: strokeTarget,
      [gradTarget.id]: gradTarget,
      [richText.id]: richText,
    }
    doc.pages[0].children = [
      greenSource.id,
      twoFillTarget.id,
      strokeTarget.id,
      gradTarget.id,
      richText.id,
    ]

    const editor = makeEditor(doc)
    const fillRef = figmaEyedropperReferenceForNode(editor, greenSource.id)
    expect(fillRef).toEqual({ variableId: 'brandGreen', channel: 'fill' })

    expect(bindFigmaColorReference(editor, [twoFillTarget.id, gradTarget.id, richText.id], fillRef!)).toBe(3)
    expect(bindFigmaColorReference(editor, [strokeTarget.id], { variableId: 'brandGreen', channel: 'stroke' })).toBe(1)

    const after = editor.state.doc
    // 1. Two-fill layer keeps Fill 0 bindings and Fill 1 opacity intact.
    expect(after.nodes[twoFillTarget.id].bindings).toEqual({
      'fills.0.color': 'brandRed',
      'fills.0.opacity': 'fillOp',
      'fills.1.opacity': 'fillOp',
      'fills.1.color': 'brandGreen',
    })
    expect(after.nodes[twoFillTarget.id].fills[1].color).toBe('#00aa55')

    // 2. Stroke layer keeps Stroke 0 bindings and Stroke 1 width/opacity intact.
    expect(after.nodes[strokeTarget.id].bindings).toEqual({
      'strokes.0.paint.color': 'brandRed',
      'strokes.0.width': 'strokeW',
      'strokes.1.width': 'strokeW',
      'strokes.1.paint.opacity': 'fillOp',
      'strokes.1.paint.color': 'brandGreen',
    })
    expect(after.nodes[strokeTarget.id].strokes[1].paint.color).toBe('#00aa55')

    // 3. Gradient target converts cleanly to solid paint with no ghost stops, keeping opacity binding.
    expect(after.nodes[gradTarget.id].fills[0].kind).toBe('solid')
    expect(after.nodes[gradTarget.id].fills[0].stops).toEqual([])
    expect(after.nodes[gradTarget.id].fills[0].color).toBe('#00aa55')
    expect(after.nodes[gradTarget.id].bindings).toEqual({
      'fills.0.opacity': 'fillOp',
      'fills.0.color': 'brandGreen',
    })

    // 4. Rich text clears textRuns[0].color and textRuns.0.color binding so green fill renders cleanly.
    expect(after.nodes[richText.id].fills[0].color).toBe('#00aa55')
    expect(after.nodes[richText.id].textRuns?.[0]?.color).toBeUndefined()
    expect(after.nodes[richText.id].bindings).toEqual({ 'fills.0.color': 'brandGreen' })
    expect(() => validateDocument(after)).not.toThrow()
  })
})
