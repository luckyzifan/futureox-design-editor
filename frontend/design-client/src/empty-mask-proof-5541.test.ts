import {readFileSync} from 'node:fs'
import {expect,test} from 'vitest'
import {Editor} from './engine'
import {VectorEngine} from './generated/design-kernel/design_kernel'
import {blank,node,paint,defaultTextStyle} from './model'
import {isEmptyLeafAlphaMask} from './mask-coverage'
test('full CPU region coverage for empty vs nonempty group/text alpha mask source',()=>{
 const result=[]
 for(const kind of ['group','text'] as const)for(const variant of ['empty','transparent','content'] as const){
  const d=blank(),outer=node('group',0,0,64,64),mask=node(kind,0,0,64,64),red=node('rectangle',0,0,64,64)
  mask.mask=mask.locked=true;red.fills=[paint('#ff0000')];outer.children=[mask.id,red.id]
  d.nodes={[outer.id]:outer,[mask.id]:mask,[red.id]:red};d.pages[0].children=[outer.id]
  if(kind==='group'){
   if(variant==='transparent') mask.fills=[{...paint('#ffffff'),opacity:0}]
   if(variant==='content'){const content=node('rectangle',0,0,64,64);content.fills=[paint('#ffffff')];mask.children=[content.id];d.nodes[content.id]=content}
  }else{
   mask.textStyle={...defaultTextStyle(),wrap:false}
   mask.text=variant==='empty'?'':'ABC'
   mask.fills=[{...paint('#ffffff'),opacity:variant==='transparent'?0:1}]
  }
  const core=new VectorEngine(),e=new Editor(d)
  try{
   core.load_font(readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url)))
   core.load_document(JSON.stringify(e.state.doc))
   const rgba=core.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:64,height:64,transparent:true,view:{x:0,y:0,zoom:1}}))
   let max=0,count=0;for(let i=3;i<rgba.length;i+=4){max=Math.max(max,rgba[i]);if(rgba[i]>0)count++}
   const hit=e.hit({x:25,y:25},true)===red.id
   result.push({kind,variant,max,count,hit})
  }finally{core.free();e.dispose()}
 }
 console.log('MASK_EMPTY_FULL_CPU',JSON.stringify(result))
 expect(result.find(x=>x.kind==='group'&&x.variant==='empty')?.max).toBe(0)
 expect(result.find(x=>x.kind==='text'&&x.variant==='empty')?.max).toBe(0)
 expect(result.find(x=>x.kind==='group'&&x.variant==='content')?.max).toBe(255)
 expect(result.find(x=>x.kind==='text'&&x.variant==='content')?.max).toBeGreaterThan(0)
 expect(result.map(row=>row.hit)).toEqual([false,false,true,false,false,true])
})

test('unknown rich text, effects, children and modes retain existing fallback',()=>{
 const m=node('text',0,0,64,64);m.mask=true;m.text='ABC';m.fills=[{...paint(),opacity:0}]
 expect(isEmptyLeafAlphaMask(m)).toBe(true)
 expect(isEmptyLeafAlphaMask({...m,textRuns:[{start:0,end:3,color:'#ffffff'}]})).toBe(false)
 expect(isEmptyLeafAlphaMask({...m,textStyle:{...defaultTextStyle(),list:'bullet'}})).toBe(false)
 expect(isEmptyLeafAlphaMask({...m,styleRefs:{fills:'local'}})).toBe(false)
 expect(isEmptyLeafAlphaMask({...m,maskType:'luminance'})).toBe(false)
 expect(isEmptyLeafAlphaMask({...m,kind:'group',children:[node('rectangle').id]})).toBe(false)
 expect(isEmptyLeafAlphaMask({...m,fills:[]})).toBe(false)
})
