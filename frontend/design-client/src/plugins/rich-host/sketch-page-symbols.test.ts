import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, uid } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

it.each([false, true])('Sketch Page.getSymbolsPage reads the first conventional page without creating one (existing=%s)', async (hasSymbols) => {
  const doc = blank('Sketch symbols lookup')
  const workspace = doc.pages[0], first = uid()
  doc.pages.push({ ...workspace, id: uid(), name: 'Symbols notes', children: [] })
  if (hasSymbols) {
    doc.pages.push({ ...workspace, id: first, name: 'Symbols', children: [] })
    doc.pages.push({ ...workspace, id: uid(), name: 'Symbols', children: [] })
  }
  const editor = new Editor(doc)
  try {
    const original = editor.authoredDocument
    const bundle = buildSketchPluginBundle({
      name: 'Symbols page lookup', identifier: 'qa.sketch.symbols-page',
      commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
    }, new Map([['command.js', `
      const sketch = require('sketch')
      function onRun() {
        const {Document,Page} = require('sketch/dom')
        const local = Document.getSelectedDocument()
        const fromDocument = Page.getSymbolsPage(local)
        const fromSketch = sketch.Page.getSymbolsPage(sketch.getSelectedDocument())
        console.log(JSON.stringify({
          id: fromDocument?.id ?? null, type: fromDocument?.type ?? null,
          same: fromDocument?.id === fromSketch?.id,
          current: local.selectedPage.id,
          absenceIsUndefined: fromDocument === undefined
        }))
      }
    `]]))
    const run = await openPlugin(editor, bundle)
    try {
      expect(JSON.parse(run.logs.join(''))).toEqual({
        id: hasSymbols ? first : null, type: hasSymbols ? 'Page' : null,
        same: true, current: workspace.id, absenceIsUndefined: !hasSymbols,
      })
      expect(editor.authoredDocument).toBe(original)
    } finally { run.close() }
  } finally { editor.dispose() }
})
