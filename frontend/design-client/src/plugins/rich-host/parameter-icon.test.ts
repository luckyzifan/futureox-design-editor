// @vitest-environment jsdom
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {parsePluginManifest} from './manifest'
import {openPluginParameterDiscovery} from './runtime'
import {parameterIconSource} from './parameter-icon'
const svg=(inside:string,attributes='')=>`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" ${attributes}>${inside}</svg>`
const safe=svg('<path d="M3 18H21V16H3V18Z" fill="red"/>')
test('normalizes static geometry to a fixed-size image data URI, preserving its color',()=>{
 const result=parameterIconSource(safe)!
 expect(result).toMatch(/^data:image\/svg\+xml;base64,/)
 const decoded=Buffer.from(result.split(',')[1],'base64').toString()
 expect(decoded).toContain('width="24"');expect(decoded).toContain('height="24"');expect(decoded).toContain('fill="red"')
 expect(parameterIconSource(svg('<g transform="translate(1 2)"><rect x="1" y="2" width="3" height="4" fill="#ABC" stroke="rgb(1, 2, 3)"/></g>'))).toBeTruthy()
})
test.each([
 svg('<script>alert(1)</script>'),svg('<path d="M0 0L1 1" onload="alert(1)"/>'),
 svg('<image href="https://example.invalid/image"/>'),svg('<use href="https://example.invalid/icon#x"/>'),
 svg('<foreignObject><div>bad</div></foreignObject>'),svg('<rect style="fill:url(https://example.invalid/a)"/>'),
 svg('<rect fill="url(https://example.invalid/a)"/>'),svg('<rect fill="u\\72l(https://example.invalid/a)"/>'),
 svg('<rect fill="data:image/svg+xml,x"/>'),svg('<rect filter="url(#f)"/>'),svg('<rect x="1e99"/>'),
 svg('<path d="M0 0 L1e99 0"/>'),svg('<rect/>','onload="alert(1)"'),
 svg('<rect/>','xml:base="https://example.invalid/"'),svg('<rect/>','xmlns:xlink="http://www.w3.org/1999/xlink"'),
 '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+svg('&x;'),
 '<svg xmlns="http://www.w3.org/2000/svg" width="99999999" height="1"><rect/></svg>',
 '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 24"><rect/></svg>',
 '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0.0000001 24"><rect/></svg>',
 svg('<g>'.repeat(20)+'<rect/>'+'</g>'.repeat(20)),svg('<rect/>'.repeat(80)),svg('x'.repeat(4096)),
 'https://example.invalid/icon.svg','data:image/svg+xml;base64,PHN2Zy8+',null,42,
])('rejects unsupported or active markup rather than returning raw SVG',input=>{
 expect(parameterIconSource(input)).toBeUndefined()
})
test('parameter discovery keeps name and data, degrades invalid previews, never performs document mutation',async()=>{
 const e=new Editor(blank('Parameter icons')),before=encodeDocumentBinary(e.authoredDocument)
 const manifest=parsePluginManifest({id:'test.param.icons',name:'Preview',api:'1.0.0',main:'code.js',editorType:['figma']})
 const main=`figma.parameters.on('input',({result})=>result.setSuggestions([
   {name:'Safe',data:{id:1},icon:${JSON.stringify(safe)}},
   {name:'Unsafe',data:'secure-data',icon:${JSON.stringify(svg('<script>alert(1)</script>'))}},
   {name:'Huge',data:'large-data',icon:'<svg>'+ 'x'.repeat(5000) +'</svg>'},
   {name:'Plain',data:0},'Plain string'
 ]))`
 const x=await openPluginParameterDiscovery(e,{manifest,main,ui:null})
 try{
  const result=(await x.suggest('name','')).suggestions
  expect(result[0]).toMatchObject({name:'Safe',data:{id:1},icon:expect.stringMatching(/^data:image\/svg\+xml;base64,/)})
  expect(result.slice(1)).toEqual([{name:'Unsafe',data:'secure-data'},{name:'Huge',data:'large-data'},{name:'Plain',data:0},{name:'Plain string',data:'Plain string'}])
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{x.close();e.dispose()}
})

test('caps aggregate optional SVG preview bytes while retaining all fifty choices',async()=>{
 const e=new Editor(blank('Icon budget')),manifest=parsePluginManifest({id:'test.param.budget',name:'Budget',api:'1.0.0',main:'code.js',editorType:['figma']})
 const padded=svg('<rect width="4" height="4" fill="red"/>') .replace('</svg>',' '.repeat(3800)+'</svg>')
 expect(padded.length).toBeLessThanOrEqual(4096)
 const main=`figma.parameters.on('input',({result})=>result.setSuggestions(Array.from({length:50},(_,i)=>({name:'Option '+i,data:i,icon:${JSON.stringify(padded)}}))))`
 const x=await openPluginParameterDiscovery(e,{manifest,main,ui:null})
 try{
  const items=(await x.suggest('name','')).suggestions
  expect(items).toHaveLength(50);expect(items.map(item=>item.data)).toEqual(Array.from({length:50},(_,i)=>i))
  expect(items.filter(item=>item.icon)).toHaveLength(Math.floor(32768/padded.length))
 }finally{x.close();e.dispose()}
})
