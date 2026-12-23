import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, pluginBundleFromFiles, type PluginBundle, type PluginFile } from './index'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/community/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function fixtureFiles(directory: string, names: readonly string[]): PluginFile[] {
  return names.map(name => {
    const path = join(fixtureRoot, directory, name)
    const text = readFileSync(path, 'utf8')
    return { name, size: Buffer.byteLength(text), text: async () => text }
  })
}

function pluginBundle(id: string, main: string, ui: string | null = '<p>panel</p>'): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: `Cache ${id}`,
      id: `local.test.cache.${id}`,
      api: '1.0.0',
      main: 'code.js',
      ...(ui === null ? {} : { ui: 'ui.html' }),
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui,
  }
}

function addPage(editor: Editor, name: string) {
  const page = { ...blank(name).pages[0], name }
  editor.change('Create page', draft => { draft.pages.push(page) })
  return page
}

describe('plugin document cache invalidation (#5425)', () => {
  it('reuses an externally created Components page when the Component Page UI submits', async () => {
    const doc = blank('External Components page')
    doc.pages[0].name = 'Page 1'
    const card = node('rectangle', 0, 0, 120, 48)
    card.name = 'CardBtn'
    doc.nodes[card.id] = card
    doc.pages[0].children.push(card.id)
    const editor = makeEditor(doc)
    editor.set({ selection: [card.id] })

    const bundle = await pluginBundleFromFiles(fixtureFiles('component-to-page', ['manifest.json', 'code.js', 'ui.html']))
    const run = await openPlugin(editor, bundle, { command: 'create' })
    try {
      expect(run.ui?.html).toContain('Component name')
      const externalPage = addPage(editor, 'Components')
      await run.deliver({ name: 'CardBtn', multipleComponents: false })

      const pages = editor.authoredDocument.pages
      expect(pages.filter(page => page.name === 'Components')).toHaveLength(1)
      expect(pages.find(page => page.name === 'Components')?.id).toBe(externalPage.id)
      const componentsOnExternalPage = pages.find(page => page.id === externalPage.id)!.children
        .map(id => editor.authoredDocument.nodes[id])
        .filter(node => node.component)
      expect(componentsOnExternalPage).toHaveLength(1)
      expect(componentsOnExternalPage[0].name).toBe('CardBtn')
    } finally {
      run.close()
    }
  })

  it('refreshes cached page and child summaries before a UI message and documentchange event', async () => {
    const doc = blank('External document edits')
    doc.pages[0].name = 'Page 1'
    const frame = node('frame', 0, 0, 200, 120)
    frame.name = 'Frame'
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    const editor = makeEditor(doc)
    const bundle = pluginBundle('summary', `
      const frame = figma.root.findOne(function (item) { return item.name === 'Frame' })
      figma.root.children.map(function (page) { return page.name })
      frame.children.map(function (child) { return child.name })
      frame.type
      frame.visible
      figma.on('documentchange', function () {
        figma.notify('event:' + JSON.stringify({
          pages: figma.root.children.map(function (page) { return page.name }),
          children: frame.children.map(function (child) { return child.name }),
        }))
      })
      figma.ui.onmessage = function () {
        figma.notify('message:' + JSON.stringify({
          pages: figma.root.children.map(function (page) { return page.name }),
          children: frame.children.map(function (child) { return child.name }),
        }))
      }
      figma.showUI(__html__, { width: 200, height: 80 })
    `)
    const run = await openPlugin(editor, bundle)
    try {
      addPage(editor, 'Components')
      const first = node('rectangle', 0, 0, 20, 20)
      first.name = 'Added A'
      editor.change('External add A', draft => {
        draft.nodes[first.id] = first
        draft.nodes[frame.id].children.push(first.id)
      })
      await run.deliver('read')
      expect(JSON.parse(run.notifications.find(message => message.startsWith('message:'))!.slice('message:'.length))).toEqual({
        pages: ['Page 1', 'Components'],
        children: ['Added A'],
      })

      const second = node('rectangle', 30, 0, 20, 20)
      second.name = 'Added B'
      editor.change('External add B', draft => {
        draft.nodes[second.id] = second
        draft.nodes[frame.id].children.push(second.id)
      })
      run.emit('documentchange')
      expect(JSON.parse(run.notifications.find(message => message.startsWith('event:'))!.slice('event:'.length))).toEqual({
        pages: ['Page 1', 'Components'],
        children: ['Added A', 'Added B'],
      })
    } finally {
      run.close()
    }
  })

  it('refreshes cached document state before a plugin timer callback after an external edit', async () => {
    const doc = blank('Timer external edit')
    doc.pages[0].name = 'Page 1'
    const rect = node('rectangle', 0, 0, 20, 20)
    rect.name = 'Existing'
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = makeEditor(doc)
    const observed: string[] = []
    const bundle = pluginBundle('timer', `
      figma.root.children.map(function (page) { return page.name })
      figma.currentPage.children.map(function (child) { return child.name })
      figma.showUI(__html__, { width: 200, height: 80 })
      figma.ui.onmessage = function () {
        setTimeout(function () {
          figma.notify('timer:' + JSON.stringify({
            pages: figma.root.children.map(function (page) { return page.name }),
            children: figma.currentPage.children.map(function (child) { return child.name }),
          }))
          figma.closePlugin('timer-done')
        }, 30)
      }
    `)
    const run = await openPlugin(editor, bundle, {
      onNotify: message => { if (message.startsWith('timer:')) observed.push(message.slice('timer:'.length)) },
    })
    try {
      const pending = run.deliver('start')
      addPage(editor, 'Components')
      const added = node('rectangle', 0, 0, 20, 20)
      added.name = 'Added During Timer'
      editor.change('External timer edit', draft => {
        draft.nodes[added.id] = added
        draft.pages[0].children.push(added.id)
      })
      await pending
      expect(observed).toEqual([JSON.stringify({
        pages: ['Page 1', 'Components'],
        children: ['Existing', 'Added During Timer'],
      })])
    } finally {
      run.close()
    }
  })
})
