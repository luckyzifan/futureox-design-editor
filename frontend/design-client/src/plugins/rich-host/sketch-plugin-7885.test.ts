import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function makeEditor(name: string) {
  const editor = new Editor(blank(name))
  editors.push(editor)
  return editor
}

describe('#7885 Sketch plugin JSON prototype isolation and lazy action delivery', () => {
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.dispose()
  })

  it('parses .json modules with JSON.parse so __proto__ never mutates export prototypes', async () => {
    const editor = makeEditor('Sketch JSON Proto')
    const bundle = buildSketchPluginBundle(
      {
        name: 'JSON Proto Test',
        identifier: 'com.example.sketch.json-proto',
        commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
      },
      new Map([
        ['payload.json', '{"__proto__": {"polluted": true}, "safe": 42}'],
        ['main.js', `
          function onRun() {
            const data = require('./payload.json')
            console.log(JSON.stringify({
              protoIsObjectProto: Object.getPrototypeOf(data) === Object.prototype,
              protoPolluted: Object.getPrototypeOf(data).polluted === true,
              inheritedPolluted: data.polluted === true,
              hasOwnProtoKey: Object.prototype.hasOwnProperty.call(data, '__proto__'),
              safe: data.safe,
            }))
          }
        `],
      ]),
    )
    const run = await openPlugin(editor, bundle)
    try {
      expect(JSON.parse(run.logs[0])).toEqual({
        protoIsObjectProto: true,
        protoPolluted: false,
        inheritedPolluted: false,
        hasOwnProtoKey: true,
        safe: 42,
      })
    } finally {
      run.close()
    }
  })

  it('lazily requires unexecuted action scripts and rejects prototype property action handlers', async () => {
    const editor = makeEditor('Sketch Lazy Action')
    const bundle = buildSketchPluginBundle(
      {
        name: 'Lazy Action Test',
        identifier: 'com.example.sketch.lazy-action',
        commands: [
          { identifier: 'open', name: 'Open', script: 'entry.js', handler: 'onRun' },
          {
            identifier: 'handle-url',
            name: 'Handle URL',
            script: 'url-action.js',
            handlers: { run: 'onRun', actions: { HandleURL: 'onHandleURL' } },
          },
          {
            identifier: 'proto-handler',
            name: 'Proto Handler',
            script: 'empty-action.js',
            handlers: { run: 'onRun', actions: { HandleURL: 'toString' } },
          },
        ],
      },
      new Map([
        ['entry.js', `
          function onRun() {
            const sketch = require('sketch')
            const async = require('sketch/async')
            // Keep session alive via fiber + UI so external Sketch URL actions can be dispatched.
            async.createFiber()
            figma.showUI('<p>ready</p>', { visible: false })
            new sketch.ShapePath({
              parent: sketch.getSelectedDocument().selectedPage,
              name: 'entry-ran',
              frame: { x: 0, y: 0, width: 10, height: 10 },
            })
          }
        `],
        ['url-action.js', `
          function onHandleURL(context) {
            const sketch = require('sketch')
            const tag = String(context.actionContext.query.tag || '')
            new sketch.ShapePath({
              parent: sketch.getSelectedDocument().selectedPage,
              name: 'lazy-url:' + tag,
              frame: { x: 20, y: 0, width: 10, height: 10 },
            })
          }
        `],
        ['empty-action.js', 'exports.noop = function () {}'],
      ]),
    )
    const run = await openPlugin(editor, bundle, { command: 'open', onUi: () => {} })
    try {
      await run.dispatchSketchUrl('sketch://plugin/com.example.sketch.lazy-action/handle-url?tag=loaded')
      expect(Object.values(editor.authoredDocument.nodes).some(n => n.name === 'lazy-url:loaded')).toBe(true)

      await expect(
        Promise.resolve().then(() => run.dispatchSketchUrl('sketch://plugin/com.example.sketch.lazy-action/proto-handler?tag=evil')),
      ).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('toString'),
      })
    } finally {
      run.close()
    }
  })
})
