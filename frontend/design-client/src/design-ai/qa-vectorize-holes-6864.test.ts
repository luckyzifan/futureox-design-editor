import { expect, test } from 'vitest'
import { vectorizeBitmap } from './bitmap-vectorize'
import { importSvgArtifact } from '../import-svg-artifact'
import { VectorEngine } from '../generated/design-kernel/design_kernel'

const width=40,height=32
type Pixel = [number,number,number,number]
const red:Pixel=[220,16,30,255], blue:Pixel=[10,75,240,255], empty:Pixel=[0,0,0,0]
const box=(x:number,y:number,l:number,t:number,r:number,b:number)=>x>=l&&x<r&&y>=t&&y<b
const scenes: Array<{ name:string;color:(x:number,y:number)=>Pixel }>=[
  { name:'ring',color:(x,y)=>box(x,y,2,2,28,26)&&!box(x,y,8,8,22,20)?red:empty },
  { name:'ring with same-color island',color:(x,y)=>box(x,y,2,2,28,26)&&(!box(x,y,8,8,22,20)||box(x,y,12,12,18,16))?red:empty },
  { name:'two holes',color:(x,y)=>box(x,y,2,2,38,30)&&!box(x,y,6,6,16,26)&&!box(x,y,24,6,34,26)?red:empty },
  { name:'other-color inset',color:(x,y)=>box(x,y,2,2,28,26)?box(x,y,8,8,22,20)?box(x,y,12,12,18,16)?blue:empty:red:empty },
  { name:'solid negative control',color:(x,y)=>box(x,y,2,2,28,26)?red:empty },
  { name:'disjoint negative control',color:(x,y)=>box(x,y,2,2,10,12)||box(x,y,24,16,36,26)?red:empty },
]
for(const scene of scenes) test(`#6864 SVG trace exact CPU pixel parity: ${scene.name}`,()=>{
  const data=new Uint8ClampedArray(width*height*4)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)data.set(scene.color(x,y),(y*width+x)*4)
  const result=vectorizeBitmap({width,height,data},{mode:'color',maxColors:3,tolerance:0})
  expect(result.pathCount).toBe(result.groups.reduce((n,g)=>n+g.contours.length,0))
  expect(result.svg).not.toBe('')
  const imported=importSvgArtifact(new TextEncoder().encode(result.svg),'svg')
  const doc=imported.document
  const k=new VectorEngine()
  try{
    k.load_document(JSON.stringify(doc))
    const actual=k.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width,height,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))
    let difference=0
    for(let i=0;i<actual.length;i+=4)if(actual[i+3]!==data[i+3]||(data[i+3]!==0&&[0,1,2].some(j=>actual[i+j]!==data[i+j])))difference++
    console.log(scene.name,'pixel difference',difference,'/',width*height)
    expect(difference).toBe(0)
  }finally{k.free()}
})
