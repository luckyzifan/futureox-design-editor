import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

async function launch(source: string) {
  const doc = blank('Locked membership')
  const open = node('rectangle')
  const locked = { ...node('rectangle'), locked: true }
  for (const layer of [open, locked]) doc.nodes[layer.id] = layer
  doc.pages[0].children.push(open.id, locked.id)
  const editor = new Editor(doc)
  editor.select([open.id, locked.id])
  const bundle = await pluginBundleFromZip(zipSync({
    'manifest.json': strToU8(JSON.stringify({ name: 'Lock membership regression', id: 'lock-membership', api: '1.0.0', main: 'code.js', editorType: ['figma'] })),
    'code.js': strToU8(source),
  }))
  const reports: unknown[] = []
  const before = editor.authoredDocument
  try {
    const run = await openPlugin(editor, bundle, { onNotify: message => reports.push(JSON.parse(message)) })
    run.close()
    return { reports, unchanged: editor.authoredDocument === before, canUndo: editor.canUndo }
  } finally {
    editor.dispose()
  }
}

it('exposes locked on both live scene nodes without exposing it on pages', async () => {
  const out = await launch(`
    const nodes = figma.currentPage.selection
    figma.notify(JSON.stringify({
      nodes: nodes.map(n => ['locked' in n, n.locked]),
      page: 'locked' in figma.currentPage,
      unknown: 'notALocalNodeProperty' in nodes[0],
    }))
    figma.closePlugin()
  `)
  expect(out).toEqual({ reports: [{ nodes: [[true, false], [true, true]], page: false, unknown: false }], unchanged: true, canUndo: false })
})

it('does not advertise locked on a removed node', async () => {
  const out = await launch(`
    const n = figma.currentPage.selection[0]
    const before = 'locked' in n
    n.remove()
    figma.notify(JSON.stringify([before, 'locked' in n]))
    figma.closePlugin()
  `)
  expect(out.reports).toEqual([[true, false]])
  expect(out.canUndo).toBe(true)
})

it('continues rejecting an actual write to a locked node', async () => {
  await expect(launch(`
    const n = figma.currentPage.selection[1]
    n.name = 'Must not rename'
    figma.closePlugin()
  `)).rejects.toMatchObject({ code: 'locked_node' })
})
