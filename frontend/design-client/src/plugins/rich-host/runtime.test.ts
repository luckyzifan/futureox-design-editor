import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuickJSContext, type QuickJSHandle, QuickJSRuntime } from 'quickjs-emscripten-core'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { PluginApiError } from './errors'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin } from './runtime'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  vi.restoreAllMocks()
})
function editor() {
  const value = new Editor(blank('Plugin startup'))
  editors.push(value)
  return value
}

const files = { main: '<p>Main</p>', extra: '<p>Extra</p>' }
/** Keeps its UI open after startup, so only `close` releases its runtime and context. */
function keptPlugin(): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Kept', id: 'kept.plugin', api: '1.0.0', main: 'code.js', ui: { main: 'main.html', extra: 'extra.html' },
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main: 'figma.showUI(__uiFiles__.main)', ui: files.main, uiFiles: files,
  }
}

describe('Plugin startup release', () => {
  it('releases the runtime and context when the session refuses to start', async () => {
    const current = editor()
    const releaseRuntime = vi.spyOn(QuickJSRuntime.prototype, 'dispose')
    const releaseContext = vi.spyOn(QuickJSContext.prototype, 'dispose')
    // The manifest and sources are valid, so the guest runtime already exists.
    const failure = await openPlugin(current, keptPlugin(), {
      parameters: [] as unknown as Record<string, string | boolean>,
    }).then(() => null, (error: unknown) => error)
    expect(failure).toBeInstanceOf(PluginApiError)
    expect(failure).toMatchObject({ code: 'invalid_value' })
    expect(releaseRuntime).toHaveBeenCalledTimes(1)
    expect(releaseContext).toHaveBeenCalledTimes(1)
  })

  const failure = new Error('startup step failed')
  /** The value handles of the failed writes. */
  const failedHandles: QuickJSHandle[] = []
  /** Makes the `nth` global write of the guest context throw while its value handle is alive. */
  function failWrite(nth: number) {
    const setProp = QuickJSContext.prototype.setProp
    return () => {
      let writes = 0
      vi.spyOn(QuickJSContext.prototype, 'setProp').mockImplementation(function (this: QuickJSContext, handle, key, value) {
        if (++writes === nth) { failedHandles.push(value); throw failure }
        setProp.call(this, handle, key, value)
      })
    }
  }
  /** Every step between creating the runtime and starting the first guest turn. */
  const brokenSteps: { step: string; reached: 'runtime' | 'controller'; breakStep: () => void }[] = [
    {
      step: 'the memory limit', reached: 'runtime',
      breakStep: () => { vi.spyOn(QuickJSRuntime.prototype, 'setMemoryLimit').mockImplementation(() => { throw failure }) },
    },
    {
      step: 'the context', reached: 'runtime',
      breakStep: () => { vi.spyOn(QuickJSRuntime.prototype, 'newContext').mockImplementation(() => { throw failure }) },
    },
    {
      step: 'the host bridge', reached: 'controller',
      breakStep: () => { vi.spyOn(QuickJSContext.prototype, 'newFunction').mockImplementation(() => { throw failure }) },
    },
    // The writes hand over a live handle: `__host`, `__html__`, each UI file, then `__uiFiles__`.
    { step: 'the __host write', reached: 'controller', breakStep: failWrite(1) },
    { step: 'the __html__ write', reached: 'controller', breakStep: failWrite(2) },
    { step: 'a UI file write', reached: 'controller', breakStep: failWrite(3) },
    { step: 'the __uiFiles__ write', reached: 'controller', breakStep: failWrite(5) },
  ]

  it.each(brokenSteps)('releases what startup created when it fails at $step', async ({ reached, breakStep }) => {
    const current = editor()
    const version = current.state.version
    const abort = new AbortController()
    const releaseRuntime = vi.spyOn(QuickJSRuntime.prototype, 'dispose')
    const releaseContext = vi.spyOn(QuickJSContext.prototype, 'dispose')
    failedHandles.length = 0
    breakStep()
    // A failed step rejects with its own error, the same way a failed first turn does.
    await expect(openPlugin(current, keptPlugin(), { signal: abort.signal })).rejects.toBe(failure)
    expect(releaseRuntime).toHaveBeenCalledTimes(1)
    if (reached === 'runtime') expect(releaseContext).not.toHaveBeenCalled()
    else expect(releaseContext).toHaveBeenCalledTimes(1)
    for (const handle of failedHandles) expect(handle.alive).toBe(false)
    expect(current.state.version).toBe(version)
    if (reached === 'controller') {
      // Startup had subscribed to the signal. A later abort must not release a second time.
      abort.abort()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(releaseRuntime).toHaveBeenCalledTimes(1)
      expect(releaseContext).toHaveBeenCalledTimes(1)
    }
  })

  it('keeps the runtime and context of a started plugin until it closes', async () => {
    const current = editor()
    const releaseRuntime = vi.spyOn(QuickJSRuntime.prototype, 'dispose')
    const releaseContext = vi.spyOn(QuickJSContext.prototype, 'dispose')
    const run = await openPlugin(current, keptPlugin())
    expect(run.closed).toBe(false)
    expect(releaseRuntime).not.toHaveBeenCalled()
    expect(releaseContext).not.toHaveBeenCalled()
    run.close()
    expect(releaseRuntime).toHaveBeenCalledTimes(1)
    expect(releaseContext).toHaveBeenCalledTimes(1)
  })

  it('completes a one-shot plugin without closePlugin, releases its runtime and fires onClose once', async () => {
    const current = editor()
    const notifications: string[] = []
    const closes: string[] = []
    const releaseRuntime = vi.spyOn(QuickJSRuntime.prototype, 'dispose')
    const releaseContext = vi.spyOn(QuickJSContext.prototype, 'dispose')
    const run = await openPlugin(current, {
      manifest: parsePluginManifest({
        name: 'OneShotNoClose', id: 'oneshot.noclose', api: '1.0.0', main: 'code.js',
        editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
      }),
      main: `
        const rect = figma.createRectangle();
        rect.name = 'FromPlugin';
        figma.notify('QA_NOTIFY_DONE');
      `,
      ui: null,
    }, {
      onNotify: message => notifications.push(message),
      onClose: message => closes.push(message),
    })
    expect(run.closed).toBe(true)
    expect(closes).toEqual([''])
    expect(notifications).toEqual(['QA_NOTIFY_DONE'])
    expect(Object.values(current.state.doc.nodes).some(node => node.name === 'FromPlugin')).toBe(true)
    expect(releaseRuntime).toHaveBeenCalledTimes(1)
    expect(releaseContext).toHaveBeenCalledTimes(1)
    run.close()
    expect(closes).toEqual([''])
    expect(releaseRuntime).toHaveBeenCalledTimes(1)
    expect(releaseContext).toHaveBeenCalledTimes(1)
  })

  it('keeps a plugin with an open UI alive and does not fire onClose for a host stop', async () => {
    const current = editor()
    const closes: string[] = []
    const run = await openPlugin(current, keptPlugin(), { onClose: message => closes.push(message) })
    expect(run.closed).toBe(false)
    expect(closes).toEqual([])
    run.close()
    expect(closes).toEqual([])
    expect(run.closed).toBe(false)
  })
})
