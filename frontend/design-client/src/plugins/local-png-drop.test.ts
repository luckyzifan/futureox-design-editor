import { expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import { openPlugin, parsePluginManifest } from './rich-host'
import { PLUGIN_LIMITS } from './rich-host/limits'
import { bindLocalPngDrop, offerLocalPngDrop } from './local-png-drop'

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42])
function testFile(overrides: Partial<File> = {}) {
  let reads = 0
  const file = { name: 'picture.png', type: 'image/png', size: png.length,
    arrayBuffer: async () => { reads++; return png.slice().buffer }, ...overrides } as File
  return { file, reads: () => reads }
}
const manifest = parsePluginManifest({ name:'Local PNG',id:'test.local-png',main:'main.js',api:'1.0.0',editorType:['figma'] })

it.each(['false', 'true', 'undefined'])('passes only gesture bytes, preserving the default drop rule for %s', async returned => {
  const editor = new Editor(blank('PNG drop'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `
    function handle(event) {
      if(event.x!==5 || event.absoluteY!==-12 || event.node.id!==figma.currentPage.id || event.items.length)
        throw new Error('wrong event')
      const [file] = event.files
      if (file.name!=='picture.png' || file.type!=='image/png' || 'path' in file) throw new Error('wrong file')
      file.getBytesAsync().then(bytes=>figma.notify([...bytes].join(',')))
      figma.off('drop',handle)
      return ${returned}
    }
    figma.on('drop',handle)
  ` })
  const errors: unknown[] = []
  const stop = bindLocalPngDrop(editor, plugin, error => errors.push(error))
  const { file, reads } = testFile()
  try {
    expect(await offerLocalPngDrop(editor, [file], { x:5,y:-12 }, () => true)).toBe(returned === 'false')
    expect(plugin.notifications).toEqual([Array.from(png).join(',')])
    expect(errors).toEqual([])
    expect(offerLocalPngDrop(editor, [file], { x:5,y:-12 }, () => true)).toBeUndefined()
    expect(reads()).toBe(1)
  } finally { stop(); plugin.close(); editor.dispose() }
})

it('preserves the normal import path for out-of-scope and stale drops', async () => {
  const editor = new Editor(blank('PNG limit'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `figma.on('drop',()=>{ figma.createEllipse(); return false })` })
  const before = editor.authoredDocument
  const stop = bindLocalPngDrop(editor, plugin, error => { throw error })
  const point = { x:0,y:0 }
  try {
    for (const overrides of [{size: PLUGIN_LIMITS.imageBytes+1}, {type:'image/jpeg'}, {size:0}]) {
      const { file, reads } = testFile(overrides)
      expect(offerLocalPngDrop(editor, [file], point, () => true)).toBeUndefined()
      expect(reads()).toBe(0)
    }
    const { file } = testFile()
    expect(offerLocalPngDrop(editor, [file,file], point, () => true)).toBeUndefined()
    const turn = offerLocalPngDrop(editor, [file], point, () => true)
    expect(offerLocalPngDrop(editor, [file], point, () => true)).toBeUndefined()
    stop()
    expect(await turn).toBe(false)
    expect(editor.authoredDocument).toEqual(before)
  } finally { stop(); plugin.close(); editor.dispose() }
})
