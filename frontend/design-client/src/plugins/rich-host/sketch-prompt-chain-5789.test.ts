import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

const common = `
  const sketch = require('sketch')
  function prompt(label) {
    return new Promise((resolve, reject) => {
      sketch.UI.getInputFromUser(label, { initialValue: '1' }, (err, v) => {
        if (err) reject(err)
        else resolve(v)
      })
    })
  }
  function apply(v) { sketch.getSelectedDocument().selectedLayers.layers[0].name = v }
`
const chain = `prompt('A').then(() => prompt('B')).then(() => prompt('C'))
  .then(apply).catch(e => console.log(String(e)))`
const variants = {
  detached: `function onRun() { ${chain} }`,
  returned: `function onRun() { return ${chain} }`,
  async: `async function onRun() {
    try { await prompt('A'); await prompt('B'); apply(await prompt('C')) }
    catch(e) { console.log(String(e)) }
  }`,
  nested: `function onRun() {
    sketch.UI.getInputFromUser('A', {}, err => {
      if (err) return
      sketch.UI.getInputFromUser('B', {}, err => {
        if (err) return
        sketch.UI.getInputFromUser('C', {}, (err, value) => { if (!err) apply(value) })
      })
    })
  }`,
  afterWrite: `function onRun() {
    sketch.getSelectedDocument().selectedLayers.layers[0].name = 'before'
    ${chain}
  }`,
  afterSetting: `function onRun() {
    sketch.Settings.setSettingForKey('chain-test', 'yes')
    ${chain}
  }`,
}

for (const [style, code] of Object.entries(variants)) {
  for (const cancel of [false, true]) {
    test(`${style}: ${cancel ? 'cancel third prompt' : 'complete all prompts'}`, async () => {
      const bundle = buildSketchPluginBundle({
        name: 'Prompt chain', identifier: 'local.test.prompt.chain',
        commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
      }, new Map([['command.js', common + code]]))
      const doc = blank('Prompt chain')
      doc.schemaVersion = 38
      const rect = node('rectangle', 30, 30, 80, 40)
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      const editor = new Editor(doc)
      editor.select([rect.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      const prompts: string[] = []
      let run: Awaited<ReturnType<typeof openPlugin>> | undefined
      try {
        run = await openPlugin(editor, bundle, {
          command: 'run',
          onPromptInput: async req => {
            prompts.push(req.message)
            return cancel && req.message === 'C'
              ? { cancelled: true }
              : { cancelled: false, value: 'changed' }
          },
        })
        const name = editor.authoredDocument.nodes[rect.id].name
        expect(prompts).toEqual(['A', 'B', 'C'])
        expect(run.closed).toBe(true)
        if (cancel) {
          if (style === 'afterWrite') expect(name).toBe('before')
          else expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        } else {
          expect(name).toBe('changed')
          editor.undo()
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        }
      } finally {
        run?.close()
        editor.dispose()
      }
    }, 90_000)
  }
}
