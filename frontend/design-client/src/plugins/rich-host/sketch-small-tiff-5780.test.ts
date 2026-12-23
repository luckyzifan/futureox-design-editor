import {expect,test} from 'vitest'
import {blank,node,paint,defaultLayout} from '../../model'
import {defaultColorSettings} from '../../color'
import {localSketchSmallTiff} from './sketch-small-tiff'
function fixture(){const d=blank('local TIFF'),r=node('rectangle',100,40,100,100);d.nodes[r.id]=r;d.pages[0].children=[r.id];return {d,r}}
test('local TIFF is an actual byte buffer and does not mutate authored state',()=>{
 const {d,r}=fixture();const before=JSON.stringify(d),bytes=localSketchSmallTiff(d,r.id,1.28)
 expect([[73,73,42,0],[77,77,0,42]]).toContainEqual([...bytes.slice(0,4)]);expect(bytes.byteLength).toBeGreaterThan(128*128*4);expect(JSON.stringify(d)).toBe(before)
})
test.each(['oversize','nan','unknown','text','image','scaled','bound','grid','managed color','mask','too many nodes'] as const)('unsupported local TIFF fails safely: %s',kind=>{
 const {d,r}=fixture();let id=r.id,scale:unknown=1
 if(kind==='oversize')scale=3
 if(kind==='nan')scale=NaN
 if(kind==='unknown')id='missing'
 if(kind==='text')r.kind='text'
 if(kind==='image')r.fills=[{...paint('#ff0000'),kind:'image',image:'resource'}]
 if(kind==='scaled')r.transform=[2,0,0,1,100,40]
 if(kind==='bound')r.bindings={opacity:'var'}
 if(kind==='grid')r.layout={...defaultLayout(),mode:'grid'}
 if(kind==='managed color')d.colorManagement=defaultColorSettings()
 if(kind==='mask')r.mask=true
 if(kind==='too many nodes'){r.kind='group';r.fills=[];r.children=Array.from({length:64},()=>{const n=node('rectangle',0,0,1,1);d.nodes[n.id]=n;return n.id})}
 const before=JSON.stringify(d);expect(()=>localSketchSmallTiff(d,id,scale)).toThrow();expect(JSON.stringify(d)).toBe(before)
})
