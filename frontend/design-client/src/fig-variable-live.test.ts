import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { importFigVariableNodes } from './import-fig-document'
import { localOpen, localSave } from './local-store'
import { blank, node, paint, stroke } from './model'
import { setNodeVariableMode } from './design-system'

function storageBoundary() {
  const stores = new Map<string, Map<string, any>>(['documents', 'catalog', 'session', 'revisions'].map(name => [name, new Map()]))
  const key = (value: unknown) => JSON.stringify(value)
  const db = {
    close() {},
    transaction() {
      let pending = 0, finished = false
      const request = (fn: () => unknown) => {
        const result: any = {}; pending++
        queueMicrotask(() => {
          result.result = fn(); result.onsuccess?.(); pending--
          queueMicrotask(() => { if (!pending && !finished) { finished = true; tx.oncomplete?.() } })
        })
        return result
      }
      const tx: any = {
        oncomplete: null, onerror: null, onabort: null,
        abort() { finished = true; tx.onabort?.() },
        objectStore(name: string) {
          const store = stores.get(name)!
          return {
            get: (id: unknown) => request(() => structuredClone(store.get(key(id)))),
            put: (value: any, id?: unknown) => { store.set(key(id ?? [value.documentId, value.revision]), structuredClone(value)) },
            delete: (id: unknown) => store.delete(key(id)),
            getAllKeys: (range: any) => request(() => [...store.keys()].map(id => JSON.parse(id)).filter(id => id[0] === range.lower[0]).sort((a, b) => a[1] - b[1])),
          }
        },
      }
      return tx
    },
  }
  vi.stubGlobal('IDBKeyRange', { bound: (lower: unknown, upper: unknown) => ({ lower, upper }) })
  vi.stubGlobal('indexedDB', { open() { const request: any = {}; queueMicrotask(() => { request.result = db; request.onsuccess?.() }); return request } })
}
const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); vi.unstubAllGlobals() })

function imported() {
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
    ['stroke', { type: 'VARIABLE', name: 'Accent QA 4', key: 'stroke', variableResolvedType: 'COLOR', variableSetID: { assetRef: { key: 'qa' } },
      variableScopes: ['STROKE'],
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { colorValue: { r: 1, g: 1, b: 1, a: 1 } } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { colorValue: { r: 0.067, g: 0.133, b: 0.2, a: 1 } } } },
      ] } }],
    ['frame', { type: 'FRAME', strokePaints: [{ colorVar: alias('stroke') }],
      variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
    ['label', { type: 'TEXT', variableConsumptionMap: { entries: [{ variableField: 'TEXT_DATA', variableData: alias('gap') }] },
      variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['frame', frame.id], ['label', label.id]]))
  return { doc, frame, label }
}

test('guid and parameter-map number text stay live through edits, undo and reopen', async () => {
  storageBoundary()
  const doc = blank('Variables')
  doc.schemaVersion = 4
  const byGuid = node('text', 0, 0, 40, 20)
  byGuid.name = 'By guid'
  byGuid.text = '73'
  const byParameter = node('text', 0, 30, 40, 20)
  byParameter.name = 'By parameter map'
  byParameter.text = '73'
  doc.nodes = { [byGuid.id]: byGuid, [byParameter.id]: byParameter }
  doc.pages[0].children = [byGuid.id, byParameter.id]
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'QA', key: 'qa', variableSetModes: [
      { name: 'Mode 1', id: { sessionID: 9, localID: 1 } },
      { name: 'Mode 2', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Gap QA 2', key: 'gap', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'qa' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 42.5 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 73 } } },
      ] } }],
    ['by-guid', { type: 'TEXT', variableConsumptionMap: { entries: [{
      variableField: 'TEXT_DATA',
      variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: { sessionID: 1, localID: 4 } } } },
    }] }, variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
    ['by-parameter', { type: 'TEXT', parameterConsumptionMap: { entries: [
      { variableField: 'VISIBLE', variableData: { dataType: 'PROP_REF', resolvedDataType: 'BOOLEAN', value: { propRefValue: { defId: { sessionID: 9, localID: 9 } } } } },
      { variableField: 'TEXT_DATA', variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { assetRef: { key: 'gap' } } } } },
    ] }, variableModeBySetMap: { entries: [{ variableSetID: { guid: { sessionID: 1, localID: 3 } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
  ])
  importFigVariableNodes(doc, records, new Map([['by-guid', byGuid.id], ['by-parameter', byParameter.id]]))
  expect(byGuid.bindings?.text).toBe('1:4')
  expect(byParameter.bindings?.text).toBe('1:4')
  expect(byParameter.bindings?.visible).toBeUndefined()
  expect(doc.designSystem?.sketchContainers?.figDocument).toBeUndefined()
  const editor = new Editor(doc)
  editors.push(editor)
  expect(editor.state.doc.nodes[byGuid.id].text).toBe('73')
  expect(editor.state.doc.nodes[byParameter.id].text).toBe('73')
  const bound = editor.state.doc
  editor.change('切回继承模式', draft => {
    setNodeVariableMode(draft, byGuid.id, 'qa')
    setNodeVariableMode(draft, byParameter.id, 'qa')
  })
  expect(editor.state.doc.nodes[byGuid.id].text).toBe('42.50')
  expect(editor.state.doc.nodes[byParameter.id].text).toBe('42.50')
  expect(editor.state.doc.nodes[byGuid.id].bindings?.text).toBe('1:4')
  editor.change('改 Mode 1 数值', draft => {
    draft.designSystem!.variables['1:4'].values['Mode 1'] = 18
  })
  expect(editor.state.doc.nodes[byGuid.id].text).toBe('18')
  expect(editor.state.doc.nodes[byParameter.id].text).toBe('18')
  const edited = editor.state.doc
  await localSave(edited)
  const reopened = await localOpen(doc.id)
  expect(reopened?.document.nodes[byGuid.id].text).toBe('18')
  expect(reopened?.document.nodes[byParameter.id].bindings?.text).toBe('1:4')
  expect(reopened?.document.designSystem?.variables['1:4'].values['Mode 2']).toBe(73)
  const again = new Editor(reopened!.document)
  editors.push(again)
  expect(again.state.doc.nodes[byParameter.id].text).toBe('18')
  editor.undo()
  expect(editor.state.doc.nodes[byGuid.id].text).toBe('42.50')
  expect(editor.state.doc.designSystem?.variables['1:4'].values['Mode 1']).toBe(42.5)
  editor.undo()
  expect(editor.state.doc).toEqual(bound)
  expect(editor.state.doc.nodes[byGuid.id].text).toBe('73')
  expect(editor.state.doc.nodes[byGuid.id].variableModes).toEqual({ qa: 'Mode 2' })
})

test('text named only by the textData ordinal stays live through a mode switch', () => {
  const doc = blank('Variables')
  doc.schemaVersion = 4
  const label = node('text', 0, 0, 40, 20)
  label.name = 'Gap label'
  label.text = '73'
  doc.nodes = { [label.id]: label }
  doc.pages[0].children = [label.id]
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'QA', key: 'qa', variableSetModes: [
      { name: 'Mode 1', id: { sessionID: 9, localID: 1 } },
      { name: 'Mode 2', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Gap QA 2', key: 'gap', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'qa' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 42.5 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 73 } } },
      ] } }],
    ['ordinal', { type: 'TEXT', variableConsumptionMap: { entries: [{
      nodeField: 42,
      variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: { sessionID: 1, localID: 4 } } } },
    }] }, variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] } }],
    ['missing', { type: 'TEXT', variableConsumptionMap: { entries: [{
      nodeField: 42, variableField: 'MISSING',
      variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { guid: { sessionID: 1, localID: 4 } } } },
    }] } }],
  ])
  const missing = node('text', 0, 30, 40, 20)
  missing.text = '73'
  doc.nodes[missing.id] = missing
  doc.pages[0].children.push(missing.id)
  importFigVariableNodes(doc, records, new Map([['ordinal', label.id], ['missing', missing.id]]))
  expect(label.bindings?.text).toBe('1:4')
  expect(missing.bindings?.text).toBe('1:4')
  expect(doc.designSystem?.sketchContainers?.figDocument).toBeUndefined()
  const editor = new Editor(doc)
  editors.push(editor)
  expect(editor.state.doc.nodes[label.id].text).toBe('73')
  editor.change('切回继承模式', draft => { setNodeVariableMode(draft, label.id, 'qa') })
  expect(editor.state.doc.nodes[label.id].text).toBe('42.50')
  expect(editor.state.doc.nodes[label.id].bindings?.text).toBe('1:4')
  editor.change('改 Mode 1 数值', draft => { draft.designSystem!.variables['1:4'].values['Mode 1'] = 18 })
  expect(editor.state.doc.nodes[label.id].text).toBe('18')
  editor.undo()
  expect(editor.state.doc.nodes[label.id].text).toBe('42.50')
  editor.undo()
  expect(editor.state.doc.nodes[label.id].text).toBe('73')
})

test('number text and stroke color follow mode changes, undo and save', async () => {
  storageBoundary()
  const { doc, frame, label } = imported()
  const editor = new Editor(doc)
  editors.push(editor)
  expect(editor.state.doc.nodes[label.id].text).toBe('73')
  expect(editor.state.doc.nodes[label.id].bindings?.text).toBe('gap')
  expect(editor.state.doc.nodes[frame.id].strokes[0].paint.color).toBe('#112233')
  expect(editor.state.doc.nodes[frame.id].bindings?.['strokes.0.paint.color']).toBe('stroke')
  const bound = editor.state.doc
  editor.change('切回继承模式', draft => {
    setNodeVariableMode(draft, label.id, 'qa')
    setNodeVariableMode(draft, frame.id, 'qa')
  })
  expect(editor.state.doc.nodes[label.id].text).toBe('42.50')
  expect(editor.state.doc.nodes[frame.id].strokes[0].paint.color).toBe('#ffffff')
  expect(editor.state.doc.nodes[label.id].bindings?.text).toBe('gap')
  expect(editor.state.doc.nodes[frame.id].bindings?.['strokes.0.paint.color']).toBe('stroke')
  const inherited = editor.state.doc
  await localSave(inherited)
  const reopened = await localOpen(doc.id)
  expect(reopened?.document.nodes[label.id].text).toBe('42.50')
  expect(reopened?.document.nodes[frame.id].strokes[0].paint.color).toBe('#ffffff')
  expect(reopened?.document.nodes[label.id].bindings?.text).toBe('gap')
  expect(reopened?.document.designSystem?.variables.stroke.scopes).toEqual(['STROKE_COLOR'])
  const again = new Editor(reopened!.document)
  editors.push(again)
  expect(again.state.doc.nodes[label.id].text).toBe('42.50')
  editor.undo()
  expect(editor.state.doc).toEqual(bound)
  expect(editor.state.doc.nodes[label.id].text).toBe('73')
  expect(editor.state.doc.nodes[frame.id].strokes[0].paint.color).toBe('#112233')
})

test('STRINGIFY expression number-to-text bindings stay live across mode switch, value edits, undo/redo, and .fd binary round-trip (#1327)', async () => {
  const { encodeDocumentBinary, decodeDocumentBinary } = await import('./kernel/binfmt')
  const { initializePicking, prepareDocumentForEditing } = await import('./kernel/picking')
  await initializePicking()

  const doc = blank('Variables STRINGIFY')
  doc.schemaVersion = 4
  const label = node('text', 0, 0, 60, 24)
  label.name = 'Gap text'
  label.text = '73'
  const propText = node('text', 0, 30, 60, 24)
  propText.name = 'PropRef text'
  propText.text = '0'
  doc.nodes = { [label.id]: label, [propText.id]: propText }
  doc.pages[0].children = [label.id, propText.id]

  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'QA', key: 'qa', variableSetModes: [
      { name: 'Mode 1', id: { sessionID: 9, localID: 1 } },
      { name: 'Mode 2', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', { type: 'VARIABLE', name: 'Gap QA 2', key: 'gap', variableResolvedType: 'FLOAT', variableSetID: { assetRef: { key: 'qa' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { floatValue: 42.5 } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { floatValue: 73 } } },
      ] } }],
    ['label', {
      type: 'TEXT',
      parameterConsumptionMap: { entries: [{
        variableField: 'TEXT_DATA',
        variableData: {
          dataType: 'EXPRESSION',
          resolvedDataType: 'STRING',
          value: {
            expressionValue: {
              expressionFunction: 'STRINGIFY',
              expressionArguments: [{
                dataType: 'ALIAS',
                resolvedDataType: 'FLOAT',
                value: { alias: { guid: { sessionID: 1, localID: 4 } } },
              }],
            },
          },
        },
      }] },
      variableModeBySetMap: { entries: [{ variableSetID: { assetRef: { key: 'qa' } }, variableModeID: { sessionID: 9, localID: 2 } }] },
    }],
    ['prop-text', {
      type: 'TEXT',
      parameterConsumptionMap: { entries: [{
        variableField: 'TEXT_DATA',
        variableData: {
          dataType: 'EXPRESSION',
          resolvedDataType: 'STRING',
          value: {
            expressionValue: {
              expressionFunction: 'STRINGIFY',
              expressionArguments: [{
                dataType: 'PROP_REF',
                resolvedDataType: 'FLOAT',
                value: { propRefValue: { defId: { sessionID: 9, localID: 99 } } },
              }],
            },
          },
        },
      }] },
    }],
  ])

  importFigVariableNodes(doc, records, new Map([['label', label.id], ['prop-text', propText.id]]))
  expect(label.bindings?.text).toBe('1:4')
  expect(propText.bindings?.text).toBeUndefined()
  expect(doc.designSystem?.sketchContainers?.figDocument).toBeUndefined()

  const prepared = prepareDocumentForEditing(doc)
  const editor = new Editor(prepared)
  editors.push(editor)
  expect(editor.state.doc.nodes[label.id].text).toBe('73')

  editor.change('reset layer mode to Auto', draft => {
    setNodeVariableMode(draft, label.id, 'qa')
  })
  expect(editor.state.doc.nodes[label.id].text).toBe('42.50')

  editor.change('update Mode 1 float value', draft => {
    draft.designSystem!.variables['1:4'].values['Mode 1'] = 99.25
  })
  expect(editor.state.doc.nodes[label.id].text).toBe('99.25')

  editor.undo()
  expect(editor.state.doc.nodes[label.id].text).toBe('42.50')
  editor.undo()
  expect(editor.state.doc.nodes[label.id].text).toBe('73')
  editor.redo()
  expect(editor.state.doc.nodes[label.id].text).toBe('42.50')

  const fdBytes = encodeDocumentBinary(editor.state.doc)
  const reopened = prepareDocumentForEditing(decodeDocumentBinary(fdBytes))
  expect(reopened.nodes[label.id].text).toBe('42.50')
  expect(reopened.nodes[label.id].bindings?.text).toBe('1:4')
})
