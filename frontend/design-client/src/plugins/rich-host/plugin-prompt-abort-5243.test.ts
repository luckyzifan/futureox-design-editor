import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin } from './runtime'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor() {
  const editor = new Editor(blank('Plugin prompt abort'))
  editors.push(editor)
  return editor
}

describe('Plugin prompt abort fail-closed (#5243)', () => {
  it('rejects a suspended prompt run when the host aborts without waiting for the prompt handler', async () => {
    const editor = makeEditor()
    const before = editor.authoredDocument
    const abort = new AbortController()
    let requested = false
    let markRequested: () => void = () => {}
    const waiting = new Promise<void>(resolve => { markRequested = resolve })
    const bundle = buildSketchPluginBundle(
      {
        name: 'Abort Prompt', identifier: 'sketch.abort.prompt.5243',
        commands: [{ identifier: 'ask', name: 'Ask', script: 'ask.js', handler: 'onRun' }],
      },
      new Map([['ask.js', `
        const UI = require('sketch/ui')
        function onRun() {
          UI.getInputFromUser('Unanswered prompt', { initialValue: 'x' }, function () {
            const sketch = require('sketch')
            new sketch.ShapePath({ parent: sketch.getSelectedDocument().selectedPage, name: 'should-not-exist', frame: { x: 0, y: 0, width: 10, height: 10 } })
          })
        }
      `]]),
    )
    const pending = openPlugin(editor, bundle, {
      signal: abort.signal,
      onPromptInput: () => {
        requested = true
        markRequested()
        return new Promise(() => {})
      },
    })
    await waiting
    expect(requested).toBe(true)
    abort.abort()
    const error = await pending.then(() => null, (cause: unknown) => cause)
    expect(error).toBeTruthy()
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  })
})
