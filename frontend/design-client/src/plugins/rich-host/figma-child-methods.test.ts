import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { buildSketchPluginBundle, openPlugin, parsePluginManifest } from './index'

it('detects child operations on real Figma containers through normal property presence checks',async()=>{
  const manifest=parsePluginManifest({id:'control.child-presence',name:'Child presence',main:'code.js',api:'1.0.0',editorType:['figma']})
  const editor=new Editor(blank('Shape parent checking'))
  const replies:unknown[]=[]
  const main=`
    const frame=figma.createFrame(), rectangle=figma.createRectangle(), text=figma.createText(), ellipse=figma.createEllipse()
    const report = {
      frame:['children','appendChild','insertChild'].map(key=>key in frame),
      rectangle:['children','appendChild','insertChild'].map(key=>key in rectangle),
      absentOnLeaves:[rectangle,text,ellipse].map(n=>n.children===undefined && !('children' in n)),
      hasEmptyFrame:Array.isArray(frame.children) && frame.children.length===0,
      page:['children','appendChild','insertChild'].map(key=>key in figma.currentPage),
      direct:typeof frame.appendChild,
      resize:['resize','resizeWithoutConstraints','rescale'].every(key => key in frame && key in rectangle),
    }
    if ('appendChild' in frame) frame.appendChild(rectangle)
    figma.ui.postMessage({...report, moved:rectangle.parent.id===frame.id && frame.children.length===1 && frame.children[0]===rectangle})
  `
  try {
    const run=await openPlugin(editor,{manifest,main,ui:null},{onPostMessage:v=>replies.push(v)})
    run.close()
    expect(replies).toEqual([{frame:[true,true,true],rectangle:[false,false,false],absentOnLeaves:[true,true,true],hasEmptyFrame:true,page:[true,true,true],direct:'function',resize:true,moved:true}])
  } finally {editor.dispose()}
})

it('preserves internal Sketch adapter reads of empty leaf arrays', async () => {
  const editor = new Editor(blank('Sketch leaf children'))
  const replies: unknown[] = []
  const bundle = buildSketchPluginBundle(
    {identifier:'control.sketch.children',commands:[{identifier:'read',name:'Read',script:'code.js'}]},
    new Map([['code.js', `
      function onRun() {
        const r=figma.createRectangle()
        const frame=figma.createFrame()
        frame.appendChild(r)
        figma.ui.postMessage({leafLength:r.children.length,containerLength:frame.children.length})
      }
    `]]),
  )
  try {
    const run = await openPlugin(editor, bundle, { onPostMessage:v=>replies.push(v) })
    run.close()
    expect(replies).toEqual([{leafLength:0,containerLength:1}])
  } finally { editor.dispose() }
})
