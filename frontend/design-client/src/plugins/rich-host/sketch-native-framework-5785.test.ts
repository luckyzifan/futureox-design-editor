import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function makeEditor() {
  const ed = new Editor(blank('A Lion 5785'))
  editors.push(ed)
  return ed
}

// Verbatim entry script of the unmodified A Lion 0.1.1 package
// (com.kevingutowski.AlignTo, AlignTo_Main): it calls AlignTo.go(context)
// from the bundled native AlignTo.framework first and falls back to loading
// that macOS framework through Mocha.sharedRuntime().
const A_LION_SCRIPT = `
var go = function(context) {
  try { AlignTo.go(context); }
  catch(e) {
      if(Mocha.sharedRuntime().loadFrameworkWithName_inDirectory('AlignTo', NSBundle.bundleWithURL(context.plugin.url()).resourceURL().path())) {
          AlignTo.go(context);
      }
  }
}
`

function aLionBundle() {
  return buildSketchPluginBundle(
    {
      name: 'A Lion',
      identifier: 'com.kevingutowski.AlignTo',
      commands: [
        { identifier: 'AlignTo_Main', name: 'A Lion Layers', script: 'script.js', handler: 'go' },
      ],
    },
    new Map([['script.js', A_LION_SCRIPT]]),
  )
}

describe('Sketch native framework loading fails closed (#5785)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it('runs the unmodified A Lion entry into a structured native-framework error without writes', async () => {
    const editor = makeEditor()
    const rect = node('rectangle', 10, 10, 40, 30); rect.name = 'Card'
    editor.change('add rect', d => { d.nodes[rect.id] = rect; d.pages[0].children.push(rect.id) })
    editor.select([rect.id])
    const before = encodeDocumentBinary(editor.authoredDocument)

    await expect(openPlugin(editor, aLionBundle(), { command: 'AlignTo_Main' })).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringMatching(/Native framework loading is not supported.*loadFrameworkWithName_inDirectory\("AlignTo"\)/s),
    })

    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })

  it('fails closed with the framework name on the direct Mocha shim entry', async () => {
    const editor = makeEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const bundle = buildSketchPluginBundle(
      {
        name: 'Direct Framework Load',
        identifier: 'sketch.test.framework-load',
        commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
      },
      new Map([['command.js', `
        function onRun() {
          var runtime = Mocha.sharedRuntime()
          if (!runtime || typeof runtime.loadFrameworkWithName_inDirectory !== 'function') {
            throw new Error('sharedRuntime entry missing')
          }
          runtime.loadFrameworkWithName_inDirectory('AlignTo', 'Contents/Resources')
        }
      `]]),
    )
    await expect(openPlugin(editor, bundle)).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringMatching(/loadFrameworkWithName_inDirectory\("AlignTo"\).*never executed here/s),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('keeps Mocha.sharedRuntime() usable as an inert runtime handle for MOStruct guests', () => {
    // Guests that only use Mocha.sharedRuntime() as a runtime token (for example
    // MOStruct.structureWithName_memberNames_runtime) must keep working; only
    // native framework loading is rejected.
    const ed = makeEditor()
    const bundle = buildSketchPluginBundle(
      {
        name: 'Mocha Runtime Token',
        identifier: 'sketch.test.mocha-token',
        commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }],
      },
      new Map([['command.js', `
        function onRun() {
          var runtime = Mocha.sharedRuntime()
          var struct = MOStruct.structureWithName_memberNames_runtime('objc_super', ['receiver', 'super_class'], runtime)
          console.log(JSON.stringify({ hasRuntime: !!runtime, receiver: struct.receiver === null, members: Object.keys(struct).join(',') }))
        }
      `]]),
    )
    return openPlugin(ed, bundle).then(run => {
      expect(JSON.parse(run.logs[0])).toEqual({ hasRuntime: true, receiver: true, members: 'receiver,super_class' })
      run.close()
    })
  })
})
