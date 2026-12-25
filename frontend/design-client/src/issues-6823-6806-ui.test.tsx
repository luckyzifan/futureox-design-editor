// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { blank, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { ComponentPanel } from './ComponentPanel'
import { insertInstance, instanceHasChanges } from './components'
import { deleteVariable, variableReferences } from './variable-editing'
import { bindFigmaColorReference } from './canvas-color-picker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
})

function makeEditor(doc = blank('UI 6823 6806')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

describe('#6823 ComponentPanel Remove property button purges instance bindings & ghost overrides', () => {
  test('clicking Remove property on a main component unlocks bound variable and resets instanceHasChanges', async () => {
    const doc = blank('ComponentPanel remove property')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.btnLabel = {
      name: 'BtnLabel',
      collection: 'col',
      kind: 'string',
      values: { Light: 'Confirm' },
    }

    const label = node('text', 8, 8, 80, 20)
    label.componentKey = 'label-key'
    label.text = 'Default'
    const master = node('frame', 0, 0, 120, 40)
    master.name = 'ButtonMaster'
    master.children = [label.id]
    master.component = {
      description: '',
      variants: {},
      properties: {
        propLabel: { name: 'Label', kind: 'text', targetKey: 'label-key', defaultValue: 'Default' },
      },
    }
    doc.nodes = { [master.id]: master, [label.id]: label }
    doc.pages[0].children = [master.id]

    const instBoundId = insertInstance(doc, master.id, doc.pages[0].id, { x: 160, y: 0 })
    doc.nodes[instBoundId].bindings = { 'componentOverrides.propLabel': 'btnLabel' }
    doc.nodes[instBoundId].instance!.overrides.$root = {
      bindings: { 'componentOverrides.propLabel': 'btnLabel' },
    }
    const instCustomId = insertInstance(doc, master.id, doc.pages[0].id, { x: 320, y: 0 })
    doc.nodes[instCustomId].instance!.propertyValues.propLabel = 'Custom Title'

    const editor = makeEditor(doc)
    editor.select([master.id])

    await render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[master.id]} ids={[master.id]} />)
    const removeBtn = host.querySelector('button[title="Delete property Label"]') as HTMLButtonElement | null
    expect(removeBtn).not.toBeNull()
    await act(async () => { removeBtn?.click() })

    const after = editor.state.doc
    expect(after.nodes[master.id].component?.properties.propLabel).toBeUndefined()
    expect(after.nodes[instBoundId].bindings).toBeUndefined()
    expect(after.nodes[instBoundId].instance?.overrides.$root).toBeUndefined()
    expect(after.nodes[instCustomId].instance?.propertyValues).toEqual({})
    expect(instanceHasChanges(after, instCustomId)).toBe(false)
    expect(variableReferences(after, 'btnLabel', 'en')).toEqual([])

    editor.change('Delete BtnLabel', draft => deleteVariable(draft, 'btnLabel'))
    expect(editor.state.doc.designSystem?.variables.btnLabel).toBeUndefined()
  })

  test('clicking Remove property on a componentSet purges all variant instances', async () => {
    const doc = blank('ComponentSet remove property')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.setTitle = {
      name: 'SetTitle',
      collection: 'col',
      kind: 'string',
      values: { Light: 'Go' },
    }

    const label = node('text', 8, 8, 80, 20)
    label.componentKey = 'lbl'
    label.text = 'Default'
    const variant = node('frame', 0, 0, 120, 40)
    variant.children = [label.id]
    variant.component = { description: '', variants: { Size: 'M' }, properties: {} }

    const setNode = node('frame', 0, 0, 200, 80)
    setNode.componentSet = true
    setNode.componentSetProperties = {
      pTitle: {
        name: 'Title',
        kind: 'text',
        targetKey: 'lbl',
        defaultValue: 'Default',
        variantTargets: { [variant.id]: ['lbl'] },
      },
    }
    setNode.children = [variant.id]
    doc.nodes = { [setNode.id]: setNode, [variant.id]: variant, [label.id]: label }
    doc.pages[0].children = [setNode.id]

    const instId = insertInstance(doc, variant.id, doc.pages[0].id, { x: 240, y: 0 })
    doc.nodes[instId].bindings = { 'componentOverrides.pTitle': 'setTitle' }
    doc.nodes[instId].instance!.overrides.$root = {
      bindings: { 'componentOverrides.pTitle': 'setTitle' },
    }
    doc.nodes[instId].instance!.propertyValues.pTitle = 'Override'

    const editor = makeEditor(doc)
    editor.select([setNode.id])
    await render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[setNode.id]} ids={[setNode.id]} />)
    const removeBtn = host.querySelector('button[title="Delete set property Title"]') as HTMLButtonElement | null
    expect(removeBtn).not.toBeNull()
    await act(async () => { removeBtn?.click() })

    const after = editor.state.doc
    expect(after.nodes[setNode.id].componentSetProperties).toBeUndefined()
    expect(after.nodes[instId].bindings).toBeUndefined()
    expect(after.nodes[instId].instance?.propertyValues).toEqual({})
    expect(instanceHasChanges(after, instId)).toBe(false)
    expect(variableReferences(after, 'setTitle', 'en')).toEqual([])
  })
})

describe('#6806 Figma Shift+Click gradient stroke & paint style on rich text', () => {
  test('bindFigmaColorReference converts gradient stroke to solid preserving width/opacity and clears rich text run color on paint style', () => {
    const doc = blank('Gradient stroke and style text')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.green = { name: 'Green', collection: 'col', kind: 'color', values: { Light: '#00aa55' } }
    sys.variables.red = { name: 'Red', collection: 'col', kind: 'color', values: { Light: '#ef4444' } }
    sys.variables.sw = { name: 'SW', collection: 'col', kind: 'number', values: { Light: 4 } }
    sys.variables.op = { name: 'Op', collection: 'col', kind: 'number', values: { Light: 0.8 } }
    sys.styles.greenPaint = { name: 'GreenStyle', kind: 'paint', value: [paint('#00aa55')] }

    const box = node('rectangle', 0, 0, 100, 80)
    box.strokes = [{
      ...stroke('#ef4444', 4),
      paint: {
        ...paint('#ef4444', 'linear'),
        opacity: 0.8,
        stops: [{ offset: 0, color: '#ef4444' }, { offset: 1, color: '#3b82f6' }],
      },
    }]
    box.bindings = {
      'strokes.0.paint.stops.0.color': 'red',
      'strokes.0.paint.opacity': 'op',
      'strokes.0.width': 'sw',
    }

    const richText = node('text', 120, 0, 120, 40)
    richText.text = 'Styled'
    richText.fills = [paint('#111111')]
    richText.textRuns = [{ start: 0, end: 6, color: '#ef4444' }]
    richText.bindings = { 'textRuns.0.color': 'red' }

    doc.nodes = { [box.id]: box, [richText.id]: richText }
    doc.pages[0].children = [box.id, richText.id]

    const editor = makeEditor(doc)
    expect(bindFigmaColorReference(editor, [box.id], { variableId: 'green', channel: 'stroke' })).toBe(1)
    expect(bindFigmaColorReference(editor, [richText.id], { styleId: 'greenPaint', channel: 'fill' })).toBe(1)

    const after = editor.state.doc
    expect(after.nodes[box.id].strokes[0].paint.kind).toBe('solid')
    expect(after.nodes[box.id].strokes[0].paint.stops).toEqual([])
    expect(after.nodes[box.id].strokes[0].paint.color).toBe('#00aa55')
    expect(after.nodes[box.id].bindings).toEqual({
      'strokes.0.paint.opacity': 'op',
      'strokes.0.width': 'sw',
      'strokes.0.paint.color': 'green',
    })
    expect(after.nodes[richText.id].styleRefs?.fills).toBe('greenPaint')
    expect(after.nodes[richText.id].textRuns?.[0]?.color).toBeUndefined()
    expect(after.nodes[richText.id].bindings).toBeUndefined()
  })
})
