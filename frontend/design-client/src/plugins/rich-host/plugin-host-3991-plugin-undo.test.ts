import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { memoryPluginStorage } from './client-storage'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin } from './runtime'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor() {
  const value = new Editor(blank('Plugin undo'))
  editors.push(value)
  return value
}
function bundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name, id: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.plugin`, api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}
function names(editor: Editor) {
  return Object.values(editor.state.doc.nodes).map(node => node.name)
}

describe('plugin turn undo grouping (#3991)', () => {
  it('undoes layout-kit-style grouped, ungrouped, component, instance, image and frame edits in one step', async () => {
    const current = makeEditor()
    const root = new URL('../../../plugins/layout-kit/', import.meta.url)
    const before = current.authoredDocument
    const baselinePage = current.state.page
    const baselineSelection = [...current.state.selection]
    const run = await openPlugin(current, {
      manifest: parsePluginManifest(JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'))),
      main: readFileSync(new URL('code.js', root), 'utf8'),
      ui: readFileSync(new URL('ui.html', root), 'utf8'),
    }, { storage: memoryPluginStorage() })
    try {
      expect(run.closed).toBe(false)
      expect(run.ui?.visible).toBe(true)
      expect(names(current)).toEqual(expect.arrayContaining(['Board', 'Chip', 'Chip instance', 'Swatch']))
      expect(names(current)).not.toContain('Pair')
      expect(current.state.version).toBeGreaterThan(0)

      current.undo()
      expect(current.authoredDocument).toEqual(before)
      expect(Object.keys(current.state.doc.nodes)).toHaveLength(0)
      expect(current.state.page).toBe(baselinePage)
      expect(current.state.selection).toEqual(baselineSelection)
      expect(current.canUndo).toBe(false)

      await run.deliver({ type: 'close' })
      expect(run.closeMessage).toBe('layout-kit')
    } finally { run.close() }
  })

  it('splits a run into separate undo entries at figma.commitUndo(), even when its queue is empty', async () => {
    const current = makeEditor()
    const before = current.authoredDocument
    const run = await openPlugin(current, bundle('Split undo', `
      ;(async () => {
        const first = figma.createRectangle()
        first.name = 'First'
        figma.commitUndo()
        const second = figma.createRectangle()
        second.name = 'Second'
        figma.closePlugin()
      })()
    `))
    try {
      expect(names(current)).toEqual(expect.arrayContaining(['First', 'Second']))
      current.undo()
      expect(names(current)).toContain('First')
      expect(names(current)).not.toContain('Second')
      expect(current.canUndo).toBe(true)
      current.undo()
      expect(current.authoredDocument).toEqual(before)
      expect(current.canUndo).toBe(false)
    } finally { run.close() }

    const emptyQueue = makeEditor()
    const emptyBefore = emptyQueue.authoredDocument
    const emptyRun = await openPlugin(emptyQueue, bundle('Empty queue commit', `
      ;(async () => {
        const first = figma.createRectangle()
        first.name = 'Before empty commit'
        // Internal flush commits the first rectangle in the current group without closing it.
        figma.createComponent()
        // No queued edits, but commitUndo still closes the open group.
        figma.commitUndo()
        const second = figma.createRectangle()
        second.name = 'After empty commit'
        figma.closePlugin()
      })()
    `))
    try {
      expect(names(emptyQueue)).toEqual(expect.arrayContaining(['Before empty commit', 'After empty commit']))
      emptyQueue.undo()
      expect(names(emptyQueue)).not.toContain('After empty commit')
      expect(names(emptyQueue)).toContain('Before empty commit')
      expect(Object.values(emptyQueue.state.doc.nodes).some(node => node.kind === 'frame' && node.component)).toBe(true)
      expect(emptyQueue.canUndo).toBe(true)
      emptyQueue.undo()
      expect(emptyQueue.authoredDocument).toEqual(emptyBefore)
      expect(emptyQueue.canUndo).toBe(false)
    } finally { emptyRun.close() }
  })
})
