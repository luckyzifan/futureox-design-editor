import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const ids = {
  first: '61628E95-05C6-4704-B7D0-963D8A7727F7',
  second: '61628E95-05C6-4704-B7D0-963D8A7727F8',
  inactive: '61628E95-05C6-4704-B7D0-963D8A7727F9',
  missing: '61628E95-05C6-4704-B7D0-963D8A7727FA',
}

async function query(script: string): Promise<Record<string, string[]>> {
  const doc = blank('Sketch Find ID')
  const first = { ...node('rectangle', 0, 0, 60, 30), id: ids.first, name: 'Badge' }
  const second = { ...node('rectangle', 90, 0, 32, 16), id: ids.second, name: 'Badge' }
  const inactive = { ...node('rectangle', 0, 0, 12, 8), id: ids.inactive, name: 'Badge' }
  const group = node('group', 0, 0, 128, 48)
  group.children = [second.id]
  for (const layer of [first, second, inactive, group]) doc.nodes[layer.id] = layer
  const activePage = doc.pages[0]
  activePage.children = [first.id, group.id]
  doc.pages.push({ ...activePage, id: 'page-inactive', name: 'Also', children: [inactive.id] })
  const editor = new Editor(doc)
  try {
    const bundle = buildSketchPluginBundle({
      name: 'Sketch Find ID', identifier: 'qa.sketch.find-id',
      commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
    }, new Map([['command.js', `
      const sketch = require('sketch')
      function onRun() {
        const ids = ${JSON.stringify(ids)}
        const doc = sketch.getSelectedDocument()
        const page = doc.selectedPage
        const idsOf = (selector, scope) => sketch.find(selector, scope).map(layer => layer.id)
        const output = JSON.stringify((function () { ${script} })())
        for (let i = 0; i < output.length; i += 200) console.log(output.slice(i, i + 200))
      }
    `]]))
    const before = editor.authoredDocument
    const session = await openPlugin(editor, bundle)
    try {
      expect(editor.authoredDocument).toBe(before)
      return JSON.parse(session.logs.join(''))
    } finally { session.close() }
  } finally { editor.dispose() }
}

it('finds only the exact copied layer ID, even with duplicate names and nested layers', async () => {
  expect(await query(`
    return {
      first: idsOf('#' + ids.first),
      nested: idsOf('  #' + ids.second + '  ', page),
      inactiveDocumentScope: idsOf('#' + ids.inactive, doc),
      inactivePageScope: idsOf('#' + ids.inactive, page),
    }
  `)).toEqual({
    first: [ids.first],
    nested: [ids.second],
    inactiveDocumentScope: [ids.inactive],
    inactivePageScope: [],
  })
})

it('retains exact bracketed ID, name, type and comma-union lookup and does not match invalid hash selectors', async () => {
  expect(await query(`
    return {
      bracket: idsOf('[id="' + ids.second + '"]', page),
      name: idsOf('[name="Badge"]', page),
      type: idsOf('ShapePath', page),
      unknown: idsOf('#' + ids.missing, doc),
      wrongCase: idsOf('#' + ids.first.toLowerCase(), doc),
      partial: idsOf('#' + ids.first.slice(0, -1), doc),
      bare: idsOf('#', page),
      extraHash: idsOf('##' + ids.first, page),
      compound: idsOf('#' + ids.first + ', #'+ ids.second, page),
    }
  `)).toEqual({
    bracket: [ids.second],
    name: [ids.first, ids.second],
    type: [ids.first, ids.second],
    unknown: [],
    wrongCase: [],
    partial: [],
    bare: [],
    extraHash: [],
    compound: [ids.first, ids.second],
  })
})
