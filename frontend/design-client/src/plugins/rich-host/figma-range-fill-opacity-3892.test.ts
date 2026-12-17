import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, type DesignDocument } from '../../model'
import { readFileSync } from 'node:fs'
import { admitDocumentSync } from '../../document-admission'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { parsePluginManifest } from './manifest'
import { openPlugin } from './runtime'

const manifest = parsePluginManifest({ name:'Range Fill QA', id:'qa.range.fill', api:'1.0.0',
  main:'code.js', ui:'ui.html', editorType:['figma'], networkAccess:{allowedDomains:['none']} })
const red = {r:1,g:0,b:0}

const cases = [
  {id:'range-default', op:'range', opacity:null},
  {id:'range-opaque', op:'range', opacity:1},
  {id:'range-quarter', op:'range', opacity:0.25},
  {id:'range-zero', op:'range', opacity:0},
  {id:'range-half-vs-opaque', op:'split', opacity:0.5},
  {id:'range-precise', op:'range', opacity:0.3333333333},
  {id:'node-quarter-control', op:'node', opacity:0.25},
  {id:'invalid-offset-control', op:'invalid', opacity:0.25},
]
it.each(cases)('$id: ordinary single-solid paint round-trip', async row => {
  const doc = blank('Font Range Paint')
  const layer = node('text', 8, 8, 228, 48)
  layer.text = 'A😀B中'
  layer.fontSize = 24
  layer.fills = [paint('#000000')]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  const before = editor.authoredDocument
  const replies: any[] = []
  try {
    const main = `
      ;(async function() {
        await figma.loadFontAsync({family:'Noto Sans SC',style:'Regular'})
        const layer = figma.getNodeById(${JSON.stringify(layer.id)})
        const cfg = ${JSON.stringify(row)}
        function red(opacity) {
          return {type:'SOLID', visible:true, blendMode:'NORMAL', color:{r:1,g:0,b:0},
            ...(opacity === null ? {} : {opacity})}
        }
        function simple(paints) {
          if (paints === figma.mixed) return 'mixed'
          return paints.map(p => ({type:p.type, ...p.color, opacity:p.opacity ?? 1}))
        }
        let reject = false
        if (cfg.op === 'range') layer.setRangeFills(1,3,[red(cfg.opacity)])
        if (cfg.op === 'split') {
          layer.setRangeFills(1,3,[red(cfg.opacity)])
          layer.setRangeFills(3,4,[red(1)])
        }
        if (cfg.op === 'node') layer.fills = [red(cfg.opacity)]
        if (cfg.op === 'invalid') {
          try { layer.setRangeFills(1,6,[red(cfg.opacity)]) } catch(e) { reject = true }
        }
        figma.ui.postMessage({text:layer.characters, reject,
          left:simple(layer.getRangeFills(0,1)), target:simple(layer.getRangeFills(1,3)),
          right:simple(layer.getRangeFills(3,4)), joined:simple(layer.getRangeFills(1,4)),
          segments:layer.getStyledTextSegments(['fills'],1,4).map(s => ({
            start:s.start,end:s.end,chars:s.characters, fills:simple(s.fills)
          }))})
      })()
    `
    const run = await openPlugin(editor,{manifest,main,ui:'<p>Paint probe</p>'},{onPostMessage:v=>replies.push(v)})
    try {
      expect(replies).toHaveLength(1)
      const observed = replies[0]
      const stored = editor.authoredDocument.nodes[layer.id]
      const after = {filled:stored.fills.map(({color,opacity}) => ({color,opacity})), runs:stored.textRuns ?? []}
      const undo = row.op === 'invalid'
        ? !editor.canUndo && editor.authoredDocument === before
        : editor.undo()?.status === 'committed' && !editor.canUndo && JSON.stringify(editor.authoredDocument)===JSON.stringify(before)
      console.log('FIGMA_RANGE_FILL '+JSON.stringify({id:row.id,opacity:row.opacity,...observed,after,undo}))
      const solid = (r:number, opacity:number) => [{type:'SOLID',r,g:0,b:0,opacity}]
      const base = solid(0,1)
      const applied = solid(red.r,row.opacity ?? 1)
      expect(observed.text).toBe('A😀B中')
      expect(undo).toBe(true)
      if (row.op === 'invalid') {
        expect(observed.reject).toBe(true)
        expect(observed.segments).toEqual([{start:1,end:4,chars:'😀B',fills:base}])
        expect(after.runs).toEqual([])
      } else if (row.op === 'node') {
        expect(after.filled).toEqual([{color:'#ff0000',opacity:0.25}])
        expect(observed.target).toEqual(applied)
        expect(observed.joined).toEqual(applied)
        expect(observed.segments).toEqual([{start:1,end:4,chars:'😀B',fills:applied}])
      } else {
        expect(observed.left).toEqual(base)
        expect(observed.right).toEqual(row.op === 'split' ? solid(1,1) : base)
        expect(observed.joined).toBe('mixed')
        expect(observed.target).toEqual(applied)
        expect(after.runs[0]).toMatchObject({start:1,end:3,
          color:row.opacity===null || row.opacity===1 ? '#ff0000' : `color(srgb 1 0 0 / ${row.opacity})`})
        expect(observed.segments).toEqual([
          {start:1,end:3,chars:'😀',fills:applied},
          {start:3,end:4,chars:'B',fills:row.op==='split' ? solid(1,1) : base},
        ])
      }
    } finally { run.close() }
  } finally { editor.dispose() }
})

function scenario(text = 'H H H') {
  const doc = blank('Native range fill transport')
  const layer = node('text', 8, 8, 240, 64)
  layer.text = text
  layer.fontSize = 42
  layer.fills = [paint('#000000')]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  return { doc, layer }
}
async function plugin(editor: Editor, id: string, body: string) {
  const main = `
    ;(async function() {
      await figma.loadFontAsync({family:'Noto Sans SC',style:'Regular'})
      const layer = figma.getNodeById(${JSON.stringify(id)})
      const red = opacity => ({type:'SOLID', color:{r:1,g:0,b:0}, opacity})
      ${body}
    })()
  `
  const replies: any[] = []
  const session = await openPlugin(editor,{manifest,main,ui:'<p>Native range fill probe</p>'},
    {onPostMessage:v=>replies.push(v)})
  try { return replies } finally { session.close() }
}

it('saves authored alpha through real FD and cold Editor, and renders proportional CPU alpha', async () => {
  const {doc,layer} = scenario()
  const editor = new Editor(doc)
  const renderer = new VectorEngine()
  try {
    await plugin(editor, layer.id, `
      layer.setRangeFills(0,1,[red(0.25)])
      layer.setRangeFills(2,3,[red(1)])
      layer.setRangeFills(4,5,[red(0)])
    `)
    const authored = editor.authoredDocument
    const bytes = encodeDocumentBinary(authored)
    const restored = admitDocumentSync(decodeDocumentBinary(bytes))
    expect(restored.nodes[layer.id].textRuns).toEqual(authored.nodes[layer.id].textRuns)
    renderer.load_font(readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf',import.meta.url)))
    const pixels = (source:DesignDocument) => {
      renderer.load_document(JSON.stringify(source))
      return new Uint8Array(renderer.render_rgba(JSON.stringify({
        pageId:source.pages[0].id, width:256,height:80, rasterProfile:'analytic',
        view:{x:0,y:0,zoom:1},transparent:true,grid:false,
      })))
    }
    const rgba = pixels(restored)
    expect(rgba).toEqual(pixels(authored))
    // Glyphs share RGB and geometry; split red support at columns with a transparent gap.
    const cols = Array.from({length:256},()=>0)
    for(let y=0;y<80;y++) for(let x=0;x<256;x++){
      const idx = (y*256+x)*4
      if(rgba[idx]>150 && rgba[idx+1]<50 && rgba[idx+2]<50) cols[x]=Math.max(cols[x],rgba[idx+3])
    }
    const groups:number[]=[]
    let max=0
    for(const c of [...cols,0]) {
      if(c>0) max=Math.max(max,c)
      else if(max>0){groups.push(max);max=0}
    }
    console.log('FIGMA_3892_RENDER '+JSON.stringify({groups,fdBytes:bytes.length}))
    expect(groups).toHaveLength(2)
    expect(groups[0]).toBeGreaterThanOrEqual(63)
    expect(groups[0]).toBeLessThanOrEqual(64)
    expect(groups[1]).toBe(255)
    const cold = new Editor(restored)
    try {
      const after = await plugin(cold,layer.id,`
        figma.ui.postMessage([0,2,4].map(i => layer.getRangeFills(i,i+1)[0]))
      `)
      expect(after[0].map((fill:any) => fill.opacity)).toEqual([0.25,1,0])
      expect(after[0].map((fill:any) => fill.color)).toEqual(Array(3).fill({r:1,g:0,b:0}))
      expect(cold.canUndo).toBe(false)
    } finally { cold.dispose() }

    expect(editor.undo()?.status).toBe('committed')
    expect(editor.authoredDocument.nodes[layer.id].textRuns ?? []).toEqual([])
    expect(editor.canUndo).toBe(false)
  } finally { renderer.free(); editor.dispose() }
})

it('reads authored CSS alpha; identical neighboring paints merge, opaque overwrite clears alpha', async () => {
  const {doc,layer}=scenario('ABC')
  layer.textRuns=[{start:0,end:1,color:'color(srgb 1 0 0 / 0.25)'}]
  const editor=new Editor(doc)
  try {
    const before=editor.authoredDocument
    const observed=await plugin(editor,layer.id,`
      const first = layer.getRangeFills(0,1)[0]
      figma.ui.postMessage({opacity:first.opacity, color:first.color})
      layer.setRangeFills(1,2,[red(0.25)])
      figma.ui.postMessage(layer.getStyledTextSegments(['fills'],0,2).map(p=>[p.start,p.end,p.fills[0].opacity]))
      layer.setRangeFills(0,2,[red(1)])
      figma.ui.postMessage(layer.getStyledTextSegments(['fills'],0,2).map(p=>[p.start,p.end,p.fills[0].opacity]))
    `)
    expect(observed).toEqual([{opacity:0.25,color:{r:1,g:0,b:0}},[[0,2,0.25]],[[0,2,1]]])
    expect(editor.authoredDocument.nodes[layer.id].textRuns?.map(r=>r.color)).toEqual(['#ff0000','#ff0000'])
    expect(editor.undo()?.status).toBe('committed')
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

it('keeps an unsupported range gradient rejected without mutation', async () => {
  const { doc, layer }=scenario('ABC')
  const editor=new Editor(doc)
  try {
    const before=editor.authoredDocument
    const observed=await plugin(editor,layer.id,`
      try {
        layer.setRangeFills(0,1,[{
          type:'GRADIENT_LINEAR',
          gradientTransform:[[1,0,0],[0,1,0]],
          gradientStops:[{position:0,color:{r:1,g:0,b:0,a:0.25}},
                         {position:1,color:{r:0,g:0,b:1,a:1}}]
        }])
        figma.ui.postMessage('unexpected success')
      } catch(error) { figma.ui.postMessage(String(error.message)) }
    `)
    expect(observed[0]).toMatch(/Range text fills currently support SOLID/)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
