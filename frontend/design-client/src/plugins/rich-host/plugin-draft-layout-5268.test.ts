import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as picking from '../../kernel/picking'
import { Editor } from '../../engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const editor of editors.splice(0)) editor.dispose()
})

function layoutHeavyDocument(name = 'Italia-like plugin draft'): DesignDocument {
  const doc = blank(name)
  const page = doc.pages[0]
  for (let index = 0; index < 60; index++) {
    const item = index % 3 === 0
      ? (() => {
          const text = node('text', index * 10, index * 4, 120, 24)
          text.text = `Typography ${index}`
          text.textStyle = defaultTextStyle()
          return text
        })()
      : index % 3 === 1
        ? (() => {
            const frame = node('frame', index * 10, index * 4, 200, 80)
            frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 4, padding: [4, 4, 4, 4] }
            frame.sizing = { ...defaultSizing(), height: 'hug' }
            return frame
          })()
        : node('rectangle', index * 10, index * 4, 24, 24)
    doc.nodes[item.id] = item
    page.children.push(item.id)
  }
  return doc
}

function pluginBundle(name: string, main: string, ui: string | null = null): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `${name}.plugin`,
      api: '1.0.0',
      main: 'code.js',
      ...(ui ? { ui: 'ui.html' } : {}),
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui,
  }
}

describe('plugin draft layout and large-document mutations (#5268, #5269, #5271)', () => {
  it('keeps structural page reads lazy and resolves draft layout incrementally', async () => {
    const editor = new Editor(layoutHeavyDocument())
    editors.push(editor)
    const layout = vi.spyOn(picking, 'kernelLayout')
    const run = await openPlugin(editor, pluginBundle('Conditional Draft', `
      const page = figma.currentPage
      const created = []
      for (let index = 0; index < 5; index++) {
        const rect = figma.createRectangle()
        rect.name = 'Draft ' + index
        rect.x = index * 150
        rect.fills = [{ type: 'SOLID', color: { r: 1, g: 0.5, b: 0 } }]
        page.appendChild(rect)
        created.push(rect)
        figma.currentPage.selection = created
      }
      figma.viewport.scrollAndZoomIntoView(created)
      figma.closePlugin('draft-done')
    `))
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('draft-done')
    expect(Object.values(editor.authoredDocument.nodes).filter(node => node.name.startsWith('Draft '))).toHaveLength(5)
    expect(layout.mock.calls.length).toBeGreaterThan(0)
    // Each draft layout must be incremental against a previous document
    // instead of re-serialising the entire document on every read.
    expect(layout.mock.calls.every(call => call[1] !== undefined)).toBe(true)
    expect(layout.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('sees queued page moves and selection structurally before derived layout runs', async () => {
    const editor = new Editor(layoutHeavyDocument('Structural reads'))
    editors.push(editor)
    const run = await openPlugin(editor, pluginBundle('Structural Probe', `
      const page = figma.currentPage
      const first = figma.createRectangle()
      first.name = 'Structural A'
      page.appendChild(first)
      const second = figma.createRectangle()
      second.name = 'Structural B'
      page.appendChild(second)
      figma.currentPage.selection = [second]
      const names = figma.currentPage.children.map(node => node.name)
      const selected = figma.currentPage.selection.map(node => node.name)
      figma.notify(JSON.stringify({ names, selected }))
      figma.closePlugin('structural-ok')
    `))
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('structural-ok')
    const reported = run.notifications.map(message => JSON.parse(message) as { names: string[]; selected: string[] })
      .find(item => Array.isArray(item.names))
    expect(reported?.names).toContain('Structural A')
    expect(reported?.names).toContain('Structural B')
    expect(reported?.selected).toEqual(['Structural B'])
    const names = Object.values(editor.authoredDocument.nodes).map(node => node.name)
    expect(names).toContain('Structural A')
    expect(names).toContain('Structural B')
  })

  it('surfaces a committed UI-triggered mutation and close result through the plugin controller', async () => {
    const editor = new Editor(layoutHeavyDocument('UI draft mutation'))
    editors.push(editor)
    const run = await openPlugin(editor, pluginBundle('Bar Chart Draft', `
      figma.showUI(__html__, { width: 300, height: 220 })
      figma.ui.onmessage = async values => {
        const frame = figma.createFrame()
        frame.name = 'Draft Bar Chart'
        for (let index = 0; index < values.length; index++) {
          const bar = figma.createRectangle()
          bar.name = 'Draft Bar ' + index
          bar.resize(20, Math.max(1, values[index]))
          frame.appendChild(bar)
        }
        figma.closePlugin('draft-chart-created')
      }
    `, '<p>Bar Chart</p>'))
    try {
      expect(run.ui?.html).toBe('<p>Bar Chart</p>')
      await run.deliver([2, 4, 6])
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('draft-chart-created')
      expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'Draft Bar Chart')).toBe(true)
      expect(Object.values(editor.authoredDocument.nodes).filter(node => node.kind === 'rectangle' && node.name.startsWith('Draft Bar '))).toHaveLength(3)
    } finally {
      run.close()
    }
  })

  it('#5281 Labeled rectangles command run, Create message, and UI Close stay incremental on a layout-heavy document', async () => {
    const editor = new Editor(layoutHeavyDocument('Labeled rectangles draft'))
    editors.push(editor)
    const pluginRoot = resolve(process.cwd(), 'plugins/labeled-rectangles')
    const manifest = parsePluginManifest(JSON.parse(readFileSync(resolve(pluginRoot, 'manifest.json'), 'utf8')))
    const bundle: PluginBundle = {
      manifest,
      main: readFileSync(resolve(pluginRoot, 'code.js'), 'utf8'),
      ui: readFileSync(resolve(pluginRoot, 'ui.html'), 'utf8'),
    }
    const layout = vi.spyOn(picking, 'kernelLayout')
    const initialRectangles = Object.values(editor.authoredDocument.nodes).filter(node => node.kind === 'rectangle').length
    const run = await openPlugin(editor, bundle, { command: 'run' })
    try {
      expect(Object.values(editor.authoredDocument.nodes).filter(node => node.kind === 'rectangle')).toHaveLength(initialRectangles + 3)
      await run.deliver({ type: 'create', label: 'Note', count: 3 })
      expect(Object.values(editor.authoredDocument.nodes).filter(node => node.kind === 'rectangle')).toHaveLength(initialRectangles + 6)
      expect(run.notifications).toContain('Created 3 labels')
      await run.deliver({ type: 'cancel' })
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('Closed')
      expect(layout.mock.calls.length).toBeGreaterThan(0)
      expect(layout.mock.calls.every(call => call[1] !== undefined)).toBe(true)
    } finally {
      run.close()
    }
  })

  it('#5283 Sort It command run sorts selected layers and closes cleanly on a layout-heavy document', async () => {
    const doc = layoutHeavyDocument('Sort It draft')
    const ids = doc.pages[0].children.slice(0, 3)
    doc.nodes[ids[0]].name = 'Layer 3'
    doc.nodes[ids[1]].name = 'Layer 1'
    doc.nodes[ids[2]].name = 'Layer 2'
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select(ids)
    const sortRoot = resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/community/figma-sort-it')
    const manifest = parsePluginManifest(JSON.parse(readFileSync(resolve(sortRoot, 'manifest.json'), 'utf8')))
    const bundle: PluginBundle = {
      manifest,
      main: readFileSync(resolve(sortRoot, 'code.ts'), 'utf8'),
      ui: null,
    }
    const layout = vi.spyOn(picking, 'kernelLayout')
    const run = await openPlugin(editor, bundle, { command: 'asc' })
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('Successfully sorted!')
      expect(editor.authoredDocument.pages[0].children.slice(0, 3).map(id => editor.authoredDocument.nodes[id].name))
        .toEqual(['Layer 3', 'Layer 2', 'Layer 1'])
      expect(layout.mock.calls.every(call => call[1] !== undefined)).toBe(true)
    } finally {
      run.close()
    }
  })
})
