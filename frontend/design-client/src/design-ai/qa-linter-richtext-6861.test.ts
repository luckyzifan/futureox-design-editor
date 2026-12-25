import { expect, test } from 'vitest'
import { blank, node, paint, type TextRun } from '../model'
import { emptySystem } from '../design-system'
import { lintDesignDocument } from './design-linter'

function fixture(text:string,base:string,runs:TextRun[]) {
  const d=blank('Rich text contrast');d.schemaVersion=6
  const t=node('text',0,0,200,40);t.text=text;t.fontSize=14;t.fills=[paint(base)];t.textRuns=runs
  d.nodes[t.id]=t;d.pages[0].children=[t.id];d.pages[0].background='#ffffff'
  return {d,t}
}
const findings=(d:ReturnType<typeof blank>)=>lintDesignDocument(d,{rules:['wcag-contrast'],contrast:'AA'}).findings
test('full rich text color override flags the actual low contrast instead of base black',()=>{
  const {d}=fixture('Readable example','#000000',[{start:0,end:16,color:'#e5e5e5'}])
  expect(findings(d)).toHaveLength(1);expect(findings(d)[0].message).toContain(`${(1.05 / (0.05 + ((229/255+0.055)/1.055)**2.4)).toFixed(2)}:1`)
})
test('entire text overridden to black does not falsely flag unused pale base fill',()=>{
  const {d}=fixture('Readable example','#e5e5e5',[{start:0,end:16,color:'#000000'}])
  expect(findings(d)).toHaveLength(0)
})
test('mixed gaps and separate runs report the worst visible contrast once',()=>{
  const {d}=fixture('abc def ghi','#000000',[{start:0,end:3,color:'#cccccc'},{start:4,end:7,color:'#fffffe'}])
  expect(findings(d)).toHaveLength(1);expect(findings(d)[0].message).toContain('1.00:1')
})
test('uncovered nonblank base text is still checked; blank overrides are ignored',()=>{
  const {d}=fixture('abc   def','#000000',[{start:3,end:6,color:'#ffffff'}])
  expect(findings(d)).toHaveLength(0)
  const b=fixture('abc def','#eeeeee',[{start:0,end:3,color:'#000000'}]).d
  expect(findings(b)).toHaveLength(1)
})
test('bound rich-run color resolves current mode, without mutating authored fallback',()=>{
  const {d,t}=fixture('Readable example','#000000',[{start:0,end:16,color:'#000000'}])
  const ds=d.designSystem=emptySystem();ds.collections.c={name:'Color',modes:['m'],defaultMode:'m'};ds.variables.low={name:'Low',kind:'color',collection:'c',values:{m:'#e5e5e5'}}
  t.bindings={'textRuns.0.color':'low'}
  expect(findings(d)).toHaveLength(1);expect(t.textRuns?.[0].color).toBe('#000000')
})
test('run font size uses the appropriate WCAG large text threshold',()=>{
  const {d}=fixture('Big','#000000',[{start:0,end:3,color:'#777777',fontSize:26}])
  expect(findings(d)).toHaveLength(0)
  const small=fixture('Tiny','#000000',[{start:0,end:4,color:'#777777',fontSize:14}]).d
  expect(findings(small)).toHaveLength(1)
})

test('run paint overrides layer fill opacity, while node opacity affects actual text contrast',()=>{
  const {d,t}=fixture('Readable','#ffffff',[{start:0,end:8,color:'#000000'}])
  t.fills[0].opacity=0.1
  expect(findings(d)).toHaveLength(0)
  t.opacity=0.15
  expect(findings(d)).toHaveLength(1)
})
