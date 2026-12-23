import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuickJSContext, QuickJSRuntime } from 'quickjs-emscripten-core'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin } from './runtime'

const editors: Editor[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const editor of editors.splice(0)) editor.dispose()
})

function editor() {
  const value = new Editor(blank('QuickJS teardown #5366'))
  editors.push(value)
  return value
}

function keptBundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Teardown', id: 'teardown.plugin', api: '1.0.0', main: 'code.js', ui: 'main.html',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: '<p>Teardown</p>',
  }
}

describe('QuickJS runtime teardown (#5366)', () => {
  it('disposes the context and runtime cleanly after pending jobs grow the WASM heap, and allows a follow-up plugin', async () => {
    const contextDispose = vi.spyOn(QuickJSContext.prototype, 'dispose')
    const runtimeDispose = vi.spyOn(QuickJSRuntime.prototype, 'dispose')
    const current = editor()
    // The job allocates inside the pending turn, after quickjs-emscripten has
    // captured its heap view for the context pointer passed to the FFI call.
    const run = await openPlugin(current, keptBundle(`
      Promise.resolve().then(function () {
        var grow = 'x'.repeat(20 * 1024 * 1024)
        if (grow.length !== 20 * 1024 * 1024) throw new Error('allocation failed')
      })
      figma.showUI(__html__)
    `))
    run.close()
    expect(contextDispose).toHaveBeenCalledTimes(1)
    expect(runtimeDispose).toHaveBeenCalledTimes(1)
    expect(contextDispose.mock.results.map(result => result.type)).toEqual(['return'])
    expect(runtimeDispose.mock.results.map(result => result.type)).toEqual(['return'])

    const notices: string[] = []
    const next = await openPlugin(current, keptBundle(`
      figma.notify('next plugin opened')
      figma.showUI(__html__)
    `), { onNotify: message => notices.push(message) })
    expect(next.closed).toBe(false)
    expect(notices).toEqual(['next plugin opened'])
    next.close()
    expect(contextDispose).toHaveBeenCalledTimes(2)
    expect(runtimeDispose).toHaveBeenCalledTimes(2)
    expect(contextDispose.mock.results.map(result => result.type)).toEqual(['return', 'return'])
    expect(runtimeDispose.mock.results.map(result => result.type)).toEqual(['return', 'return'])
  })
})
