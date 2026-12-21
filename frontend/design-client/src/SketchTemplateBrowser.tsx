import { useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Editor } from './engine'
import { createPresetFrame, filterFramePresets, frameCategories, sketchFrameCategories } from './frame-presets'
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

/** Right-inspector preset browser for the armed Frame/Artboard tool. Sketch
 * keeps its document template-library wrapper; Figma shows the device catalogue. */
export function SketchFrameTemplates({editor}:{editor:Editor}) {
  const {locale,uiMode,tr}=usePropertyText()
  const title=tr('画框模板')
  const {tr:category}=useProfessionalDialogText()
  const [query,setQuery]=useState(''), [swap,setSwap]=useState(false)
  const en = locale === 'en'
  const presets = filterFramePresets(query, 'all', uiMode)
  const categories = uiMode === 'sketch' ? sketchFrameCategories : frameCategories
  const lists = Object.entries(categories).flatMap(([id,label])=>{
    const matches=presets.filter(p=>p.category===id)
    return matches.length ? [<section key={id} className="sketch-frame-template-list" data-frame-category={id}>
      <h3>{category(label)}</h3>
      {matches.map(p=><button key={p.id} type="button" onClick={()=>{
        const result=createPresetFrame(editor, swap ? {...p,width:p.height,height:p.width} : p)
        if(result.ok)editor.set({tool:'select'})
        else editor.notify(tr(result.error??'画板未创建'))
      }}><span>{p.name}</span><small>{swap?p.height:p.width} × {swap?p.width:p.height}</small></button>)}
    </section>] : []
  })
  return <aside className="inspector" aria-label={title}>
    <div className="panel-tabs"><b>{title}</b></div>
    <div className="inspector-scroll">
      <div className="sketch-frame-template-tools">
        <input aria-label={en ? 'Search frame presets' : '搜索画框预设'} placeholder={en ? 'Search name or size' : '搜索名称或尺寸'}
          value={query} onChange={event=>setQuery(event.target.value)}
          onKeyDown={event=>{ if(event.key==='ArrowDown' && presets.length){event.preventDefault(); event.currentTarget.parentElement?.parentElement?.querySelector<HTMLButtonElement>('.sketch-frame-template-list button')?.focus()} }}/>
        <label><input type="checkbox" checked={swap} onChange={event=>setSwap(event.target.checked)}/>{en ? 'Swap orientation' : '交换横竖方向'}</label>
      </div>
      {uiMode === 'sketch'
        ? <SketchTemplateBrowser editor={editor} graphic={false}>{lists}</SketchTemplateBrowser>
        : lists}
    </div>
  </aside>
}
