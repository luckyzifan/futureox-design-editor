// @vitest-environment jsdom
import {test,expect} from 'vitest'
import {importSvg} from './import-svg'
import {validateDocument} from './model'
import {VectorEngine} from './generated/design-kernel/design_kernel'
const wrap=(s:string)=>`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">${s}</svg>`
const rect='<rect width="100" height="100" fill="#3b82f6"/>'
const pixels=(body:string)=>{const d=validateDocument(importSvg(wrap(body)).document),e=new VectorEngine();try{e.load_document(JSON.stringify(d));return e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:100,height:100,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})).slice()}finally{e.free()}}
for(const axis of ['rx','ry'])test(`SVG2 single ${axis} ellipse equals both explicitly set`,()=>{
 const a=`<ellipse cx="50" cy="50" ${axis}="40" fill="#ef4444"/>`,b='<ellipse cx="50" cy="50" rx="40" ry="40" fill="#ef4444"/>'
 const actual=pixels(a),control=pixels(b);expect(actual).toEqual(control);expect([...actual.slice((50*100+50)*4,(50*100+50)*4+4)]).toEqual([239,68,68,255]);expect(actual[3]).toBe(0)
})
for(const [label,shape] of [['circle','<circle cx="50" cy="50" r="0" fill="#ef4444"/>'],['rect width','<rect x="10" y="10" width="0" height="40" fill="#ef4444"/>'],['rect height','<rect x="10" y="10" width="40" height="0" fill="#ef4444"/>'],['ellipse','<ellipse cx="50" cy="50" rx="0" ry="40" fill="#ef4444"/>']])test(`zero ${label} never renders or interrupts valid sibling`,()=>expect(pixels(rect+shape)).toEqual(pixels(rect)))

for (const axis of ['rx','ry']) test(`explicit auto ${axis} equals explicit other radius`,()=>{
 const other=axis==='rx'?'ry':'rx'
 expect(pixels(`<ellipse cx="50" cy="50" ${axis}="auto" ${other}="30"/>`)).toEqual(pixels('<ellipse cx="50" cy="50" rx="30" ry="30"/>'))
})
test('both auto contributes no pixels; explicit 0 never inherits a radius',()=>{
 expect(pixels(rect+'<ellipse cx="50" cy="50" rx="auto" ry="auto"/>')).toEqual(pixels(rect))
 expect(pixels(rect+'<ellipse cx="50" cy="50" rx="40" ry="0"/>')).toEqual(pixels(rect))
})
test('negative radius and dimensions remain rejected with a structured property error',()=>{
 for(const body of ['<ellipse rx="-1" ry="30"/>','<circle r="-1"/>','<rect width="-1" height="0"/>']) expect(()=>pixels(rect+body)).toThrow(/SVG (rx|r|width)/)
})
test('nested transformed siblings remain visually identical with skipped geometry',()=>{
 const group=(extra:string)=>`<g transform="translate(10 20) scale(0.75)"><rect width="40" height="40" fill="#ff0000"/>${extra}</g>`
 expect(pixels(group('<ellipse cx="10" cy="10" rx="0" ry="25"/>'))).toEqual(pixels(group('')))
})

test('regular filled rectangle remains opaque with expected RGB',()=>{const r=pixels(rect);expect([...r.slice((50*100+50)*4,(50*100+50)*4+4)]).toEqual([59,130,246,255])})
