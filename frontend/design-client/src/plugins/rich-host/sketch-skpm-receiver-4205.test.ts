import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, validateDocument } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })
const cmd = (identifier: string, script: string, handler: string) => ({ name: identifier, identifier, script, handler })
const bundle = (commands: ReturnType<typeof cmd>[], files: Record<string,string>) =>
  buildSketchPluginBundle({ name: 'Receiver contract', identifier: 'test.sketch.receiver.4205', commands }, new Map(Object.entries(files)))
function editor() {
  const current = new Editor(blank('Receiver contract'))
  editors.push(current)
  return current
}
const createText = `
  function put(text) {
    const { Text, getSelectedDocument } = require('sketch/dom')
    new Text({ parent: getSelectedDocument().selectedPage, text })
  }
`

it.each(['one', 'two'] as const)('runs only the selected declared receiver command: %s', async command => {
  const current = editor()
  const run = await openPlugin(current, bundle([
    cmd('one', 'entry.js', 'first'), cmd('two', 'entry.js', 'second'),
  ], {
    'entry.js': `
      var globalThis = this
      ${createText}
      this.prefix = 'own '
      const info = require('./helper')
      if (require('./helper') !== info || info.value !== 'helper exports') throw Error('require cache behavior changed')
      if (this.helper !== undefined) throw Error('command saw dependency receiver')
      function dispatch(context) {
        if (!context || this !== globalThis) throw Error('lost receiver or context')
        put(this.prefix + context.command.identifier)
      }
      globalThis.first = dispatch
      globalThis.second = async function (context) { await Promise.resolve(); dispatch.call(this, context) }
    `,
    'helper.js': `
      if (this.prefix !== undefined) throw Error('dependency saw command receiver')
      this.helper = 'private'
      this.first = function () { throw Error('wrong app command') }
      exports.value = 'helper exports'
    `,
  }), { command })
  try {
    const written = current.authoredDocument
    expect(Object.values(written.nodes).map(n => n.text)).toEqual(['own ' + command])
    expect(validateDocument(decodeDocumentBinary(encodeDocumentBinary(written))).nodes).toEqual(written.nodes)
    current.undo()
    expect(Object.keys(current.authoredDocument.nodes)).toHaveLength(0)
    expect(current.canUndo).toBe(false)
  } finally { run.close() }
})

it.each([
  ['dependency own receiver', "require('./helper')"],
  ['prototype function', "Object.setPrototypeOf(this, { onRun() { throw Error('prototype handler invoked') } })"],
  ['own accessor', "Object.defineProperty(this, 'onRun', { get() { throw Error('accessor invoked') } })"],
  ['unrelated own receiver handler', "this.other = function () { throw Error('wrong handler invoked') }"],
] as const)('does not resolve an unsafe handler location: %s', async (_, source) => {
  const current = editor()
  const b = bundle([cmd('run', 'main.js', 'onRun')], {
    'main.js': source,
    'helper.js': "this.onRun = function () { throw Error('dependency invoked as command') }",
  })
  await expect(openPlugin(current, b)).rejects.toThrow('Sketch command handler "onRun" was not exported by main.js')
  expect(current.canUndo).toBe(false)
})

it.each([
  ['named export', "exports.onRun = () => put('named')", 'named'],
  ['default export', "exports.default = () => put('default')", 'default'],
  ['function export', "module.exports = () => put('function')", 'function'],
  ['top-level declaration', "function onRun() { put('lexical') }", 'lexical'],
  ['direct guest global', "globalThis.onRun = () => put('global')", 'global'],
] as const)('preserves existing handler resolution before module receiver fallback: %s', async (_, exported, expected) => {
  const current = editor()
  const run = await openPlugin(current, bundle([cmd('run', 'command.cocoascript', 'onRun')], {
    'command.cocoascript': `${createText}; this.onRun = () => put('receiver'); ${exported}`,
  }))
  try { expect(Object.values(current.authoredDocument.nodes).map(n => n.text)).toEqual([expected]) }
  finally { run.close() }
})

it('surfaces a selected receiver handler failure without falling back to another handler', async () => {
  const current = editor()
  await expect(openPlugin(current, bundle([cmd('run', 'entry.js', 'named')], {
    'entry.js': `
      this.named = async function () { await Promise.resolve(); throw Error('selected receiver failed') }
      this.onRun = function () { throw Error('incorrect fallback') }
    `,
  }))).rejects.toThrow(/^selected receiver failed$/)
  expect(current.canUndo).toBe(false)
})

it.each(['alpha', 'beta'] as const)('resolves identically named receiver handlers in two declared files: %s', async command => {
  const current = editor()
  const run = await openPlugin(current, bundle([
    cmd('alpha','alpha.js','run'), cmd('beta','beta.js','run'),
  ], {
    'alpha.js': `${createText}; require('./beta'); this.run = () => put('alpha')`,
    'beta.js': `${createText}; this.run = () => put('beta')`,
  }), { command })
  try { expect(Object.values(current.authoredDocument.nodes).map(n => n.text)).toEqual([command]) }
  finally { run.close() }
})

it('propagates a module initialization error, even if it assigned a receiver handler first', async () => {
  const current = editor()
  const b = bundle([cmd('run','entry.js','onRun')], {
    'entry.js': "this.onRun = function () { throw Error('wrongly ran handler') }; throw Error('initialization failed')",
  })
  await expect(openPlugin(current, b)).rejects.toThrow(/^initialization failed$/)
  expect(current.canUndo).toBe(false)
})
