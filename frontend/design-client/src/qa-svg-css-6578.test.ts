// @vitest-environment jsdom
import {test,expect} from 'vitest'
import {importSvg} from './import-svg'
import {validateDocument} from './model'
import {VectorEngine} from './generated/design-kernel/design_kernel'
const wrap=(s:string)=>`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">${s}</svg>`
const rect='<rect width="100" height="100" fill="#3b82f6"/>'
const pixels=(body:string)=>{const d=validateDocument(importSvg(wrap(body)).document),e=new VectorEngine();try{e.load_document(JSON.stringify(d));return e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:100,height:100,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})).slice()}finally{e.free()}}

const path='<path class="x" d="M10 10H90V90H10Z"/>'
for(const [prop,value] of [['enable-background','new'],['shape-rendering','geometricPrecision'],['text-rendering','geometricPrecision'],['image-rendering','auto']])test(`SVG CSS ${prop} does not reject valid fill`,()=>{
 const a=`<style>.x{fill:#3b82f6;${prop}:${value};}</style>`+path,b='<style>.x{fill:#3b82f6;}</style>'+path
 expect(pixels(a)).toEqual(pixels(b));expect(importSvg(wrap(a)).warnings.some(w=>w.includes(prop))).toBe(true)
})
test('untrusted stylesheet behavior still rejects external URLs and scripts',()=>{
 for(const css of ['@import url(https://example.invalid/a.css);','.x{fill:url(https://example.invalid/a.svg)}','.x{fill:red!important;}','.x{behavior:url(#foo)}'])expect(()=>pixels(`<style>${css}</style>`+path)).toThrow()
})

test('invalid hint and BackgroundImage filter keep failing closed',()=>{expect(()=>pixels('<style>.x{shape-rendering:bogus}</style>'+path)).toThrow(/shape-rendering/);expect(()=>pixels('<style>.x{enable-background:new}</style><defs><filter id="f"><feGaussianBlur in="BackgroundImage" stdDeviation="2"/></filter></defs><path class="x" filter="url(#f)" d="M10 10H90V90H10Z"/>')).toThrow(/enable-background/);expect(()=>importSvg(wrap('<style>.x{shape-rendering:geometricPrecision}</style>'+path),'strict',undefined,{sourceChars:10000,fontBytes:1000,strictTree:true})).toThrow()})
