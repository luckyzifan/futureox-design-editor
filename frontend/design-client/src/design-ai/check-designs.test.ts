import { expect, it } from 'vitest'
import { emptySystem, rememberDetachedLibraryComponents } from '../design-system'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, type DesignDocument } from '../model'
import { NUMBER_BINDING_PATHS, bindingScopeNames } from '../variable-editing'
import { checkDesigns, draftDesignCheckPreview, MAX_CHECK_LAYERS, type DesignCheckOptions } from './check-designs'

function inspect(doc: DesignDocument, options: Partial<DesignCheckOptions> = {}) {
  const result = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null, ...options })
  if (result.status !== 'ok') throw Error(result.status)
  return result.rows
}

it('offers the closest admissible variable for every supported numeric field', () => {
  const doc = blank()
  const card = node('frame', 0, 0, 80, 40)
  const label = node('text')
  const polygon = node('polygon')
  card.layout = { ...defaultLayout(), wrap: true, gap: 12, lineGap: 20, padding: [12, 12, 12, 12] }
  card.radii = [10, 10, 10, 10]
  card.sizing = { ...defaultSizing(), minWidth: 60, maxWidth: 240, minHeight: 40, maxHeight: 180 }
  polygon.cornerRadius = 10
  card.opacity = .8
  card.children.push(label.id)
  label.fontSize = 16
  label.textStyle = { ...defaultTextStyle(), weight: 400, lineHeightPixels: 24, letterSpacing: .25, paragraphSpacing: 8, paragraphIndent: 4 }
  doc.nodes = { [card.id]: card, [label.id]: label, [polygon.id]: polygon }
  doc.pages[0].children.push(card.id, polygon.id)
  const system = doc.designSystem = emptySystem()
  system.collections.tokens = { name: 'Tokens', modes: ['light'], defaultMode: 'light' }
  const values = [80, 40, .8, 16, 10, 12, 20, 400, 24, .25, 8, 4, 60, 240, 40, 180]
  NUMBER_BINDING_PATHS.forEach((path, i) => {
    system.variables[`token-${i}`] = {
      name: path, collection: 'tokens', kind: 'number', scopes: [...bindingScopeNames(path)!],
      values: { light: values[i] },
    }
  })
  system.variables.bad = { name: 'Opacity far outside the domain', collection: 'tokens', kind: 'number',
    scopes: ['OPACITY'], values: { light: 2 } }
  const rows = inspect(doc)
  const byField = [...rows.dimensions, ...rows.typography]
  NUMBER_BINDING_PATHS.forEach((path, i) => {
    const target = path === 'cornerRadius' ? polygon : path === 'fontSize' || path.startsWith('textStyle.') ? label : card
    const row = byField.find(item => item.field === path && item.nodeIds.includes(target.id))!
    expect(row.choices[0], path).toMatchObject({ value: values[i], exact: true })
    if (path === 'opacity') expect(row.choices.map(c => c.id)).not.toContain('bad')
  })
  expect(rows.dimensions.find(row => row.field === 'layout.padding.0')?.choices[0].value).toBe(12)
  expect(rows.dimensions.find(row => row.field === 'radii.0')?.choices[0].value).toBe(10)
  expect(rows.dimensions.find(row => row.field === 'cornerRadius')?.nodeIds).toEqual([polygon.id])
})

it('uses inherited modes, fill scopes and deterministic local usage without mutating a preview base', () => {
  const doc = blank()
  const container = node('frame')
  const rect = node('rectangle')
  const reference = node('rectangle')
  const hidden = { ...node('rectangle'), visible: false }
  container.name = 'Dark'
  container.variableModes = { palette: 'dark' }
  container.children = [rect.id, hidden.id]
  rect.fills = [paint('#254060')]
  reference.bindings = { 'fills.0.color': 'used' }
  doc.nodes = Object.fromEntries([container, rect, reference, hidden].map(n => [n.id, n]))
  doc.pages[0].children = [container.id, reference.id]
  const system = doc.designSystem = emptySystem()
  system.collections.palette = { name: 'Palette', modes: ['light', 'dark'], defaultMode: 'light' }
  for (const [id, name, scope] of [['frame', 'Frame', 'FRAME_FILL'], ['unused', 'A', 'SHAPE_FILL'], ['used', 'B', 'SHAPE_FILL']]) {
    system.variables[id] = { name, scopes: [scope], collection: 'palette', kind: 'color',
      values: { light: '#bc2255', dark: '#254060' } }
  }
  const row = inspect(doc, { nodeIds: [rect.id, container.id] }).colors.find(item => item.nodeIds.includes(rect.id))!
  expect(row.choices.map(choice => choice.id)).toEqual(['used', 'unused'])
  expect(row.choices[0]).toMatchObject({ value: '#254060', exact: true })
  const next = draftDesignCheckPreview(doc, { row, choice: row.choices[1] })
  expect(next.nodes[rect.id].bindings?.['fills.0.color']).toBe('unused')
  expect(doc.nodes[rect.id].bindings).toBeUndefined()
  expect(next.nodes[hidden.id]).toBe(doc.nodes[hidden.id])
})

it('finds excluded variables, text styles, linked and explicitly detached component sources and missing libraries', () => {
  const doc = blank()
  const shape = node('rectangle')
  const text = node('text')
  const source = { ...node('rectangle'), component: { variants: {}, properties: {} } }
  const placement = { ...node('rectangle'), instance: { componentId: source.id, overrides: {}, propertyValues: {} } }
  const detached = { ...node('rectangle'), instance: { ...placement.instance } }
  doc.pages[0].children = [shape.id, text.id, placement.id, detached.id]
  doc.pages.push({ id: 'library-page', name: 'Library', children: [source.id], background: '#ffffff' })
  doc.nodes = Object.fromEntries([shape, text, source, placement, detached].map(n => [n.id, n]))
  const system = doc.designSystem = emptySystem()
  system.libraries.tokens = { name: 'Brand kit', digest: 'proof', version: 1, componentIds: [source.id], nodeMap: { source: source.id } }
  const missing = '6c935fc3-db29-468f-a6aa-c990094219b8'
  const absentColor = `${missing}/color`
  system.collections.local = { name: 'Color', modes: ['default'], defaultMode: 'default' }
  system.variables[absentColor] = { name: 'Copied', collection: 'local', kind: 'color', values: { default: '#000000' } }
  system.variables['tokens/dark'] = { name: 'Dark', collection: 'local', kind: 'color', values: { default: '#000000' } }
  system.variables.local = { name: 'Local black', collection: 'local', kind: 'color', values: { default: '#000000' } }
  system.styles['tokens/text'] = { name: 'Body', kind: 'text', value: defaultTextStyle() }
  system.styles.local = { name: 'Local Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 24 } }
  shape.bindings = { 'fills.0.color': absentColor }
  text.bindings = { 'fills.0.color': 'tokens/dark' }
  text.styleRefs = { textStyle: 'tokens/text' }
  rememberDetachedLibraryComponents(doc, [detached.id])
  delete doc.nodes[detached.id].instance
  const rows = inspect(doc)
  expect(rows.colors.filter(item => item.reason).map(item => item.reason).sort()).toEqual(['excluded-library', 'missing-library'])
  expect(rows.colors.find(item => item.reason === 'missing-library')?.choices.map(item => item.id)).toEqual(['local'])
  const replacement = rows.typography.find(item => item.reason === 'excluded-library')!
  expect(replacement.choices[0].id).toBe('local')
  const preview = draftDesignCheckPreview(doc, { row: replacement, choice: replacement.choices[0] })
  expect(preview.nodes[text.id]).toMatchObject({ fontSize: 24, styleRefs: { textStyle: 'local' } })
  expect(rows.components.map(item => item.reason).sort()).toEqual(['detached-component', 'excluded-library'])
  expect(inspect(doc, { libraries: new Set(['tokens']) }).components.map(item => item.reason)).toEqual(['detached-component'])
  const wrong = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [source.id], libraries: new Set(), contrast: null })
  expect(wrong.status).toBe('invalid-selection')
})

it('counts overlapping selections once and rejects the layer after the 25,000-layer limit', () => {
  const doc = blank()
  const group = node('group')
  const specimen = node('rectangle')
  doc.nodes[group.id] = group
  doc.pages[0].children = [group.id]
  for (let i = 0; i < MAX_CHECK_LAYERS; i++) {
    const id = `layer-${i}`
    group.children.push(id)
    doc.nodes[id] = { ...specimen, id }
  }
  const options = { pageId: doc.pages[0].id, nodeIds: [group.id, 'layer-1'], libraries: new Set<string>(), contrast: null }
  expect(checkDesigns(doc, options).status).toBe('too-many-layers')
  group.children.pop()
  expect(checkDesigns(doc, options)).toMatchObject({ status: 'ok', scanned: MAX_CHECK_LAYERS })
})
