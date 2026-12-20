import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, validateDocument, type ExportSetting } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { figmaExportSettings } from './figma-geometry'
import { openPlugin, parsePluginManifest } from './index'

const preset=(format:ExportSetting['format'],scale=1,suffix=''):ExportSetting=>({id:format,format,scale,suffix})
it('projects local PNG/JPEG capacity and SVG/PDF suffixes without relabeling other formats', () => {
  expect(figmaExportSettings(undefined)).toEqual([])
  expect(figmaExportSettings([
    preset('png',2,'@2x'),preset('jpeg',0.5,'-small'),preset('jpg',3,'-high'),
    preset('svg',1,'-vector'),preset('pdf',1,'-print'),preset('pdf-vector'),preset('webp'),preset('tiff'),
  ])).toEqual([
    {format:'PNG',suffix:'@2x',constraint:{type:'SCALE',value:2}},
    {format:'JPG',suffix:'-small',constraint:{type:'SCALE',value:0.5}},
    {format:'JPG',suffix:'-high',constraint:{type:'SCALE',value:3}},
    {format:'SVG',suffix:'-vector'},{format:'PDF',suffix:'-print'},
  ])
})

it('reads the saved preset without granting a new mutation or sharing snapshots', async () => {
  const d=blank('Readonly preset');d.schemaVersion=8
  const n=node('rectangle',0,0,10,10)
  n.exportSettings=[preset('svg',1,'-saved')]
  d.nodes[n.id]=n;d.pages[0].children=[n.id]
  const before=encodeDocumentBinary(d);const e=new Editor(validateDocument(decodeDocumentBinary(before)))
  e.select([n.id]);const notices:unknown[]=[]
  const manifest=parsePluginManifest({name:'Presets test',id:'qa.export-settings',api:'1.0.0',main:'code.js',editorType:['figma']})
  try{
    const p=await openPlugin(e,{manifest,ui:null,main:`
      const n=figma.currentPage.selection[0]
      const list=n.exportSettings
      list[0].suffix='-local-copy'
      let denied=false
      try { n.exportSettings=[] } catch (e) { denied=true }
      figma.notify(JSON.stringify({has:'exportSettings' in n,denied,saved:n.exportSettings[0].suffix,pageHas:'exportSettings' in figma.currentPage}))
      figma.closePlugin()
    `},{onNotify:v=>notices.push(JSON.parse(v))});p.close()
    expect(notices).toEqual([{has:true,denied:true,saved:'-saved',pageHas:false}])
    expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
  }finally{e.dispose()}
})
