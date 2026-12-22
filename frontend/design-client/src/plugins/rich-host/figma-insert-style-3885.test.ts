import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type TextRun } from '../../model'
import { replaceTextRange } from '../../text'
import { openPlugin } from './runtime'
import { parsePluginManifest, type PluginBundle } from './manifest'

const sample='A😀中B', inserted='🧩'
const left:Omit<TextRun,'start'|'end'>={
  fontId:'default',fontSize:24,weight:500,color:'#112233',underline:true,letterSpacing:1.5,
  link:'https://example.invalid/left',
}
const right:Omit<TextRun,'start'|'end'>={
  fontId:'default',fontSize:36,weight:700,italic:true,color:'#445566',strikethrough:true,
  textCase:'upper', lineHeight:1.8,
  paragraph:{align:'start',minimumLineHeight:1,maximumLineHeight:2,spacing:3,indent:4},
}
const fields=['fontSize','fontWeight','fontName','fontStyle','fills','textDecoration','textCase','letterSpacing','lineHeight','paragraphSpacing','paragraphIndent','hyperlink']
const rows=[
  {id:'omitted-boundary',start:3,use:null,previous:true},
  {id:'explicit-before',start:3,use:'BEFORE',previous:true},
  {id:'explicit-after',start:3,use:'AFTER',previous:false},
  {id:'omitted-at-start',start:0,use:null,previous:true},
  {id:'before-at-start',start:0,use:'BEFORE',previous:true},
  {id:'after-at-end',start:5,use:'AFTER',previous:false},
  {id:'omitted-at-end',start:5,use:null,previous:false},
  {id:'omitted-inside-run',start:1,use:null,previous:true},
  {id:'omitted-base-left',start:3,use:null,previous:true,gap:true},
  {id:'explicit-before-base-left',start:3,use:'BEFORE',previous:true,gap:true},
] as const
function fixture(gap=false){
  const doc=blank('Plugin insertion inheritance'), text=node('text',0,0,240,60)
  doc.schemaVersion=38
  text.text=sample; text.fontSize=20
  text.textRuns=[
    ...(!gap?[{...left,start:0,end:3}]:[]),
    {...right,start:3,end:5},
  ]
  doc.nodes[text.id]=text; doc.pages[0].children=[text.id]
  return {doc,text}
}
function plugin(main:string):PluginBundle{
  return {
    manifest:parsePluginManifest({name:'UTF16 insertion',id:'qa.figma.utf16-insert',api:'1.0.0',main:'code.js',editorType:['figma'],networkAccess:{allowedDomains:['none']}}),
    main,ui:null,
  }
}
type Segment=Record<string,unknown>&{start:number,end:number,characters:string}
function visualStyle({start:_start,end:_end,characters:_characters,...style}:Segment){return style}
function storageStyle(run:TextRun|undefined){
  if(!run) return undefined
  const {start:_start,end:_end,...style}=run
  return style
}
it.each(rows)('copies the complete authored style through QuickJS: $id',async row=>{
  const gap='gap' in row && row.gap
  const {doc,text}=fixture(gap),editor=new Editor(doc),before=editor.authoredDocument
  const messages:{before:Segment[],after:Segment[],inserted:Segment[],characters:string}[]=[]
  const main=`
    ;(async () => {
      const t=await figma.getNodeByIdAsync(${JSON.stringify(text.id)})
      const i=${row.start}, value=${JSON.stringify(inserted)}, fields=${JSON.stringify(fields)}
      await figma.loadFontAsync({family:'Noto Sans SC',style:'Regular'})
      const before=t.getStyledTextSegments(fields)
      t.insertCharacters(i,value${row.use?','+JSON.stringify(row.use):''})
      figma.ui.postMessage({before,after:t.getStyledTextSegments(fields),inserted:t.getStyledTextSegments(fields,i,i+value.length),characters:t.characters})
      figma.closePlugin('done')
    })()
  `
  try{
    const run=await openPlugin(editor,plugin(main),{onPostMessage:v=>messages.push(v as (typeof messages)[number])})
    try{
      expect(run.closeMessage).toBe('done')
      expect(messages).toHaveLength(1)
      const m=messages[0], k=row.start
      expect(m.characters).toBe(sample.slice(0,k)+inserted+sample.slice(k))
      const chosen=m.before.find(r=>r.start<=(row.previous?0:3)&&(row.previous?0:3)<r.end)!
      expect(chosen.fontSize).toBe(row.previous?(gap?20:24):36)
      expect(m.inserted).toEqual([{...visualStyle(chosen),start:k,end:k+inserted.length,characters:inserted}])
      const oldNode=before.nodes[text.id], newNode=editor.authoredDocument.nodes[text.id]
      expect(newNode.text).toBe(m.characters)
      const selectedRun=storageStyle(newNode.textRuns?.find(r=>r.start<=k&&r.end>=k+2))
      const expectedRun=row.previous?(gap?undefined:left):right
      expect(selectedRun).toEqual(expectedRun)
      for(let old=0;old<sample.length;old++){
        const at=old+(old>=k?2:0)
        expect(visualStyle(m.after.find(r=>r.start<=at&&at<r.end)!)).toEqual(visualStyle(m.before.find(r=>r.start<=old&&old<r.end)!))
        expect(storageStyle(newNode.textRuns?.find(r=>r.start<=at&&at<r.end))).toEqual(storageStyle(oldNode.textRuns?.find(r=>r.start<=old&&old<r.end)))
      }
      expect(editor.undo()).toMatchObject({status:'committed'})
      expect(editor.authoredDocument.nodes[text.id]).toEqual(oldNode)
      console.log('FIGMA_3885 '+JSON.stringify({case:row.id,fontSize:chosen.fontSize,decoration:chosen.textDecoration,fullAuthoredRun:true,originalRuns:true,undo:true}))
    }finally{run.close()}
  }finally{editor.dispose()}
})

it('keeps empty insertion a no-op and rejects fractured UTF-16/graphemes without changing the Editor',async()=>{
  const {doc,text}=fixture(), editor=new Editor(doc), before=editor.authoredDocument, rev=editor.state.version
  const messages:unknown[]=[]
  try{
    const run=await openPlugin(editor,plugin(`
      ;(async () => {
        const t=await figma.getNodeByIdAsync(${JSON.stringify(text.id)})
        await figma.loadFontAsync({family:'Noto Sans SC',style:'Regular'})
        t.insertCharacters(2,'')
        const failed=[]
        for(const [offset,value] of [[2,'X'],[1,'\\u0301'],[3,'\\uD800']]){
          try{t.insertCharacters(offset,value);failed.push(false)}catch(_){failed.push(true)}
        }
        figma.ui.postMessage({failed,characters:t.characters})
        figma.closePlugin('done')
      })()
    `),{onPostMessage:v=>messages.push(v)})
    try{
      expect(run.closeMessage).toBe('done')
      expect(messages).toEqual([{failed:[true,true,true],characters:sample}])
      expect(editor.authoredDocument).toBe(before)
      expect(editor.state.version).toBe(rev)
      console.log('FIGMA_3885 '+JSON.stringify({case:'empty-and-invalid',rejected:3,unchanged:true}))
    }finally{run.close()}
  }finally{editor.dispose()}
})

it('generic native replacement preserves its following-run default (unchanged)',()=>{
  const {text}=fixture()
  replaceTextRange(text,3,3,inserted)
  expect(text.text).toBe('A😀🧩中B')
  // Adjacent identical runs merge on write: verify the entire inserted UTF-16
  // range [3, 5) and both original sides [0, 3) and [5, 7) keep their styles (#5104).
  expect(storageStyle(text.textRuns?.find(run=>run.start<=0&&run.end>=3))).toEqual(left)
  expect(storageStyle(text.textRuns?.find(run=>run.start<=3&&run.end>=5))).toEqual(right)
  expect(storageStyle(text.textRuns?.find(run=>run.start<=5&&run.end>=7))).toEqual(right)
  for (let i = 0; i < 3; i++) {
    expect(storageStyle(text.textRuns?.find(run => run.start <= i && i < run.end))).toEqual(left)
  }
  for (let i = 3; i < 7; i++) {
    expect(storageStyle(text.textRuns?.find(run => run.start <= i && i < run.end))).toEqual(right)
  }
  console.log('FIGMA_3885 '+JSON.stringify({case:'generic-native-following',exactOriginalBehavior:true}))
})
