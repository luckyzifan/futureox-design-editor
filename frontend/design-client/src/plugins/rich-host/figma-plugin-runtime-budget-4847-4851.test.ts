import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { PLUGIN_LIMITS, openPlugin, parsePluginManifest, pluginBundleFromFiles, resolvePluginHostLimits, type PluginBundle, type PluginFile } from './index'

const editors: Editor[] = []
const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/community/', import.meta.url))

afterEach(() => {
  vi.restoreAllMocks()
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc = blank('Plugin runtime budget')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeBundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Runtime budget probe', id: 'local.test.runtime-budget', api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

function fixtureFiles(directory: string, names: readonly string[]): PluginFile[] {
  return names.map(name => {
    const text = readFileSync(join(fixtureRoot, directory, name), 'utf8')
    return { name, size: Buffer.byteLength(text), text: async () => text }
  })
}

/** Make every host call perform deterministic host-side work without changing
 * the guest's JS execution slice. */
function slowHostCalls(milliseconds: number) {
  const descriptor = Object.getOwnPropertyDescriptor(Editor.prototype, 'sessionGeneration')
  const original = descriptor?.get
  if (!original) throw new Error('Editor.sessionGeneration getter is missing')
  let calls = 0
  vi.spyOn(Editor.prototype, 'sessionGeneration', 'get').mockImplementation(function (this: Editor) {
    calls += 1
    const started = performance.now()
    while (performance.now() - started < milliseconds) {}
    return original.call(this)
  })
  return { calls: () => calls }
}

function componentNode(x: number, y: number, name: string) {
  const value = node('frame', x, y, 100, 100)
  value.name = name
  value.component = { variants: {}, properties: {} }
  return value
}

describe('Figma plugin runtime cooperative budget (#4847, #4851)', () => {
  it('narrows the host-owned runtime budget and never widens past the defaults', () => {
    expect(resolvePluginHostLimits()).toMatchObject({
      runtimeMs: PLUGIN_LIMITS.runtimeMs,
      runtimeMaxMs: PLUGIN_LIMITS.runtimeMaxMs,
    })
    const narrowed = resolvePluginHostLimits({ runtimeMs: 250, runtimeMaxMs: 300 })
    expect(narrowed).toMatchObject({ runtimeMs: 250, runtimeMaxMs: 300 })
    const boundedByMax = resolvePluginHostLimits({ runtimeMs: 900, runtimeMaxMs: 300 })
    expect(boundedByMax).toMatchObject({ runtimeMs: 300, runtimeMaxMs: 300 })
    const widened = resolvePluginHostLimits({ runtimeMs: 10_000_000, runtimeMaxMs: 10_000_000 })
    expect(widened).toMatchObject({
      runtimeMs: PLUGIN_LIMITS.runtimeMs,
      runtimeMaxMs: PLUGIN_LIMITS.runtimeMaxMs,
    })
  })

  it('#4847 reattaches a same-name frame after long property overrides under a narrowed slice budget', async () => {
    const doc = blank('Reattach long override budget')
    doc.schemaVersion = 38
    const master = componentNode(0, 0, 'Base')
    const frame = node('frame', 200, 0, 100, 100)
    frame.name = 'Base'
    for (let index = 0; index < 10; index++) {
      const child = node('rectangle', (index % 5) * 10, Math.floor(index / 5) * 10, 8, 8)
      child.name = `Child ${index}`
      doc.nodes[child.id] = child
      master.children.push(child.id)
      const clone = node('rectangle', child.transform[4], child.transform[5], 8, 8)
      clone.name = child.name
      doc.nodes[clone.id] = clone
      frame.children.push(clone.id)
    }
    doc.nodes[master.id] = master
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(master.id, frame.id)
    const editor = makeEditor(doc)
    editor.select([frame.id])
    const slow = slowHostCalls(10)
    const bundle = await pluginBundleFromFiles(fixtureFiles('reattach-instance', ['manifest.json', 'code.js']))
    const run = await openPlugin(editor, bundle, { limits: { runtimeMs: 1000 } })
    try {
      expect(slow.calls()).toBeGreaterThan(100)
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('1 processed, 0 skipped')
      expect(editor.authoredDocument.nodes[frame.id]).toBeUndefined()
      const instances = Object.values(editor.authoredDocument.nodes).filter(item => item.instance)
      expect(instances).toHaveLength(1)
      expect(instances[0].name).toBe('Base')
      expect(instances[0].instance?.componentId).toBe(master.id)
      expect(instances[0].children).toHaveLength(10)
      expect(editor.canUndo).toBe(true)
    } finally { run.close() }
  }, 60000)

  it('#4851 collects stray components across long moves under a narrowed slice budget', async () => {
    const doc = blank('Component Page long collect budget')
    doc.pages[0].name = 'Symbols'
    for (let index = 0; index < 10; index++) {
      const direct = componentNode(index * 30, 0, `Direct ${index}`)
      doc.nodes[direct.id] = direct
      doc.pages[0].children.push(direct.id)
    }
    const strayIds: string[] = []
    for (let frameIndex = 0; frameIndex < 4; frameIndex++) {
      const frame = node('frame', frameIndex * 40, 200, 32, 32)
      for (let childIndex = 0; childIndex < 2; childIndex++) {
        const stray = componentNode(childIndex * 12, 0, `Stray ${frameIndex}-${childIndex}`)
        doc.nodes[stray.id] = stray
        frame.children.push(stray.id)
        strayIds.push(stray.id)
      }
      doc.nodes[frame.id] = frame
      doc.pages[0].children.push(frame.id)
    }
    const editor = makeEditor(doc)
    // Coalesced plugin moves make far fewer host calls than the pre-fix
    // per-child path, so use a longer synthetic host step to keep the total
    // host work above the 1000ms guest slice this regression exercises.
    const hostStepMs = 3, runtimeMs = 1000
    const slow = slowHostCalls(hostStepMs)
    const bundle = await pluginBundleFromFiles(fixtureFiles('component-to-page', ['manifest.json', 'code.js', 'ui.html']))
    const run = await openPlugin(editor, bundle, { command: 'collect', limits: { runtimeMs } })
    try {
      expect(slow.calls() * hostStepMs).toBeGreaterThan(runtimeMs)
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('Successfully moved 8 components.')
      for (const id of strayIds) {
        expect(editor.authoredDocument.nodes[id]?.component).toBeDefined()
        expect(editor.authoredDocument.nodes[id]?.instance).toBeUndefined()
      }
      expect(editor.authoredDocument.pages[0].children.filter(id => strayIds.includes(id))).toHaveLength(8)
      const instances = Object.values(editor.authoredDocument.nodes).filter(item => item.instance)
      expect(instances).toHaveLength(8)
      expect(editor.canUndo).toBe(true)
    } finally { run.close() }
  }, 60000)

  it('#4900 creates all Sierpinski ellipses in one synchronous host-progressing turn', async () => {
    const editor = makeEditor()
    const slow = slowHostCalls(1)
    const run = await openPlugin(editor, makeBundle(`
      for (let index = 0; index < 485; index++) {
        const ellipse = figma.createEllipse()
        ellipse.x = (index % 20) * 5
        ellipse.y = Math.floor(index / 20) * 5
        ellipse.resizeWithoutConstraints(4, 4)
        ellipse.fills = [{ type: 'SOLID', color: { r: 1, g: 0.4, b: 0.2 } }]
        figma.currentPage.appendChild(ellipse)
      }
      figma.closePlugin('485 ellipses')
    `), { limits: { runtimeMs: 300 } })
    try {
      expect(slow.calls()).toBeGreaterThan(485)
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('485 ellipses')
      expect(Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'ellipse')).toHaveLength(485)
      expect(editor.canUndo).toBe(true)
    } finally { run.close() }
  }, 60000)

  it('completes long async plugin work beyond a slice budget while keeping timer limits bounded', async () => {
    const editor = makeEditor()
    const started = performance.now()
    const run = await openPlugin(editor, makeBundle(`
      ;(async () => {
        for (let index = 0; index < 8; index++) {
          await new Promise(resolve => setTimeout(resolve, 100))
          figma.createRectangle().name = 'step-' + index
        }
        figma.closePlugin('done')
      })()
    `), { limits: { runtimeMs: 500 } })
    try {
      expect(performance.now() - started).toBeGreaterThan(500)
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('done')
      expect(Object.values(editor.authoredDocument.nodes).filter(item => item.name.startsWith('step-'))).toHaveLength(8)
    } finally { run.close() }
  }, 15000)

  it('still fails closed and atomically on a non-progressing guest CPU loop', async () => {
    const editor = makeEditor()
    const failure = await openPlugin(editor, makeBundle(`
      figma.createRectangle().name = 'Uncommitted'
      while (true) {}
    `), { limits: { runtimeMs: 120 } }).then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'plugin_limit', message: 'Plugin exceeded 120ms' })
    expect(Object.keys(editor.authoredDocument.nodes)).toHaveLength(0)
    expect(editor.canUndo).toBe(false)
  }, 10000)

  it('stops a host-progress loop at the host-owned per-turn ceiling and rolls back its queue', async () => {
    const editor = makeEditor()
    const failure = await openPlugin(editor, makeBundle(`
      ;(async () => {
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 20))
          figma.createRectangle().name = 'Progress'
        }
      })()
    `), { limits: { runtimeMs: 500, runtimeMaxMs: 800 } }).then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'plugin_limit', message: 'Plugin exceeded the 800ms maximum runtime' })
    expect(Object.keys(editor.authoredDocument.nodes)).toHaveLength(0)
    expect(editor.canUndo).toBe(false)
  }, 15000)

  it('interrupts a running guest promptly when the host aborts the launch', async () => {
    const editor = makeEditor()
    const abort = new AbortController()
    let notifications = 0
    const failure = await openPlugin(editor, makeBundle(`
      while (true) { figma.notify('tick') }
    `), {
      signal: abort.signal,
      onNotify: () => {
        notifications += 1
        if (notifications === 3) abort.abort()
      },
    }).then(() => null, (error: unknown) => error)
    expect(failure).toMatchObject({ name: 'AbortError' })
    expect(notifications).toBeGreaterThanOrEqual(3)
  }, 10000)
})
