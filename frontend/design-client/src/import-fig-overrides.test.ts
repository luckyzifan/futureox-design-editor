import { expect, test } from 'vitest'
import { importFigComponents } from './import-fig-components'
import { blank, defaultSizing, defaultTextStyle, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { matchBundledImportFonts } from './bundled-import-fonts'
import { retainFigTextBoxes } from './import-fig'
import { prepareDocumentForEditing } from './kernel/picking'
import { Editor } from './engine'

test('a FIG instance keeps its measured face and box until its text inputs change', async () => {
  const doc = blank('Measured FIG instance')
  doc.schemaVersion = 12
  const main = node('frame', 0, 0, 200, 60)
  const label = node('text', 12, 0, 38, 21)
  label.text = 'Name'
  label.fontSize = 14
  label.textStyle = { ...defaultTextStyle(), weight: 500, lineHeight: 1.5, lineBoxBaseline: 'figma-pixel-leading' }
  label.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  const instance = node('frame', 0, 80, 200, 60)
  main.children = [label.id]
  doc.nodes = { [main.id]: main, [label.id]: label, [instance.id]: instance }
  doc.pages[0].children.push(main.id, instance.id)
  doc.designSystem = emptySystem()
  const modern = 'e837165aedb031ea74872c5983a3217d1c190a1a'
  const legacy = '01be8feaed323d19eeccf16fd79ea3b74206cfdb'
  doc.designSystem.fontSources = { [label.id]: { style: 'Poppins-Medium', digest: modern } }
  const face = { family: 'Poppins', style: 'Medium', postscript: 'Poppins-Medium' }
  const records = new Map<string, any>([
    ['main', { type: 'SYMBOL' }],
    ['label', { type: 'TEXT', fontName: face }],
    ['instance', {
      type: 'INSTANCE', symbolData: { symbolID: 'main' },
      derivedSymbolData: [{
        guidPath: { guids: ['label'] },
        size: { x: 43, y: 21 },
        transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 9, m12: 0 },
        derivedTextData: {
          baselines: [{ firstCharacter: 0, endCharacter: 4 }],
          fontMetaData: [{ key: face, fontDigest: Uint8Array.from(Buffer.from(legacy, 'hex')) }],
        },
      }],
    }],
  ])
  const ids = new Map([['main', main.id], ['label', label.id], ['instance', instance.id]])
  const layouts = importFigComponents(doc, records, ids, () => paint('#000'), () => [])
  expect(layouts).toHaveLength(1)
  await matchBundledImportFonts(doc, undefined, layouts)
  retainFigTextBoxes(doc)
  const resolve = (value: typeof doc) => {
    const prepared = prepareDocumentForEditing(value)
    return Object.values(prepared.nodes).find(n => n.instanceOrigin?.owner === instance.id && n.instanceOrigin.source === label.id)!
  }
  const resolved = resolve(structuredClone(doc))
  expect(resolved.textStyle?.fontId).toMatch(/^2f0180fd/)
  expect(resolved.width).toBe(43)
  expect(resolved.transform[4]).toBe(9)
  expect(label.textStyle.fontId).toMatch(/^90373e7d/)

  const changed = structuredClone(doc)
  changed.nodes[label.id].text = 'Modified'
  const edited = resolve(changed)
  expect(edited.text).toBe('Modified')
  expect(edited.textStyle?.fontId).toBe(label.textStyle.fontId)
  expect(edited.transform[4]).toBe(12)

  const explicit = structuredClone(doc)
  explicit.nodes[instance.id].instance!.overrides[label.id] = { textStyle: label.textStyle }
  expect(resolve(explicit).textStyle?.fontId).toBe(label.textStyle.fontId)

  const editor = new Editor(blank('Receiving document'))
  try {
    const [group] = editor.appendDocument(doc)
    const copiedOwner = editor.state.doc.nodes[group].children.find(id => editor.state.doc.nodes[id].instance)!
    expect(copiedOwner).not.toBe(instance.id)
    const occurrence = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === copiedOwner && n.kind === 'text')!
    expect(occurrence).toMatchObject({ width: 43, height: 21 })
    expect(occurrence.transform[4]).toBe(9)
    expect(occurrence.textStyle?.fontId).toBe(resolve(doc).textStyle?.fontId)
  } finally { editor.dispose() }
})

test('component properties with several targets and stroke overrides are kept', () => {
  const doc = blank('组件')
  const main = node('frame', 0, 0, 120, 48)
  const labelFrame = node('frame', 0, 0, 48, 20)
  const labelText = node('text', 0, 0, 40, 16)
  labelText.text = 'Label'
  const instance = node('frame', 0, 60, 120, 48)
  main.children = [labelFrame.id]
  labelFrame.children = [labelText.id]
  doc.nodes = { [main.id]: main, [labelFrame.id]: labelFrame, [labelText.id]: labelText, [instance.id]: instance }
  const records = new Map<string, any>([
    ['sym', { type: 'SYMBOL', componentPropDefs: [
      { id: { sessionID: 1, localID: 8 }, name: 'Label', type: 'BOOL', initialValue: { boolValue: true } },
      { id: { sessionID: 1, localID: 9 }, name: 'Input', type: 'BOOL', initialValue: { boolValue: true } },
    ] }],
    ['frame', { type: 'FRAME', name: 'Label', componentPropRefs: [{ defID: { sessionID: 1, localID: 8 }, componentPropNodeField: 'VISIBLE' }] }],
    ['text', { type: 'TEXT', name: 'Label', componentPropRefs: [{ defID: { sessionID: 1, localID: 8 }, componentPropNodeField: 'VISIBLE' }] }],
    ['inst', { type: 'INSTANCE', symbolData: { symbolID: 'sym', symbolOverrides: [{
      guidPath: { guids: ['text'] },
      styleIdForFill: { guid: { sessionID: 4294967295, localID: 4294967295 } },
      strokePaints: [{ type: 'SOLID', color: { r: 0.1, g: 0.2, b: 0.3, a: 1 }, opacity: 1, visible: true }],
      strokeWeight: 2,
    }] } }],
  ])
  const ids = new Map([['sym', main.id], ['frame', labelFrame.id], ['text', labelText.id], ['inst', instance.id]])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#000000'), (record) => [{ ...stroke('#123456', record.strokeWeight ?? 1) }], { add: (message) => warnings.add(message) })
  const properties = doc.nodes[main.id].component!.properties
  expect(properties['1:8'].targetKey).toBe(labelFrame.id)
  expect(properties['1:8'].alsoTargets).toEqual([labelText.id])
  expect(properties['1:9'].unbound).toBe(true)
  expect([...warnings].some(message => message.includes('没有唯一目标'))).toBe(false)
  const overrides = doc.nodes[instance.id].instance!.overrides[labelText.id]
  expect(overrides.strokes).toEqual([expect.objectContaining({ width: 2 })])
  expect([...warnings].some(message => message.includes('styleIdForFill') || message.includes('strokePaints'))).toBe(false)
})

test('executable instance overrides land in kernel fields and consumption maps are kept', () => {
  const doc = blank('覆盖')
  const main = node('frame', 0, 0, 120, 80)
  const shape = node('rectangle', 0, 0, 40, 20)
  shape.strokes = [{ ...stroke('#ff0000', 1), align: 'center' }]
  shape.radii = [0, 0, 0, 0]
  const instance = node('frame', 0, 100, 120, 80)
  main.children = [shape.id]
  doc.nodes = { [main.id]: main, [shape.id]: shape, [instance.id]: instance }
  const records = new Map<string, any>([
    ['sym', { type: 'SYMBOL', size: { x: 120, y: 80 }, stackMode: 'VERTICAL', stackSpacing: 4, stackHorizontalPadding: 2, stackVerticalPadding: 2 }],
    ['shape', { type: 'RECTANGLE', parentIndex: { guid: 'sym' } }],
    ['9:3', { type: 'VARIABLE', key: 'width-token', variableResolvedType: 'FLOAT' }],
    ['inst', { type: 'INSTANCE', symbolData: { symbolID: 'sym', symbolOverrides: [
      {
        guidPath: { guids: ['shape'] },
        cornerRadius: 8,
        rectangleTopLeftCornerRadius: 2,
        size: { x: 50, y: 30 },
        strokeAlign: 'INSIDE',
        strokeWeight: 6,
        borderStrokeWeightsIndependent: true,
        borderTopWeight: 1,
        borderRightWeight: 4,
        pluginData: [{ key: 'k', value: 'v' }],
        effects: [{ type: 'DROP_SHADOW' }],
        variableConsumptionMap: { entries: [
          { variableField: 'WIDTH', variableData: { value: { alias: { assetRef: { key: 'width-token' }, guid: { sessionID: 9, localID: 3 } } } } },
          { variableField: 'STROKE_WEIGHT', variableData: { value: { alias: { guid: { sessionID: 9, localID: 3 } } } } },
        ] },
        parameterConsumptionMap: { entries: [{ variableField: 'WIDTH' }] },
      },
    ] } }],
  ])
  const ids = new Map([['sym', main.id], ['shape', shape.id], ['inst', instance.id], ['9:3', 'var-width']])
  const warnings = new Set<string>()
  const receipts = new Map<string, Record<string, string>>()
  importFigComponents(doc, records, ids, () => paint('#000000'), (record) => [{ ...stroke('#123456', record.strokeWeight ?? 1) }], { add: (message) => warnings.add(message) }, receipts, () => [{ id: 'e', kind: 'shadow', visible: true, radius: 4, x: 0, y: 0, spread: 0, color: '#000000', opacity: 1, amount: 0 }])
  const first = doc.nodes[instance.id].instance!.overrides[shape.id]
  expect(first.radii).toEqual([2, 8, 8, 8])
  expect(first.width).toBe(50)
  expect(first.height).toBe(30)
  expect(first.strokes).toEqual([expect.objectContaining({ width: 6, align: 'inside' })])
  expect(first.strokeWeights).toEqual([1, 4, 6, 6])
  expect(first.effects).toEqual([expect.objectContaining({ kind: 'shadow', radius: 4 })])
  expect((first.bindings as Record<string, string>).width).toBe('9:3')
  expect((first.bindings as Record<string, string>)['strokes.0.width']).toBe('9:3')
  expect([...warnings].some(message => message.includes('pluginData'))).toBe(true)
  expect([...warnings].some(message => message.includes('borderStrokeWeightsIndependent'))).toBe(false)
  expect([...warnings].some(message => message.includes('variableConsumptionMap.STROKE_WEIGHT'))).toBe(false)
  expect([...warnings].some(message => message.includes('parameterConsumptionMap.WIDTH'))).toBe(true)
  expect([...warnings].some(message => message.includes('cornerRadius') || message.includes('strokeAlign'))).toBe(false)
  const kept = receipts.get(instance.id)?.figOverrideVariableConsumption ?? ''
  expect(kept).toContain('STROKE_WEIGHT')
  expect(kept).toContain('parameterConsumptionMap')
})

test('in-file auto-layout and font variants execute while missing targets stay reported', () => {
  const doc = blank('布局')
  const main = node('frame', 0, 0, 200, 160)
  const frame = node('frame', 0, 0, 80, 40)
  const child = node('rectangle', 0, 0, 20, 20)
  const text = node('text', 0, 0, 40, 16)
  text.text = 'Ag'
  text.fontSize = 16
  const instance = node('frame', 0, 180, 200, 160)
  main.children = [frame.id, child.id, text.id]
  doc.nodes = { [main.id]: main, [frame.id]: frame, [child.id]: child, [text.id]: text, [instance.id]: instance }
  const records = new Map<string, any>([
    ['9:3', { type: 'VARIABLE', key: 'radius', variableResolvedType: 'FLOAT' }],
    ['sym', { type: 'SYMBOL', stackMode: 'VERTICAL', stackSpacing: 4, stackHorizontalPadding: 2, stackVerticalPadding: 2 }],
    ['frame', { type: 'FRAME', parentIndex: { guid: 'sym' }, stackMode: 'HORIZONTAL', stackSpacing: 4, stackHorizontalPadding: 1, stackVerticalPadding: 1 }],
    ['child', { type: 'RECTANGLE', parentIndex: { guid: 'sym' } }],
    ['text', { type: 'TEXT', parentIndex: { guid: 'sym' }, textData: { characters: 'Ag' }, fontSize: 16 }],
    ['inst', { type: 'INSTANCE', symbolData: { symbolID: 'sym', symbolOverrides: [
      { guidPath: { guids: ['frame'] }, stackSpacing: 12, stackHorizontalPadding: 6, stackVerticalPadding: 3, stackPaddingRight: 9, stackPrimarySizing: 'FIXED', proportionsConstrained: true },
      { guidPath: { guids: ['child'] }, stackChildAlignSelf: 'STRETCH', stackChildPrimaryGrow: 1 },
      { guidPath: { guids: ['text'] }, fontVariantCommonLigatures: false, fontVariantCaps: 'SMALL', toggledOnOTFeatures: ['KERN'], textTracking: 120, lineHeight: { units: 'PIXELS', value: 24 }, fontName: { family: 'Inter', style: 'Bold' }, variableConsumptionMap: { entries: [{ variableField: 'RECTANGLE_TOP_LEFT_CORNER_RADIUS', variableData: { value: { alias: { guid: { sessionID: 9, localID: 3 } } } } }] } },
      { guidPath: { guids: ['44:1'] }, stackPaddingRight: 4, fontVariantCaps: 'SMALL', fontVariantNumericFraction: 'NOT_A_FRACTION' },
    ] } }],
  ])
  const ids = new Map([['sym', main.id], ['frame', frame.id], ['child', child.id], ['text', text.id], ['inst', instance.id]])
  const warnings = new Set<string>()
  const receipts = new Map<string, Record<string, string>>()
  importFigComponents(doc, records, ids, () => paint('#000000'), () => [], { add: (message) => warnings.add(message) }, receipts)
  const frameFields = doc.nodes[instance.id].instance!.overrides[frame.id]
  expect((frameFields.layout as { gap: number; padding: number[] }).gap).toBe(12)
  expect((frameFields.layout as { padding: number[] }).padding).toEqual([3, 9, 3, 6])
  expect(frameFields.constrainProportions).toBe(true)
  const childFields = doc.nodes[instance.id].instance!.overrides[child.id]
  expect(childFields.sizing).toEqual(expect.objectContaining({ width: 'fill', height: 'fill', alignSelf: 'stretch' }))
  const textFields = doc.nodes[instance.id].instance!.overrides[text.id]
  expect((textFields.textStyle as { features: string[]; letterSpacing: number; lineHeight: number; weight: number }).letterSpacing).toBe(120)
  expect((textFields.textStyle as { lineHeight: number }).lineHeight).toBe(1.5)
  expect((textFields.textStyle as { lineBoxBaseline?: string }).lineBoxBaseline).toBe('figma-pixel-leading')
  expect((textFields.textStyle as { weight: number }).weight).toBe(700)
  expect((textFields.textStyle as { features: string[] }).features).toEqual(expect.arrayContaining(['-liga', '-clig', 'smcp', 'kern']))
  expect((textFields.bindings as Record<string, string>)['radii.0']).toBe('9:3')
  const missing = doc.nodes[instance.id].instance!.overrides['44:1']
  expect(missing.layout).toBeUndefined()
  expect((missing.textStyle as { features: string[] }).features).toEqual(['smcp'])
  const messages = [...warnings]
  expect(messages.some(message => message.includes('stackPaddingRight'))).toBe(true)
  expect(messages.some(message => message.includes('fontVariantNumericFraction'))).toBe(true)
  expect(messages.some(message => message.includes('textTracking') || message.includes('lineHeight'))).toBe(false)
  expect(messages.some(message => message.includes('fontName.family=Inter'))).toBe(true)
  expect(messages.some(message => message.includes('fontVariantCaps') || message.includes('stackSpacing') || message.includes('stackChildAlignSelf'))).toBe(false)
  expect(receipts.get(instance.id)?.figOverrideVariableConsumption).toContain('RECTANGLE_TOP_LEFT_CORNER_RADIUS')
})

test.each([
  ['CENTER', 'center'],
  ['STRETCH', 'stretch'],
])('legacy stackCounterAlign=%s instance override maps to child self alignment', (source, target) => {
  const doc = blank('旧自对齐')
  const main = node('frame', 0, 0, 200, 100)
  const child = node('rectangle', 0, 0, 20, 10)
  const instance = node('frame', 0, 120, 200, 100)
  main.children = [child.id]
  doc.nodes = { [main.id]: main, [child.id]: child, [instance.id]: instance }
  const records = new Map<string, any>([
    ['sym', { type: 'SYMBOL', stackMode: 'HORIZONTAL' }],
    ['child', { type: 'RECTANGLE', parentIndex: { guid: 'sym' } }],
    ['inst', {
      type: 'INSTANCE',
      symbolData: {
        symbolID: 'sym',
        symbolOverrides: [{ guidPath: { guids: ['child'] }, stackCounterAlign: source }],
      },
    }],
  ])
  const ids = new Map([['sym', main.id], ['child', child.id], ['inst', instance.id]])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#000000'), () => [], {
    add: (message) => warnings.add(message),
  })
  const fields = doc.nodes[instance.id].instance!.overrides[child.id]
  expect(fields.sizing).toEqual(
    expect.objectContaining({
      alignSelf: target,
      ...(source === 'STRETCH' ? { height: 'fill' } : {}),
    }),
  )
  expect([...warnings]).toEqual([])
})

test('instance override variable modes select a mode from the imported collection', () => {
  const doc = blank('模式')
  const main = node('frame', 0, 0, 40, 24)
  const shape = node('rectangle', 0, 0, 40, 24)
  const instance = node('frame', 0, 40, 40, 24)
  main.children = [shape.id]
  doc.nodes = { [main.id]: main, [shape.id]: shape, [instance.id]: instance }
  const records = new Map<string, any>([
    ['set', { type: 'VARIABLE_SET', name: 'Tokens', key: 'set-key', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
      { name: 'Dark', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['gap', { type: 'VARIABLE', key: 'gap-key', variableResolvedType: 'FLOAT' }],
    ['sym', { type: 'SYMBOL' }],
    ['shape', { type: 'RECTANGLE' }],
    ['inst', { type: 'INSTANCE', symbolData: { symbolID: 'sym', symbolOverrides: [{
      guidPath: { guids: ['shape'] },
      variableModeBySetMap: { entries: [
        { variableSetID: { assetRef: { key: 'set-key' } }, variableModeID: { sessionID: 9, localID: 2 } },
        { variableSetID: { assetRef: { key: 'missing' } }, variableModeID: { sessionID: 9, localID: 9 } },
      ] },
    }] } }],
  ])
  const warnings = new Set<string>()
  importFigComponents(doc, records, new Map([['sym', main.id], ['shape', shape.id], ['inst', instance.id]]), () => paint('#000000'), () => [], { add: (message) => warnings.add(message) })
  expect(doc.nodes[instance.id].instance?.overrides[shape.id].variableModes).toEqual({ 'set-key': 'Dark' })
  expect([...warnings].some(message => message.includes('variableModeBySetMap'))).toBe(true)
})

test('nested component property assignments execute only when the target exists', () => {
  const doc = blank('属性')
  const outer = node('frame', 0, 0, 120, 80)
  const nested = node('frame', 0, 0, 80, 40)
  const inner = node('frame', 0, 0, 80, 40)
  const shown = node('rectangle', 0, 0, 20, 20)
  const icon = node('frame', 0, 0, 16, 16)
  const leaf = node('frame', 0, 0, 16, 16)
  const replacement = node('frame', 0, 0, 16, 16)
  const instance = node('frame', 0, 100, 120, 80)
  outer.children = [nested.id]
  inner.children = [shown.id, icon.id]
  doc.nodes = {
    [outer.id]: outer, [nested.id]: nested, [inner.id]: inner, [shown.id]: shown,
    [icon.id]: icon, [leaf.id]: leaf, [replacement.id]: replacement, [instance.id]: instance,
  }
  const records = new Map<string, any>([
    ['inner', { type: 'SYMBOL', componentPropDefs: [
      { id: 'shown', name: 'Shown', type: 'BOOL', initialValue: { boolValue: true } },
      { id: 'icon', name: 'Icon', type: 'INSTANCE_SWAP', initialValue: { guidValue: 'leaf' } },
    ] }],
    ['shown', { type: 'RECTANGLE', componentPropRefs: [{ defID: 'shown', componentPropNodeField: 'VISIBLE' }] }],
    ['icon', { type: 'INSTANCE', symbolData: { symbolID: 'leaf' }, componentPropRefs: [{ defID: 'icon', componentPropNodeField: 'OVERRIDDEN_SYMBOL_ID' }] }],
    ['leaf', { type: 'SYMBOL' }],
    ['replacement', { type: 'SYMBOL' }],
    ['outer', { type: 'SYMBOL' }],
    ['nested', { type: 'INSTANCE', symbolData: { symbolID: 'inner' } }],
    ['inst', { type: 'INSTANCE', symbolData: { symbolID: 'outer', symbolOverrides: [
      { guidPath: { guids: ['nested'] }, componentPropAssignments: [
        { defID: 'shown', value: {}, varValue: { value: { boolValue: false } } },
        { defID: 'icon', value: { guidValue: 'replacement' } },
        { defID: 'missing', value: { boolValue: true } },
        { defID: 'shown', value: {}, varValue: { value: { alias: { guid: 'token' } } } },
      ] },
      { guidPath: { guids: ['absent'] }, componentPropAssignments: [
        { defID: 'shown', value: { boolValue: false } },
      ] },
    ] } }],
  ])
  const ids = new Map([
    ['outer', outer.id], ['nested', nested.id], ['inner', inner.id], ['shown', shown.id],
    ['icon', icon.id], ['leaf', leaf.id], ['replacement', replacement.id], ['inst', instance.id],
  ])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#000000'), () => [], { add: (message) => warnings.add(message) })
  const values = doc.nodes[instance.id].instance!.overrides[nested.id].propertyValues as Record<string, string | boolean>
  expect(values.shown).toBe(false)
  expect(values.icon).toBe(replacement.id)
  expect(values.missing).toBeUndefined()
  expect(doc.nodes[instance.id].instance!.overrides.absent?.propertyValues).toBeUndefined()
  const messages = [...warnings]
  expect(messages.some(message => message.includes('缺少定义'))).toBe(true)
  expect(messages.some(message => message.includes('componentPropAssignments'))).toBe(true)
  expect(messages.some(message => message.includes('赋值 shown'))).toBe(true)
})

test('missing image resource inside symbolOverrides warns and preserves master fills instead of aborting', () => {
  const doc = blank('覆盖图片缺失')
  const main = node('frame', 0, 0, 48, 48)
  const avatar = node('rectangle', 0, 0, 48, 48)
  avatar.fills = [paint('#336699')]
  const instance = node('frame', 0, 60, 48, 48)
  main.children = [avatar.id]
  doc.nodes = { [main.id]: main, [avatar.id]: avatar, [instance.id]: instance }
  const records = new Map<string, any>([
    ['sym', { type: 'SYMBOL' }],
    ['avatar', { type: 'RECTANGLE', overrideKey: '205:2045' }],
    ['inst', { type: 'INSTANCE', symbolData: { symbolID: 'sym', symbolOverrides: [
      {
        guidPath: { guids: ['205:2045'] },
        name: 'Avatar',
        fillPaints: [{ type: 'IMAGE', visible: true, opacity: 1, image: { hash: [1, 2, 3] } }],
      },
    ] } }],
  ])
  const ids = new Map([['sym', main.id], ['avatar', avatar.id], ['inst', instance.id]])
  const warnings = new Set<string>()
  importFigComponents(
    doc,
    records,
    ids,
    (p) => {
      if (p?.type === 'IMAGE') throw new Error('FIG 缺少图片资源')
      return paint('#000000')
    },
    () => [],
    { add: (message) => warnings.add(message) },
  )
  const ov = doc.nodes[instance.id].instance!.overrides[avatar.id]
  expect(ov.name).toBe('Avatar')
  expect(ov.fills).toBeUndefined()
  expect([...warnings].some((m) => m.includes('实例覆盖图片资源缺失'))).toBe(true)
})

test('stroke-only FIG overrides apply dash, offset, cap and join without strokePaints', () => {
  const doc = blank('描边覆盖')
  const main = node('frame', 0, 0, 80, 40)
  const shape = node('rectangle', 0, 0, 80, 40)
  shape.strokes = [{ ...stroke('#112233', 1), cap: 'round', join: 'round', dash: '1 1', dashOffset: 2 }]
  const instance = node('frame', 0, 60, 80, 40)
  main.children = [shape.id]
  doc.nodes = { [main.id]: main, [shape.id]: shape, [instance.id]: instance }
  const records = new Map<string, any>([
    ['sym', { type: 'SYMBOL' }],
    ['shape', { type: 'RECTANGLE', parentIndex: { guid: 'sym' } }],
    ['inst', {
      type: 'INSTANCE',
      symbolData: {
        symbolID: 'sym',
        symbolOverrides: [{
          guidPath: { guids: ['shape'] },
          dashPattern: [4, 2.5], dashOffset: 3, strokeCap: 'ARROW_LINES', strokeJoin: 'BEVEL',
        }],
      },
    }],
  ])
  const ids = new Map([['sym', main.id], ['shape', shape.id], ['inst', instance.id]])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#000000'), (record) => [{ ...stroke('#112233', record.strokeWeight ?? 1) }], {
    add: (message) => warnings.add(message),
  })
  const overrides = doc.nodes[instance.id].instance!.overrides[shape.id]
  expect(overrides.strokes).toEqual([expect.objectContaining({
    cap: 'butt', endMarker: 'arrow', join: 'bevel', dash: '4 2.5', dashOffset: 3,
  })])
  expect([...warnings]).toEqual([])

  const cleared = structuredClone(records)
  cleared.set('inst', {
    type: 'INSTANCE',
    symbolData: {
      symbolID: 'sym',
      symbolOverrides: [{
        guidPath: { guids: ['shape'] },
        dashPattern: [], dashOffset: 0, strokeCap: 'ROUND', strokeJoin: 'MITER',
      }],
    },
  })
  const clearedDoc = structuredClone(doc)
  clearedDoc.nodes[instance.id].instance = { componentId: '', overrides: {}, propertyValues: {} }
  importFigComponents(clearedDoc, cleared, ids, () => paint('#000000'), (record) => [{ ...stroke('#112233', record.strokeWeight ?? 1) }])
  const clearedStrokes = clearedDoc.nodes[instance.id].instance!.overrides[shape.id].strokes as Array<Record<string, unknown>>
  expect(clearedStrokes).toEqual([expect.objectContaining({
    cap: 'round', join: 'miter', dash: '',
  })])
  expect(clearedStrokes[0].endMarker).toBeUndefined()
  expect(clearedStrokes[0].dashOffset).toBeUndefined()
})

test('invalid stroke-only FIG overrides warn and preserve the master stroke values', () => {
  const doc = blank('无效描边覆盖')
  const main = node('frame', 0, 0, 80, 40)
  const shape = node('rectangle', 0, 0, 80, 40)
  shape.strokes = [{ ...stroke('#112233', 1), cap: 'round', join: 'round', dash: '1 1', dashOffset: 2 }]
  const instance = node('frame', 0, 60, 80, 40)
  main.children = [shape.id]
  doc.nodes = { [main.id]: main, [shape.id]: shape, [instance.id]: instance }
  const records = new Map<string, any>([
    ['sym', { type: 'SYMBOL' }],
    ['shape', { type: 'RECTANGLE', parentIndex: { guid: 'sym' } }],
    ['inst', {
      type: 'INSTANCE',
      symbolData: {
        symbolID: 'sym',
        symbolOverrides: [{
          guidPath: { guids: ['shape'] },
          dashPattern: [-1], dashOffset: '2', strokeCap: 'BOGUS', strokeJoin: 'BOGUS',
        }],
      },
    }],
  ])
  const ids = new Map([['sym', main.id], ['shape', shape.id], ['inst', instance.id]])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#000000'), () => [], {
    add: (message) => warnings.add(message),
  })
  const overrides = doc.nodes[instance.id].instance!.overrides[shape.id]
  expect(overrides.strokes).toBeUndefined()
  for (const key of ['dashPattern', 'dashOffset', 'strokeCap', 'strokeJoin']) {
    expect([...warnings].some(message => message.includes(`实例覆盖 ${key}`) && message.includes('暂不能执行'))).toBe(true)
  }
})

test('explicit FIG root fill overrides preserve clear and replace without reviving missing child paths', () => {
  const doc = blank('FIG root fill override')
  const master = node('frame', 0, 0, 40, 40)
  master.fills = [paint('#ff0000')]
  const cleared = node('frame', 50, 0, 40, 40)
  const replaced = node('frame', 100, 0, 40, 40)
  doc.nodes = { [master.id]: master, [cleared.id]: cleared, [replaced.id]: replaced }
  doc.pages[0].children.push(master.id, cleared.id, replaced.id)
  const records = new Map<string, any>([
    ['master', { type: 'SYMBOL' }],
    ['cleared', { type: 'INSTANCE', symbolData: { symbolID: 'master', symbolOverrides: [
      { guidPath: { guids: [] }, fillPaints: [] },
    ] } }],
    ['replaced', { type: 'INSTANCE', symbolData: { symbolID: 'master', symbolOverrides: [
      { guidPath: { guids: [] }, fillPaints: [{ type: 'SOLID' }] },
      { guidPath: { guids: ['missing-child'] }, fillPaints: [{ type: 'SOLID' }] },
    ] } }],
  ])
  const ids = new Map([['master', master.id], ['cleared', cleared.id], ['replaced', replaced.id]])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#00ff00'), () => [], warnings)
  expect(doc.nodes[cleared.id].instance!.overrides.$root.fills).toEqual([])
  const overrides = doc.nodes[replaced.id].instance!.overrides
  expect(overrides.$root.fills).toEqual([expect.objectContaining({ color: '#00ff00' })])
  expect(overrides['missing-child']?.fills).toBeUndefined()
  expect([...warnings]).toEqual(['FIG 实例覆盖目标已不存在，已跳过其填充覆盖'])
})

test('#7938 importFigComponents preserves per-variant variantValues and keeps nested child text overrides matching outer prop keys', () => {
  const doc = blank('Issue 7938 variantValues and nested text')
  const setNode = node('frame', 0, 0, 200, 100)
  setNode.componentSet = true
  const v1 = node('frame', 0, 0, 100, 40)
  const v2 = node('frame', 0, 50, 100, 40)
  const t1 = node('text', 0, 0, 80, 20)
  t1.componentKey = 'label'
  t1.text = 'Short A'
  const t2 = node('text', 0, 0, 80, 20)
  t2.componentKey = 'label'
  t2.text = 'Short B'
  v1.children = [t1.id]
  v2.children = [t2.id]
  setNode.children = [v1.id, v2.id]

  // Nested component whose text child shares componentKey 'label' with an outer component property
  const innerComp = node('frame', 220, 0, 100, 40)
  const innerText = node('text', 0, 0, 80, 20)
  innerText.componentKey = 'label'
  innerText.text = 'Inner Default'
  innerComp.children = [innerText.id]

  const outerComp = node('frame', 220, 60, 120, 80)
  const outerText = node('text', 0, 0, 80, 20)
  outerText.componentKey = 'label'
  outerText.text = 'Outer Default'
  const nestedInst = node('frame', 0, 30, 100, 40)
  nestedInst.componentKey = 'nested'
  outerComp.children = [outerText.id, nestedInst.id]

  const outerInst = node('frame', 360, 60, 120, 80)
  doc.nodes = {
    [setNode.id]: setNode,
    [v1.id]: v1,
    [v2.id]: v2,
    [t1.id]: t1,
    [t2.id]: t2,
    [innerComp.id]: innerComp,
    [innerText.id]: innerText,
    [outerComp.id]: outerComp,
    [outerText.id]: outerText,
    [nestedInst.id]: nestedInst,
    [outerInst.id]: outerInst,
  }
  doc.pages[0].children.push(setNode.id, innerComp.id, outerComp.id, outerInst.id)

  const records = new Map<string, any>([
    ['set', {
      type: 'COMPONENT_SET',
      componentPropDefs: [{ id: 'p-set', name: 'Label', type: 'TEXT', initialValue: { textValue: { characters: 'Longer Set Default' } } }],
    }],
    ['v1', {
      type: 'SYMBOL',
      parentIndex: { guid: 'set' },
      componentPropDefs: [{ id: 'p-set', name: 'Label', type: 'TEXT', initialValue: { textValue: { characters: 'Short A' } } }],
    }],
    ['v2', {
      type: 'SYMBOL',
      parentIndex: { guid: 'set' },
      componentPropDefs: [{ id: 'p-set', name: 'Label', type: 'TEXT', initialValue: { textValue: { characters: 'Short B' } } }],
    }],
    ['t1', { type: 'TEXT', parentIndex: { guid: 'v1' }, textData: { characters: 'Short A' }, componentPropRefs: [{ defID: 'p-set', componentPropNodeField: 'TEXT_DATA' }] }],
    ['t2', { type: 'TEXT', parentIndex: { guid: 'v2' }, textData: { characters: 'Short B' }, componentPropRefs: [{ defID: 'p-set', componentPropNodeField: 'TEXT_DATA' }] }],
    ['innerComp', { type: 'SYMBOL' }],
    ['innerText', { type: 'TEXT', parentIndex: { guid: 'innerComp' }, textData: { characters: 'Inner Default' } }],
    ['outerComp', {
      type: 'SYMBOL',
      componentPropDefs: [{ id: 'p-outer', name: 'Title', type: 'TEXT', initialValue: { textValue: { characters: 'Outer Default' } } }],
    }],
    ['outerText', { type: 'TEXT', parentIndex: { guid: 'outerComp' }, textData: { characters: 'Outer Default' }, componentPropRefs: [{ defID: 'p-outer', componentPropNodeField: 'TEXT_DATA' }] }],
    ['nestedInst', { type: 'INSTANCE', parentIndex: { guid: 'outerComp' }, symbolData: { symbolID: 'innerComp', symbolOverrides: [] } }],
    ['outerInst', {
      type: 'INSTANCE',
      componentPropAssignments: [{ defID: 'p-outer', value: { textValue: { characters: 'Shared Text' } } }],
      symbolData: {
        symbolID: 'outerComp',
        symbolOverrides: [
          { guidPath: { guids: ['outerText'] }, textData: { characters: 'Shared Text' } },
          { guidPath: { guids: ['nestedInst', 'innerText'] }, textData: { characters: 'Shared Text' } },
        ],
      },
    }],
  ])
  const ids = new Map([
    ['set', setNode.id],
    ['v1', v1.id],
    ['v2', v2.id],
    ['t1', t1.id],
    ['t2', t2.id],
    ['innerComp', innerComp.id],
    ['innerText', innerText.id],
    ['outerComp', outerComp.id],
    ['outerText', outerText.id],
    ['nestedInst', nestedInst.id],
    ['outerInst', outerInst.id],
  ])

  importFigComponents(doc, records, ids, () => paint('#000000'), () => [])

  const setProp = doc.nodes[setNode.id].componentSetProperties?.['p-set']
  expect(setProp?.defaultValue).toBe('Longer Set Default')
  expect(setProp?.variantValues).toEqual({ [v1.id]: 'Short A', [v2.id]: 'Short B' })

  // Outer direct property text override was deduplicated, while nested child text override sharing key 'label' is preserved!
  const outerOverrides = doc.nodes[outerInst.id].instance!.overrides
  expect(outerOverrides[outerText.id]?.text).toBeUndefined()
  expect(outerOverrides[`${nestedInst.id}/${innerText.id}`]?.text).toBe('Shared Text')
})
