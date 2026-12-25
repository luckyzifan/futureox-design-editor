import { expect, test } from 'vitest'
import { canActivatePage, canDeletePage, firstRealPageId, pageCountWithoutDividers, pageDivider, realPages, userPages } from './fig-document'
import { applyFigDocumentSemantics, importFigVariableNodes, includeFigRecord } from './import-fig-document'
import { blank, defaultLayout, node, paint, stroke, uid, validateDocument, type Paint } from './model'
import { variableVisibleForBinding } from './variable-editing'
import { Editor } from './engine'

test('#4385 dividers never count as real pages for deletion, activation or numbering', () => {
  const doc = blank('Dividers')
  const first = doc.pages[0]
  const divider = { id: uid(), name: '---', children: [], background: '#ffffff' }
  doc.pages.push(divider)
  expect(pageDivider(divider)).toBe(true)
  expect(realPages(doc).map(page => page.id)).toEqual([first.id])
  expect(pageCountWithoutDividers(doc)).toBe(1)
  expect(firstRealPageId(doc)).toBe(first.id)
  expect(canActivatePage(doc, divider.id)).toBe(false)
  expect(canActivatePage(doc, first.id)).toBe(true)
  expect(canDeletePage(doc, first.id)).toBe(false)
  expect(canDeletePage(doc, divider.id)).toBe(true)
  doc.pages.push({ id: uid(), name: 'Second', children: [], background: '#ffffff' })
  expect(canDeletePage(doc, first.id)).toBe(true)
  expect(pageCountWithoutDividers(doc)).toBe(2)
})

test('#4385 divider operations keep a real active page through undo and redo', () => {
  const doc = blank('Pages'), shape = node('rectangle', 0, 0, 20, 20)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  try {
    const first = editor.state.page
    editor.select([shape.id])
    const beforeDivider = editor.state.doc
    expect(editor.addPage({ divider: true })).toBe(true)
    const divider = editor.state.doc.pages.find(page => pageDivider(page))!
    expect(editor.state.page).toBe(first)
    expect(editor.state.selection).toEqual([shape.id])
    expect(editor.switchPage(divider.id)).toBe(false)
    expect(editor.state.page).toBe(first)
    expect(editor.removePage(first)).toBe(false)
    expect(editor.state.doc.pages.some(page => page.id === first)).toBe(true)
    editor.undo()
    expect(editor.state.doc).toEqual(beforeDivider)
    expect(editor.state.page).toBe(first)
    editor.redo()
    expect(editor.state.doc.pages.some(page => page.id === divider.id)).toBe(true)
    expect(editor.state.page).toBe(first)
    expect(editor.addPage()).toBe(true)
    const second = editor.state.page
    expect(editor.state.doc.nodes[shape.id]).toBeDefined()
    expect(editor.state.doc.pages.find(page => page.id === second)?.name).toMatch(/Page 2|页面 2/)
    expect(editor.duplicatePage(divider.id, 'figma')).toBe(true)
    expect(editor.state.page).toBe(second)
    expect(editor.state.doc.pages.filter(page => pageDivider(page))).toHaveLength(2)
    expect(editor.removePage(divider.id)).toBe(true)
    expect(editor.state.page).toBe(second)
    expect(editor.undo())
    expect(editor.state.doc.pages.some(page => page.id === divider.id)).toBe(true)
  } finally { editor.dispose() }
})

test('#4385 renaming the sole real empty page to a divider is refused', () => {
  const doc = blank('Pages')
  doc.pages.push({ id: uid(), name: '---', children: [], background: '#ffffff' })
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    editor.renamePage('---')
    expect(editor.state.doc).toBe(before)
    expect(realPages(editor.state.doc)).toHaveLength(1)
  } finally { editor.dispose() }
})

test('a hidden Figma page stays in the file and cannot be the last deleted page', () => {
  const doc = blank('File')
  doc.schemaVersion = 4
  const hidden = { ...doc.pages[0], id: uid(), name: 'Internal', children: [] }
  const cover = { ...doc.pages[0], id: uid(), name: 'Cover', children: [] }
  doc.pages = [hidden, cover]
  doc.designSystem = { collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {}, sketchContainers: { figDocument: { source: 'figma', internalPages: [hidden.id] } } }
  expect(userPages(doc).map(page => page.name)).toEqual(['Cover'])
  expect(userPages(doc)[0].id).toBe(cover.id)
  expect(canDeletePage(doc, cover.id)).toBe(false)
  expect(canDeletePage(doc, hidden.id)).toBe(false)
  expect(doc.pages).toHaveLength(2)
})

test('Figma document name, shared styles, and component sets survive validation', () => {
  const doc = blank('filename')
  const set = node('frame', 0, 0, 120, 40)
  set.name = 'Button'
  const small = node('frame', 0, 0, 40, 20)
  small.name = 'Size=Small'
  small.component = { variants: {}, properties: {} }
  const large = node('frame', 0, 0, 70, 20)
  large.name = 'Size=Large'
  large.component = { variants: {}, properties: {} }
  set.children = [small.id, large.id]
  const chip = node('rectangle', 0, 0, 20, 12)
  doc.nodes = { [set.id]: set, [small.id]: small, [large.id]: large, [chip.id]: chip }
  doc.pages[0].children = [set.id, chip.id]
  const styleKey = '4:7'
  const records = new Map<string, Record<string, unknown>>([
    ['1:1', { type: 'DOCUMENT', name: 'Brand kit', guid: { sessionID: 1, localID: 1 }, documentColorProfile: 'SRGB' }],
    ['1:2', { type: 'CANVAS' }],
    [styleKey, { type: 'RECTANGLE', name: 'Swatch', styleType: 'FILL', fillPaints: [{ type: 'SOLID' }] }],
    ['chip', { type: 'RECTANGLE', inheritFillStyleID: { sessionID: 4, localID: 7 }, componentKey: 'chip-key', boundVariables: { fill: 'color' } }],
    ['set', { type: 'COMPONENT_SET' }],
    ['small', { type: 'SYMBOL', componentKey: 'pub-small' }],
    ['large', { type: 'SYMBOL' }],
  ])
  const ids = new Map([['1:2', doc.pages[0].id], ['set', set.id], ['small', small.id], ['large', large.id], [styleKey, uid()], ['chip', chip.id]])
  const guid = (value: unknown) => {
    const guide = value as { sessionID?: number; localID?: number } | undefined
    return guide ? `${guide.sessionID}:${guide.localID}` : ''
  }
  const paint: Paint = { id: uid(), kind: 'solid', color: '#336699', opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' }
  applyFigDocumentSemantics(doc, records, ids, guid, {
    toPaint: () => paint,
    effectsOf: () => [],
    strokesOf: () => [],
    fallbackName: 'filename',
  }, { add() { return undefined } })
  doc.schemaVersion = 4
  validateDocument(doc)
  expect(doc.name).toBe('Brand kit')
  expect(set.componentSet).toBe(true)
  expect(set.component).toBeUndefined()
  expect(small.component?.variants).toEqual({ Size: 'Small' })
  expect(large.component?.variants).toEqual({ Size: 'Large' })
  expect(chip.styleRefs?.fills).toBe(ids.get(styleKey))
  expect(doc.designSystem?.styles[ids.get(styleKey)!]).toMatchObject({ name: 'Swatch', kind: 'paint' })
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings: Record<string, string> }>
  expect(metadata[chip.id].bindings.figComponentKey).toBe('chip-key')
  expect(metadata[chip.id].bindings.figBoundVariables).toContain('color')
  expect(chip.bindings?.figComponentKey).toBeUndefined()
  expect(chip.bindings?.figBoundVariables).toBeUndefined()
  const reopened = validateDocument(JSON.parse(JSON.stringify(doc)))
  expect(reopened.designSystem?.sketchContainers?.figDocument).toMatchObject({
    source: 'figma', documentId: '1:1', colorProfile: 'SRGB',
  })
  expect(reopened.nodes[small.id].component?.variants).toEqual({ Size: 'Small' })
})

test('FIG provenance remains inert through real editor admission and reload', () => {
  const doc = blank('FIG provenance'), chip = node('rectangle')
  doc.schemaVersion = 4
  doc.nodes[chip.id] = chip
  doc.pages[0].children.push(chip.id)
  const records = new Map([['chip', { type: 'RECTANGLE', componentKey: 'published-component',
    boundVariables: { opacity: { sessionID: 9, localID: 2 } } }]])
  applyFigDocumentSemantics(doc, records, new Map([['chip', chip.id]]), String, {
    toPaint: () => ({}) as Paint, effectsOf: () => [], strokesOf: () => [], fallbackName: doc.name,
  }, { add() {} })
  importFigVariableNodes(doc, records)
  const editor = new Editor(doc)
  try {
    expect(editor.load(JSON.parse(JSON.stringify(editor.authoredDocument)))).toBe(true)
    expect(editor.state.doc.nodes[chip.id].bindings).toBeUndefined()
    expect(editor.state.doc.designSystem?.sketchContainers?.nodeMetadata).toMatchObject({
      [chip.id]: { format: 'fig', bindings: { figComponentKey: 'published-component',
        figBoundVariables: JSON.stringify({ opacity: { sessionID: 9, localID: 2 } }) } },
    })
  } finally { editor.dispose() }
})

test('variable set aliases resolve by publish key and supported fields bind', () => {
  const doc = blank('Tokens')
  doc.schemaVersion = 4
  const chip = node('rectangle', 0, 0, 40, 24)
  doc.nodes = { [chip.id]: chip }
  doc.pages[0].children = [chip.id]
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'Primitives', key: 'set-key', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
      { name: 'Dark', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Gap', key: 'gap-key', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 8 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 12 } } },
      ] } }],
    ['1:5', { type: 'VARIABLE', name: 'Gap alias', key: 'gap-alias', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
      ] } }],
    ['1:6', { type: 'RECTANGLE', variableConsumptionMap: { entries: [
      { variableField: 'WIDTH', variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
      { variableField: 'RECTANGLE_TOP_LEFT_CORNER_RADIUS', variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
      { variableField: 'EFFECT_SPREAD', variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
    ] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['1:6', chip.id]]))
  expect(doc.designSystem?.collections['set-key'].modes).toEqual(['Light', 'Dark'])
  expect(doc.designSystem?.variables['1:5'].values.Light).toEqual({ alias: '1:4' })
  expect(doc.designSystem?.variables['1:4'].values.Dark).toBe(12)
  expect(chip.bindings?.width).toBe('1:4')
  expect(chip.bindings?.['radii.0']).toBe('1:4')
  expect(chip.bindings?.figVariableConsumption).toBeUndefined()
  expect(doc.designSystem?.sketchContainers?.figDocument).toMatchObject({
    notes: expect.arrayContaining(['FIG variable fields without an executable property are retained as figVariableConsumption']),
  })
  validateDocument(doc)
})

test('FIG variable CORNER_RADIUS binds an ellipse arc to the scalar field', () => {
  const doc = blank('Arc corner radius')
  doc.schemaVersion = 7
  const arc = node('ellipse', 0, 0, 80, 64)
  arc.arc = { startAngle: 0.25, sweepAngle: 1.5, innerRadius: 0.4 }
  doc.nodes = { [arc.id]: arc }
  doc.pages[0].children = [arc.id]
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'Tokens', key: 'set-key', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Corner', key: 'corner-key', variableResolvedType: 'FLOAT',
      variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 6 } } },
      ] } }],
    ['1:6', { type: 'ELLIPSE', guid: { sessionID: 1, localID: 6 },
      arcData: { startingAngle: 0.25, endingAngle: 1.75, innerRadius: 0.4 },
      variableConsumptionMap: { entries: [
        { variableField: 'CORNER_RADIUS', variableData: { value: { alias: { assetRef: { key: 'corner-key' } } } } },
        { variableField: 'RECTANGLE_TOP_LEFT_CORNER_RADIUS', variableData: { value: { alias: { assetRef: { key: 'corner-key' } } } } },
      ] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['1:6', arc.id]]))
  expect(arc.bindings?.cornerRadius).toBe('1:4')
  expect(arc.bindings?.['radii.0']).toBeUndefined()
  expect(arc.bindings?.['radii.1']).toBeUndefined()
  validateDocument(doc)
})

test('node modes and counter-axis bindings follow the variable collection', () => {
  const doc = blank('Modes')
  doc.schemaVersion = 6
  const board = node('frame', 0, 0, 80, 40)
  board.layout = { ...defaultLayout(), mode: 'horizontal', gap: 4 }
  doc.nodes = { [board.id]: board }
  doc.pages[0].children = [board.id]
  const modes = Array.from({ length: 41 }, (_, index) => ({ name: `M${String(index).padStart(2, '0')}`, id: { sessionID: 3, localID: index } }))
  const entries = modes.map((mode, index) => ({ modeID: mode.id, variableData: { value: { floatValue: index + 0.5 } } }))
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'Primitives', key: 'set-key', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
      { name: 'Dark', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Gap', key: 'gap-key', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 8 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 12 } } },
      ] } }],
    ['1:8', { type: 'VARIABLE', name: 'Paragraph', key: 'para-key', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 3 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 4 } } },
      ] } }],
    ['wide', { type: 'VARIABLE_SET', name: 'Wide', key: 'wide', variableSetModes: modes }],
    ['wide-a', { type: 'VARIABLE', name: 'A', key: 'wide-a', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'wide' } },
      variableDataValues: { entries } }],
    ['wide-b', { type: 'VARIABLE', name: 'B', key: 'wide-b', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'wide' } },
      variableDataValues: { entries: [{ modeID: { sessionID: 3, localID: 0 }, variableData: { value: { floatValue: 7 } } }] } }],
    ['board', { type: 'FRAME', variableConsumptionMap: { entries: [
      { variableField: 'WIDTH', variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
      { variableField: 'STACK_COUNTER_SPACING', variableData: { value: { alias: { assetRef: { key: 'gap-key' } } } } },
      { variableField: 'PARAGRAPH_SPACING', variableData: { value: { alias: { assetRef: { key: 'para-key' } } } } },
    ] }, variableModeBySetMap: { entries: [
      { variableSetID: { assetRef: { key: 'set-key' } }, variableModeID: { sessionID: 9, localID: 2 } },
    ] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['board', board.id]]))
  expect(board.variableModes).toEqual({ 'set-key': 'Dark' })
  expect(board.bindings?.width).toBe('1:4')
  expect(board.bindings?.['layout.lineGap']).toBe('1:4')
  expect(board.bindings?.['layout.lineGap']).not.toBe('1:8')
  expect(doc.designSystem?.collections.wide.modes).toHaveLength(40)
  expect(doc.designSystem?.collections.wide.modes[0]).toBe('M00')
  expect(doc.designSystem?.variables['wide-a'].values.M00).toBe(0.5)
  expect(doc.designSystem?.variables['wide-b'].collection).toBe('wide')
  expect(JSON.stringify(doc.designSystem?.sketchContainers?.figDocument)).toContain('40')
  validateDocument(doc)
})

test('variable set membership follows a nested guid instead of inventing one collection per variable', () => {
  const doc = blank('Theme')
  doc.schemaVersion = 4
  const records = new Map<string, Record<string, unknown>>([
    ['2082:2349', { type: 'VARIABLE_SET', name: 'USWDS Theme', variableSetModes: [
      { name: 'Project theme', id: { sessionID: 1, localID: 1 } },
    ] }],
    ['9:1', { type: 'VARIABLE', name: 'theme/font/role/ui', variableResolvedType: 'STRING', variableSetID: { guid: { sessionID: 2082, localID: 2349 } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 1, localID: 1 }, variableData: { value: { textValue: { characters: 'Source Sans Pro' } } } },
      ] } }],
    ['9:2', { type: 'VARIABLE', name: 'theme/font/role/heading', variableResolvedType: 'STRING', variableSetID: { guid: { sessionID: 2082, localID: 2349 } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 1, localID: 1 }, variableData: { value: { textValue: { characters: 'Merriweather' } } } },
      ] } }],
  ])
  importFigVariableNodes(doc, records)
  expect(Object.keys(doc.designSystem?.collections ?? {})).toEqual(['2082:2349'])
  expect(doc.designSystem?.variables['9:1'].collection).toBe('2082:2349')
  expect(doc.designSystem?.variables['9:2'].collection).toBe('2082:2349')
  validateDocument(doc)
})

test('fig opacity percentages are copied at import and ordinary numbers stay', () => {
  const doc = blank('Opacity')
  doc.schemaVersion = 6
  const chip = node('rectangle', 0, 0, 40, 24)
  const main = node('frame', 0, 40, 40, 24)
  main.component = { variants: {}, properties: {} }
  const instance = node('frame', 0, 80, 40, 24)
  instance.instance = {
    componentId: main.id,
    overrides: { child: { bindings: { opacity: '1:4', width: '1:4' } } },
    propertyValues: {},
  }
  doc.nodes = { [chip.id]: chip, [main.id]: main, [instance.id]: instance }
  doc.pages[0].children = [chip.id, main.id, instance.id]
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'Theme', key: 'theme', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
      { name: 'Dark', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Disabled 50%', key: 'disabled', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'theme' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 50 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 20 } } },
      ] } }],
    ['1:6', { type: 'VARIABLE', name: 'Solo 50%', key: 'solo', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'theme' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 80 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 40 } } },
      ] } }],
    ['1:5', { type: 'VARIABLE', name: 'Half', key: 'half', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'theme' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 0.25 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 0.25 } } },
      ] } }],
    ['chip', { type: 'RECTANGLE', variableConsumptionMap: { entries: [
      { variableField: 'WIDTH', variableData: { value: { alias: { assetRef: { key: 'disabled' } } } } },
      { variableField: 'OPACITY', variableData: { value: { alias: { assetRef: { key: 'disabled' } } } } },
    ] } }],
    ['unit', { type: 'RECTANGLE', variableConsumptionMap: { entries: [
      { variableField: 'OPACITY', variableData: { value: { alias: { assetRef: { key: 'half' } } } } },
    ] } }],
    ['solo', { type: 'RECTANGLE', variableConsumptionMap: { entries: [
      { variableField: 'OPACITY', variableData: { value: { alias: { assetRef: { key: 'solo' } } } } },
    ] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['chip', chip.id], ['unit', main.id], ['solo', instance.id]]))
  expect(doc.designSystem?.variables['1:4'].values.Light).toBe(50)
  expect(doc.designSystem?.variables['1:4'].values.Dark).toBe(20)
  expect(doc.designSystem?.variables['1:4#fig-opacity'].values).toEqual({ Light: 0.5, Dark: 0.2 })
  expect(doc.designSystem?.variables['1:5#fig-opacity']).toBeUndefined()
  expect(doc.designSystem?.variables['1:6#fig-opacity']).toBeUndefined()
  expect(doc.designSystem?.variables['1:6'].values).toEqual({ Light: 0.8, Dark: 0.4 })
  expect(instance.bindings?.opacity).toBe('1:6')
  expect(chip.bindings?.width).toBe('1:4')
  expect(chip.bindings?.opacity).toBe('1:4#fig-opacity')
  expect(main.bindings?.opacity).toBe('1:5')
  // A FIG value of 0.25 means 0.25 percent on the wire (#2926).
  expect(doc.designSystem?.variables['1:5'].values).toEqual({ Light: .0025, Dark: .0025 })
  const override = instance.instance?.overrides.child.bindings as Record<string, string>
  expect(override.opacity).toBe('1:4#fig-opacity')
  expect(override.width).toBe('1:4')
  validateDocument(doc)
})

test('stroke color, number text, scopes, timing and easing stay executable', () => {
  const doc = blank('Variables')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 80, 40)
  frame.name = 'Frame 3'
  frame.strokes = [{ ...stroke(), width: 1, paint: paint('#ffffff') }]
  const label = node('text', 0, 50, 40, 20)
  label.name = 'Label'
  label.text = '73'
  doc.nodes = { [frame.id]: frame, [label.id]: label }
  doc.pages[0].children = [frame.id, label.id]
  const alias = (key: string) => ({ value: { alias: { assetRef: { key } } } })
  const records = new Map<string, Record<string, unknown>>([
    ['qa', { type: 'VARIABLE_SET', name: 'QA', key: 'qa', variableSetModes: [
      { name: 'Mode 1', id: { sessionID: 9, localID: 1 } },
      { name: 'Mode 2', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['gap', { type: 'VARIABLE', name: 'Gap QA 2', key: 'gap', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'qa' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 42.5 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 73 } } },
      ] } }],
    ['fill', { type: 'VARIABLE', name: 'Accent QA 2', key: 'fill', variableResolvedType: 'COLOR', variableSetID: { assetRef: { key: 'qa' } },
      variableScopes: ['ALL_FILLS'],
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 1 } } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { colorValue: { r: 0, g: 1, b: 0, a: 1 } } } },
      ] } }],
    ['stroke', { type: 'VARIABLE', name: 'Accent QA 4', key: 'stroke', variableResolvedType: 'COLOR', variableSetID: { assetRef: { key: 'qa' } },
      variableScopes: ['STROKE'],
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { colorValue: { r: 1, g: 1, b: 1, a: 1 } } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { colorValue: { r: 0.067, g: 0.133, b: 0.2, a: 1 } } } },
      ] } }],
    ['duration', { type: 'VARIABLE', name: 'Duration', key: 'duration', variableResolvedType: 'TIMING', variableSetID: { assetRef: { key: 'qa' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 0.2 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 0.42 } } },
      ] } }],
    ['curve', { type: 'VARIABLE', name: 'Curve', key: 'curve', variableResolvedType: 'EASING', variableSetID: { assetRef: { key: 'qa' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { easingValue: { easingType: 'CUSTOM_CUBIC', easingValue: { bezierEasing: { p1x: 0.5, p1y: 0, p2x: 0.5, p2y: 1 } } } } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { type: 'CUSTOM_CUBIC_BEZIER', easingFunctionCubicBezier: { x1: 0.5, y1: 0, x2: 0.5, y2: 1 } } } },
      ] } }],
    ['frame', { type: 'FRAME', fillPaints: [{ colorVar: alias('fill') }], strokePaints: [{ colorVar: alias('stroke') }],
      variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
    ['label', { type: 'TEXT', variableConsumptionMap: { entries: [{ variableField: 'TEXT_DATA', variableData: alias('gap') }] },
      variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['frame', frame.id], ['label', label.id]]))
  const variables = doc.designSystem!.variables
  expect(variables.stroke.scopes).toEqual(['STROKE_COLOR'])
  expect(variables.stroke.values['Mode 2']).toBe('#112233')
  expect(variables.fill.scopes).toEqual(['ALL_FILLS'])
  expect(variables.duration.kind).toBe('timing')
  expect(variables.duration.values).toEqual({ 'Mode 1': 200, 'Mode 2': 420 })
  expect(variables.curve.kind).toBe('easing')
  expect(variables.curve.values['Mode 1']).toBe('cubic-bezier(0.5, 0, 0.5, 1)')
  expect(variables.curve.values['Mode 2']).toBe('cubic-bezier(0.5, 0, 0.5, 1)')
  expect(frame.bindings).toMatchObject({ 'fills.0.color': 'fill', 'strokes.0.paint.color': 'stroke' })
  expect(label.bindings?.text).toBe('gap')
  expect(frame.variableModes).toEqual({ qa: 'Mode 2' })
  expect(doc.schemaVersion).toBe(36)
  expect(variableVisibleForBinding(variables.stroke, 'fills.0.color')).toBe(false)
  expect(variableVisibleForBinding(variables.stroke, 'strokes.0.paint.color')).toBe(true)
  expect(variableVisibleForBinding(variables.fill, 'fills.0.color')).toBe(true)
  expect(variableVisibleForBinding(variables.fill, 'strokes.0.paint.color')).toBe(false)
  expect(variableVisibleForBinding(variables.duration, 'width')).toBe(false)
  expect(variableVisibleForBinding(variables.curve, 'width')).toBe(false)
  expect(variableVisibleForBinding(variables.gap, 'width')).toBe(true)
  expect(variableVisibleForBinding(variables.gap, 'text')).toBe(true)
  validateDocument(doc)
  const reopened = validateDocument(JSON.parse(JSON.stringify(doc)))
  expect(reopened.designSystem?.variables.stroke.scopes).toEqual(['STROKE_COLOR'])
  expect(reopened.designSystem?.variables.curve.values['Mode 1']).toBe('cubic-bezier(0.5, 0, 0.5, 1)')
  expect(reopened.nodes[label.id].bindings?.text).toBe('gap')
  expect(reopened.nodes[frame.id].bindings?.['strokes.0.paint.color']).toBe('stroke')
})

test('imported variable details and number text bindings stay executable', () => {
  const doc = blank('Details')
  doc.schemaVersion = 6
  const label = node('text', 0, 0, 80, 24)
  doc.nodes = { [label.id]: label }
  doc.pages[0].children = [label.id]
  const records = new Map<string, Record<string, unknown>>([
    ['set', { type: 'VARIABLE_SET', name: 'Primitives', key: 'set-key', variableSetModes: [
      { name: 'Mode 1', id: { sessionID: 9, localID: 1 } },
      { name: 'Mode 2', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['accent', { type: 'VARIABLE', name: 'Accent QA 4', key: 'accent', variableResolvedType: 'COLOR',
      description: 'Stroke only QA', codeSyntax: { WEB: 'arity4', ANDROID: 'arity_4', iOS: 'arityFour' },
      variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 1 } } } },
      ] } }],
    ['gap', { type: 'VARIABLE', name: 'Gap QA 2', key: 'gap', variableResolvedType: 'FLOAT',
      codeSyntax: { entries: [{ platform: 'WEB', value: 'gapQa2' }] },
      variableSetID: { assetRef: { key: 'set-key' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 42.5 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 73 } } },
      ] } }],
    ['label', { type: 'TEXT', variableConsumptionMap: { entries: [
      { variableField: 'CHARACTERS', variableData: { value: { alias: { assetRef: { key: 'gap' } } } } },
    ] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['label', label.id]]))
  expect(doc.designSystem?.variables.accent).toMatchObject({
    description: 'Stroke only QA', codeSyntax: { WEB: 'arity4', ANDROID: 'arity_4', iOS: 'arityFour' },
  })
  expect(doc.designSystem?.variables.gap.codeSyntax).toEqual({ WEB: 'gapQa2' })
  expect(label.bindings?.text).toBe('gap')
  expect(doc.designSystem?.sketchContainers?.figDocument).toBeUndefined()
  validateDocument(doc)
})

test('shared styles on an internalOnly canvas stay out of scene layers and resolve styleIdForFill', () => {
  const doc = blank('Orbit')
  doc.schemaVersion = 4
  const card = node('rectangle', 0, 0, 120, 80)
  const pill = node('rectangle', 0, 100, 120, 40)
  doc.nodes = { [card.id]: card, [pill.id]: pill }
  doc.pages[0].children = [card.id, pill.id]
  const guid = (value: unknown) => {
    const g = value as { sessionID?: number; localID?: number } | undefined
    return g ? `${g.sessionID}:${g.localID}` : ''
  }
  const styleAssetKey = '7c5cd60000000000000000000000000000000001'
  const records = new Map<string, Record<string, unknown>>([
    ['0:0', { type: 'DOCUMENT', name: 'Orbit', guid: { sessionID: 0, localID: 0 } }],
    ['0:1', { type: 'CANVAS', name: 'Page 1', guid: { sessionID: 0, localID: 1 }, parentIndex: { guid: { sessionID: 0, localID: 0 } } }],
    ['0:2', { type: 'CANVAS', name: 'Internal Only Canvas', internalOnly: true, visible: false, guid: { sessionID: 0, localID: 2 }, parentIndex: { guid: { sessionID: 0, localID: 0 }, position: '~' } }],
    ['1:20', {
      type: 'ROUNDED_RECTANGLE', name: 'Orbit/Violet surface', styleType: 'FILL', isPublishable: true,
      parentIndex: { guid: { sessionID: 0, localID: 2 }, position: '!' },
      fillPaints: [{ type: 'SOLID' }],
    }],
    ['1:21', {
      type: 'ROUNDED_RECTANGLE', name: 'Published/Violet surface', styleType: 'FILL', isPublishable: false,
      key: styleAssetKey,
      parentIndex: { guid: { sessionID: 0, localID: 2 }, position: '"' },
      fillPaints: [{ type: 'SOLID' }],
    }],
    ['1:10', { type: 'RECTANGLE', styleIdForFill: { guid: { sessionID: 1, localID: 20 } } }],
    ['1:11', { type: 'RECTANGLE', styleIdForFill: { assetRef: { key: styleAssetKey } } }],
  ])
  expect(includeFigRecord(records.get('0:2'), records, guid)).toBe(true)
  expect(includeFigRecord(records.get('1:20'), records, guid)).toBe(false)
  expect(includeFigRecord(records.get('1:21'), records, guid)).toBe(false)
  const localStyleId = uid()
  const publishedStyleId = uid()
  const ids = new Map([
    ['0:1', doc.pages[0].id],
    ['0:2', uid()],
    ['1:20', localStyleId],
    ['1:21', publishedStyleId],
    ['1:10', card.id],
    ['1:11', pill.id],
  ])
  const violet: Paint = { id: uid(), kind: 'solid', color: '#7c5cd6', opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' }
  applyFigDocumentSemantics(doc, records, ids, guid, {
    toPaint: () => violet,
    effectsOf: () => [],
    strokesOf: () => [],
    fallbackName: 'Orbit',
  }, { add() { return undefined } })
  validateDocument(doc)
  expect(doc.designSystem?.styles[localStyleId]).toMatchObject({ name: 'Orbit/Violet surface', kind: 'paint' })
  expect(doc.designSystem?.styles[publishedStyleId]).toMatchObject({ name: 'Published/Violet surface', kind: 'paint' })
  expect(card.styleRefs?.fills).toBe(localStyleId)
  expect(pill.styleRefs?.fills).toBe(publishedStyleId)
})
