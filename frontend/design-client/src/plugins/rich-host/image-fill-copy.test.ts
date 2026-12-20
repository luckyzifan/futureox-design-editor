const original = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGOUqbs0gYGBgQEADCAB/ntIW3sAAAAASUVORK5CYII='
const replacement = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGMMP6v9nIGBgQEADeoCOGBafzcAAAAASUVORK5CYII='

import { expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { Editor } from '../../engine'
import { blank, defaultImageAdjust, node, paint } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromZip } from './index'

const src = 'data:image/png;base64,' + original
const next = 'data:image/png;base64,' + replacement
const cropA = [0.75, 0.1, -0.05, 0.65, 0.21, 0.33] as const
const cropB = [0.85, 0, 0, 0.78, 0.05, 0.1] as const

const baseline = () => {
  const doc = blank('Image fill roundtrip')
  doc.schemaVersion = 14
  const target = node('rectangle', 2, 3, 20, 15)
  target.fills = [
    { ...paint('#ffffff', 'image'), image: src, fit: 'stretch', blend: 'plus-lighter', transform: [...cropA], adjust: { ...defaultImageAdjust(), exposure: .30 } },
    { ...paint('#ffffff', 'image'), image: src, fit: 'cover', transform: [...cropB], adjust: { ...defaultImageAdjust(), contrast: .20 } },
  ]
  doc.nodes[target.id] = target
  doc.pages[0].children.push(target.id)
  const secondary = node('rectangle', 28, 3, 20, 15)
  doc.nodes[secondary.id] = secondary
  doc.pages[0].children.push(secondary.id)
  const editor = new Editor(doc)
  editor.select([target.id,secondary.id])
  return { editor, target, secondary }
}
async function run(editor: Editor, code: string) {
  const manifest = { name: 'Image fill copy', id: 'test:img-copy', api: '1.0.0', main: 'code.js', editorType: ['figma'] }
  const js = "const [n, other] = figma.currentPage.selection; " + code + "; figma.closePlugin()"
  const bundle = await pluginBundleFromZip(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'code.js': strToU8(js) }))
  const plugin = await openPlugin(editor, bundle)
  plugin.close()
}
function fd(editor: Editor) { return Buffer.from(encodeDocumentBinary(editor.authoredDocument)) }

it('holds distinct crops and adjustments on no-op shallow copying two fills with identical image bytes',async()=>{
  const { editor } = baseline()
  try {
    const before=fd(editor)
    await run(editor, 'n.fills = n.fills.map(p => ({...p}))')
    expect(fd(editor)).toEqual(before)
  }finally{editor.dispose()}
})

it('retains the correct paint after reorder and overlays only a changed opacity',async()=>{
  const { editor, target } = baseline()
  try{
    const before=fd(editor)
    await run(editor, 'const p = n.fills; n.fills = [{...p[1],opacity:0.4},{...p[0]}]')
    const actual=editor.authoredDocument.nodes[target.id]!.fills
    expect(actual).toEqual([{...target.fills[1],opacity:.4},target.fills[0]])
    editor.undo();expect(fd(editor)).toEqual(before)
  }finally{editor.dispose()}
})

it('replaces imageHash without flattening the crop and adjustments',async()=>{
  const { editor, target } = baseline()
  try{
    await run(editor, `const p=n.fills;const image=figma.createImage(figma.base64Decode('${replacement}')); n.fills=[{...p[0],imageHash:image.hash}, p[1]]`)
    const actual=editor.authoredDocument.nodes[target.id]!.fills
    expect(actual).toEqual([{...target.fills[0],image:next},target.fills[1]])
  }finally{editor.dispose()}
})

it('still supports an explicit replacement with a new plain image literal',async()=>{
  const { editor, target } = baseline()
  try{
    await run(editor, "const p=n.fills[0]; n.fills=[{type:'IMAGE',imageHash:p.imageHash,scaleMode:'FILL'}]")
    const actual=editor.authoredDocument.nodes[target.id]!.fills
    expect(actual).toHaveLength(1)
    expect(actual[0]).toMatchObject({fit:'cover', image:src})
    expect(actual[0]!.transform).toBeUndefined()
    expect(actual[0]!.adjust).toBeUndefined()
  }finally{editor.dispose()}
})

it.each(["scaleMode:'FILL'","filters:{exposure:.4}","imageTransform:[[1,0,0],[0,1,0]]"])('rejects writing an unsupported advanced field (%s) without committing any paint',async(field)=>{
  const { editor } = baseline()
  try{
    const before=fd(editor)
    await expect(run(editor, `const p=n.fills; n.fills=[{...p[0],${field}},{...p[1],opacity:.7}]`)).rejects.toThrow(/Editing crop, tiling, or image filters/)
    expect(fd(editor)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  }finally{editor.dispose()}
})
