// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type Paint } from './model'
import { PaintEditor } from './PaintEditor'
import { interfacePreference } from './interface-preference'
import { imagePixelMatrix } from './image-crop'
import { imageFillMode } from './image-editing'
import { VectorEngine } from './generated/design-kernel/design_kernel'
const sources = [
 {width:1,height:1,uri:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='},
 {width:2,height:1,uri:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQv8BD/kD/YURmXYAAAAASUVORK5CYII='},
]
for(const uiMode of ['figma','sketch'] as const) for(const natural of sources) {
 test(`#6138 ${uiMode} Fit rotates ${natural.width}:${natural.height} without cropping or drift`,async()=>{
  ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
  interfacePreference.set({locale:'en',uiMode})
  const width=400,height=200,doc=blank('Fit rotation'),rect=node('rectangle',0,0,width,height)
  const initial:Paint={...paint('#ffffff'),kind:'image',image:natural.uri,fit:'contain'}
  rect.fills=[initial];doc.nodes={[rect.id]:rect};doc.pages[0].children=[rect.id]
  const editor=new Editor(doc);editor.select([rect.id])
  const host=document.createElement('div');host.className='editor-shell';host.dataset.uiMode=uiMode;document.body.append(host)
  const root=createRoot(host);const kernel=new VectorEngine()
  const harness=()=>{const s=useSyncExternalStore(editor.subscribe,editor.panelSnapshot);return <PaintEditor editor={editor} nodeId={rect.id} value={s.doc.nodes[rect.id].fills[0]} maxImagePixels={4000000} onChange={next=>editor.update([rect.id],{fills:[next]},'Rotate image')}/>}
  const Harness=harness
  try{
   await act(async()=>root.render(<Harness/>))
   const rotate=()=>host.querySelector<HTMLButtonElement>('[data-testid="image-rotate-right"]')!
   for(let turn=1;turn<=4;turn++){
    expect(rotate()).toBeTruthy();expect(rotate().disabled).toBe(false)
    await act(async()=>rotate().click())
    const current=editor.state.doc.nodes[rect.id].fills[0]
    expect(current.transform).toBeDefined();expect(current.fit).toBe('contain')
    const pixels=imagePixelMatrix(current.transform!,width,height)
    const corners=[[0,0],[1,0],[1,1],[0,1]].map(([u,v])=>[pixels[0]*u+pixels[2]*v+pixels[4],pixels[1]*u+pixels[3]*v+pixels[5]])
    const left=Math.min(...corners.map(v=>v[0])),right=Math.max(...corners.map(v=>v[0]))
    const top=Math.min(...corners.map(v=>v[1])),bottom=Math.max(...corners.map(v=>v[1]))
    const sourceW=turn%2?natural.height:natural.width,sourceH=turn%2?natural.width:natural.height,scale=Math.min(width/sourceW,height/sourceH)
    expect(right-left).toBeCloseTo(sourceW*scale,6);expect(bottom-top).toBeCloseTo(sourceH*scale,6)
    expect((left+right)/2).toBeCloseTo(width/2,6);expect((top+bottom)/2).toBeCloseTo(height/2,6)
    expect(imageFillMode(current)).toBe('fit')
    if(turn===1){
      kernel.load_document(JSON.stringify(editor.state.doc))
      const rgba=kernel.render_rgba(JSON.stringify({pageId:editor.state.page,width,height,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'figma'}))
      expect(rgba[(100*width+200)*4+3]).toBeGreaterThan(0)
      expect(rgba[(100*width+5)*4+3]).toBe(0)
    }
   }
   await act(async()=>editor.undo());expect(editor.state.doc.nodes[rect.id].fills[0].transform).toBeDefined()
   await act(async()=>editor.redo());expect(imageFillMode(editor.state.doc.nodes[rect.id].fills[0])).toBe('fit')
  }finally{kernel.free();await act(async()=>root.unmount());editor.dispose();host.remove();interfacePreference.reset()}
 })
}
