import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

it('exposes clipsContent membership only on supported frame-like snapshots, including false values', async () => {
  const document = blank('Clip membership')
  const on = node('frame', 10, 12, 50, 42)
  const off = node('frame', 75, 12, 38, 43)
  const rectangle = node('rectangle', 12, 20, 13, 16)
  const group = node('group', 15, 14, 12, 13)
  on.clip = true
  off.clip = false
  for (const layer of [on, off, rectangle, group]) document.nodes[layer.id] = layer
  document.pages[0].children = [on.id, off.id, rectangle.id, group.id]
  const editor = new Editor(document)
  const manifest = parsePluginManifest({ name: 'Clip membership', id: 'qa.clip.membership', api: '1.0.0',
    main: 'code.js', editorType: ['figma'] })
  try {
    const run = await openPlugin(editor, { manifest, ui: null, main: `
      const component = figma.createComponent()
      const instance = component.createInstance()
      const check = n => ['clipsContent' in n, typeof n.clipsContent === 'boolean' ? n.clipsContent : null]
      const cases = ${JSON.stringify([on.id, off.id, rectangle.id, group.id])}.map(id => check(figma.getNodeById(id)))
      cases.push([('clipsContent' in component), ('clipsContent' in instance), ('clipsContent' in figma.currentPage)])
      console.log(JSON.stringify(cases))
      figma.closePlugin()
    ` })
    try {
      expect(JSON.parse(run.logs[0]!)).toEqual([[true, true], [true, false], [false, false], [false, false], [true, true, false]])
    } finally { run.close() }
  } finally { editor.dispose() }
})
