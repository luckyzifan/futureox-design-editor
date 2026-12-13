import { useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Editor } from './engine'
import { createPresetFrame, frameCategories, framePresets } from './frame-presets'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { usePropertyText } from './property-interface-messages'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import './sketch-variants.css'

export function SketchTemplateBrowser({editor,graphic,children}:{editor:Editor;graphic:boolean;children:ReactNode}) {
  const {locale}=usePropertyText(), en=locale==='en'
  const [selected,setSelected]=useState('builtin')
  const doc=useSyncExternalStore(editor.subscribe,()=>editor.authoredDocument)
  const items=sketchTemplates(doc,graphic)
  const catalogs=new Set(items.map(t=>t.library??'local'))
  const current=catalogs.has(selected)?selected:'builtin'
  return <>
    {catalogs.size>0 && <select className="sketch-template-library" aria-label={en?'Template Library':'模板资源库'}
      value={current} onChange={event=>setSelected(event.currentTarget.value)}>
      <option value="builtin">{en?'Default templates':'默认模板'}</option>
      {catalogs.has('local')&&<option value="local">{en?'Current Document':'当前文档'}</option>}
      {[...catalogs].filter(id=>id!=='local').map(id=><option key={id} value={id}>{doc.designSystem!.libraries[id].name}</option>)}
    </select>}
    {current==='builtin' ? children : <section className="sketch-frame-template-list">
      {items.filter(t=>(t.library??'local')===current).map(({node})=>
        <button key={node.id} type="button" data-template-source={node.id} onClick={()=>placeSketchTemplate(editor,node.id)}>
          <span>{node.name}</span><small>{node.width} × {node.height}</small>
        </button>)}
    </section>}
  </>
}

export function SketchFrameTemplates({editor}:{editor:Editor}) {
  const {tr}=usePropertyText()
  const title=tr('画框模板')
  const {tr:category}=useProfessionalDialogText()
  return <aside className="inspector" aria-label={title}>
    <div className="panel-tabs"><b>{title}</b></div>
    <div className="inspector-scroll">
      <SketchTemplateBrowser editor={editor} graphic={false}>
        {Object.entries(frameCategories).map(([id,label])=><section key={id} className="sketch-frame-template-list">
          <h3>{category(label)}</h3>
          {framePresets.filter(p=>p.category===id).map(p=><button key={p.id} type="button" onClick={()=>{
            const result=createPresetFrame(editor,p)
            if(result.ok)editor.set({tool:'select'})
            else editor.notify(tr(result.error??'画板未创建'))
          }}><span>{p.name}</span><small>{p.width} × {p.height}</small></button>)}
        </section>)}
      </SketchTemplateBrowser>
    </div>
  </aside>
}
