import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,type TextRun} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'

it.each([
 {label:'uniform-bold-run',content:'AB',runs:[{start:0,end:2,weight:700}] as TextRun[],expected:'Bold'},
 {label:'mixed-weight',content:'AB',runs:[{start:0,end:1,weight:700}] as TextRun[],expected:'mixed'},
 {label:'uniform-italic-run',content:'AB',runs:[{start:0,end:2,italic:true}] as TextRun[],expected:'Italic'},
 {label:'color-only',content:'AB',runs:[{start:0,end:1,color:'#778899'}] as TextRun[],expected:'Regular'},
 {label:'empty',content:'',runs:[] as TextRun[],expected:'Regular'},
])('reads the effective font without writes: $label',async ({content,runs,expected})=>{
 const d=blank('Effective font name');d.schemaVersion=38
 const t=node('text');t.text=content;t.textRuns=runs;d.nodes[t.id]=t;d.pages[0].children=[t.id]
 const editor=new Editor(d)
 try{
  const before=encodeDocumentBinary(editor.authoredDocument)
  const run=await openPlugin(editor,{manifest:parsePluginManifest({id:'qa.effective.font',name:'Effective font',api:'1.0.0',
   main:'main.js',editorType:['figma'],documentAccess:'dynamic-page',networkAccess:{allowedDomains:['none']}}),
   main:`
    const t=figma.currentPage.children[0]
    const name=(f)=>f===figma.mixed?'mixed':f.style
    const layer=name(t.fontName)
    const range=name(t.getRangeFontName(0,t.characters.length))
    figma.closePlugin(JSON.stringify([layer,range]))
   `,ui:null})
  try{
   expect(JSON.parse(run.closeMessage)).toEqual([expected,expected])
   expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before);expect(editor.canUndo).toBe(false)
  }finally{run.close()}
 }finally{editor.dispose()}
})
