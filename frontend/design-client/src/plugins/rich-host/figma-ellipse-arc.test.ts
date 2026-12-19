import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, type DesignDocument } from '../../model'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const tau=2*Math.PI
const plugin=(main:string)=>({manifest:parsePluginManifest({name:'Arc data',id:'test.arc-data',api:'1.0.0',main:'main.js',editorType:['figma']}),main,ui:null})

function pixels(doc:DesignDocument) {
  const engine=new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:96,height:96,transparent:true,view:{x:0,y:0,zoom:1}}))
  } finally {engine.free()}
}

it('stores a drawable clockwise donut sector, reads staged values and retains them on FD reopen',async()=>{
  const editor=new Editor(blank('Donut sector'))
  const app=await openPlugin(editor,plugin(`
    const shape=figma.createEllipse()
    const defaultArc=shape.arcData
    if(defaultArc.startingAngle!==0 || defaultArc.endingAngle!==2*Math.PI || defaultArc.innerRadius!==0) throw new Error('wrong default')
    shape.x=8;shape.y=8;shape.resizeWithoutConstraints(80,80)
    shape.fills=[{type:'SOLID',color:{r:1,g:0,b:0}}]
    shape.arcData={startingAngle:0,endingAngle:Math.PI/2,innerRadius:0.5}
    const roundTripArc=shape.arcData
    if(roundTripArc.startingAngle!==0 || roundTripArc.endingAngle!==Math.PI/2 || roundTripArc.innerRadius!==0.5) throw new Error('stale arc')
    figma.closePlugin()
  `))
  try {
    const doc=editor.authoredDocument
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(7)
    expect(Object.values(doc.nodes)[0].arc).toEqual({startAngle:0,sweepAngle:Math.PI/2,innerRadius:0.5})
    const frame=pixels(doc),alpha=(x:number,y:number)=>frame[(y*96+x)*4+3]
    expect(alpha(70,70)).toBe(255)
    expect(alpha(26,26)).toBe(0)
    expect(alpha(51,51)).toBe(0)
    expect(pixels(decodeDocumentBinary(encodeDocumentBinary(doc)) as DesignDocument)).toEqual(frame)
    expect(editor.canUndo).toBe(true)
  } finally {app.close();editor.dispose()}
})

it('accepts zero and full-turn sweeps without quantizing an ordinary partial sweep',async()=>{
  const editor=new Editor(blank())
  const app=await openPlugin(editor,plugin(`
    const a=figma.createEllipse()
    a.arcData={startingAngle:0.31,endingAngle:0.31+2*Math.PI,innerRadius:0.4}
    const b=figma.createEllipse()
    b.arcData={startingAngle:0.25,endingAngle:0.25,innerRadius:0}
    const c=figma.createEllipse()
    c.arcData={startingAngle:-0.25,endingAngle:(2*Math.PI-1e-7)-0.25,innerRadius:0}
    figma.closePlugin()
  `))
  try {
    const arcs=editor.authoredDocument.pages[0].children.map(id=>editor.authoredDocument.nodes[id].arc!)
    expect(arcs.map(a=>a.sweepAngle)).toEqual([tau,0,tau-1e-7])
  } finally {app.close();editor.dispose()}
})

it('rejects bad values and non-ellipse targets without losing a subsequent valid write',async()=>{
  const editor=new Editor(blank())
  const app=await openPlugin(editor,plugin(`
    const a=figma.createEllipse(), b=figma.createRectangle()
    for (const value of [
      {startingAngle:0, endingAngle:7, innerRadius:0},
      {startingAngle:0, endingAngle:1, innerRadius:1.01},
      {startingAngle:0, endingAngle:1, innerRadius:-1},
      {startingAngle:Infinity, endingAngle:1, innerRadius:0},
      {startingAngle:0, endingAngle:1},
    ]) {
      let rejected=false;
      try { a.arcData=value } catch(e) {rejected=String(e).includes('invalid_value')}
      if(!rejected)throw new Error('missed invalid data')
    }
    if(b.arcData!==undefined) throw new Error('exposed ellipse property on rectangle')
    let rejected=false;
    try { b.arcData={startingAngle:0,endingAngle:1,innerRadius:0} } catch(e) {rejected=String(e).includes('invalid_kind')}
    if(!rejected) throw new Error('accepted nonellipse arc')
    a.arcData={startingAngle:0,endingAngle:1,innerRadius:0}
    figma.closePlugin()
  `))
  try {
    const nodes=Object.values(editor.authoredDocument.nodes)
    expect(nodes.find(x=>x.kind==='ellipse')?.arc).toEqual({startAngle:0,sweepAngle:1,innerRadius:0})
    expect(nodes.find(x=>x.kind==='rectangle')?.arc).toBeUndefined()
  } finally {app.close();editor.dispose()}
})

it('keeps feature detection, resize and editable sectors together after a pie chart is reopened', async () => {
  const editor = new Editor(blank('Chart'))
  try {
    const run = await openPlugin(editor, plugin(`
      const chart = figma.createFrame()
      if (!('appendChild' in chart) || !('resize' in chart)) throw Error('missing frame operation')
      chart.resize(96, 96)
      const values = [1, 2, 3, 4]
      let start = 0
      for (const value of values) {
        const sector = figma.createEllipse()
        const end = start + value * Math.PI / 5
        chart.appendChild(sector)
        sector.resize(96, 96)
        sector.arcData = { startingAngle: start, endingAngle: end, innerRadius: 0 }
        start = end
      }
      figma.closePlugin()
    `))
    run.close()
    const doc = editor.authoredDocument
    const reopened = decodeDocumentBinary(encodeDocumentBinary(doc)) as DesignDocument
    const chart = reopened.nodes[reopened.pages[0].children[0]]
    expect(chart.children).toHaveLength(4)
    let start = 0
    chart.children.forEach((id, i) => {
      const sector = reopened.nodes[id]
      expect(sector).toMatchObject({ kind: 'ellipse', width: 96, height: 96 })
      expect(sector.arc?.startAngle).toBeCloseTo(start)
      expect(sector.arc?.sweepAngle).toBeCloseTo((i + 1) * Math.PI / 5)
      start += (i + 1) * Math.PI / 5
    })
    expect(pixels(reopened)).toEqual(pixels(doc))
  } finally { editor.dispose() }
})
