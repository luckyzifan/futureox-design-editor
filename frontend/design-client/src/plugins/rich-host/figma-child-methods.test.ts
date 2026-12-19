import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

it('detects child operations on real Figma containers through normal property presence checks',async()=>{
  const manifest=parsePluginManifest({id:'control.child-presence',name:'Child presence',main:'code.js',api:'1.0.0',editorType:['figma']})
  const editor=new Editor(blank('Shape parent checking'))
  const replies:unknown[]=[]
  const main=`
    const frame=figma.createFrame(), rectangle=figma.createRectangle()
    const report = {
      frame:['children','appendChild','insertChild'].map(key=>key in frame),
      rectangle:['children','appendChild','insertChild'].map(key=>key in rectangle),
      page:['children','appendChild','insertChild'].map(key=>key in figma.currentPage),
      direct:typeof frame.appendChild,
      resize:['resize','resizeWithoutConstraints','rescale'].every(key => key in frame && key in rectangle),
    }
    if ('appendChild' in frame) frame.appendChild(rectangle)
    figma.ui.postMessage({...report, moved:rectangle.parent.id===frame.id})
  `
  try {
    const run=await openPlugin(editor,{manifest,main,ui:null},{onPostMessage:v=>replies.push(v)})
    run.close()
    expect(replies).toEqual([{frame:[true,true,true],rectangle:[false,false,false],page:[true,true,true],direct:'function',resize:true,moved:true}])
  } finally {editor.dispose()}
})
