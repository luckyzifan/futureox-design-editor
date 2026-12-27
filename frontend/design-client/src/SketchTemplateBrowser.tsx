import { SketchSelect } from './SketchSelect'
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { createPresetFrame, filterFramePresets, frameCategories, sketchFrameCategories } from './frame-presets'
import { isPlainKey } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { usePropertyText } from './property-interface-messages'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import { sketchTemplatePreview } from './sketch-template-preview'
import { sketchLibraryDisabled, sketchLibraryName } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { figmaTemplateSectionLabels, figmaTemplateSummaries, insertFigmaTemplate } from './figma-templates'
import './sketch-variants.css'


function TemplateItem({editor,doc,node,swap}:{editor:Editor;doc:import('./model').DesignDocument;node:import('./model').DesignNode;swap:boolean}) {
  const readOnly = useEditorReadOnly(editor)
  const preview=useMemo(()=>{
    try { return sketchTemplatePreview(doc,node) } catch { return undefined }
  },[doc,node])
  return <button type="button" data-template-source={node.id} data-template-has-preview={preview?'true':undefined}
    disabled={readOnly} onClick={()=>{ if (!editor.readOnly) placeSketchTemplate(editor,node.id,{swap}) }}>
    {preview && <span className="sketch-template-preview" data-template-preview={node.id} data-template-preview-frame={preview.frameId}>
      <img src={preview.url} alt="" draggable={false}/>
    </span>}
    <span className="sketch-template-name">{node.name}</span><small>{swap?node.height:node.width} × {swap?node.width:node.height}</small>
  </button>
}

export function SketchTemplateBrowser({editor,graphic,query='',swap=false,children}:{editor:Editor;graphic:boolean;query?:string;swap?:boolean;children:ReactNode}) {
  const {locale}=usePropertyText(), en=locale==='en'
  const [selected,setSelected]=useState('builtin')
  const doc=useSyncExternalStore(editor.subscribe,()=>editor.authoredDocument)
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const items=sketchTemplates(doc,graphic).filter(t=>!t.library||!sketchLibraryDisabled(t.library))
  const catalogs=new Set(items.map(t=>t.library??'local'))
  const current=catalogs.has(selected)?selected:'builtin'
  const terms=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const filtered=current==='builtin' ? [] : items.filter(t=>{
    if ((t.library??'local')!==current) return false
    if (!terms.length) return true
    const w=swap?t.node.height:t.node.width, h=swap?t.node.width:t.node.height
    const haystack=`${t.node.name} ${w} ${h} ${t.node.width} ${t.node.height}`.toLocaleLowerCase()
    return terms.every(term=>haystack.includes(term))
  })
  return <>
    {catalogs.size>0 && <SketchSelect className="sketch-template-library" aria-label={en?'Template Library':'模板资源库'}
      value={current} onChange={event=>setSelected(event.currentTarget.value)}>
      <option value="builtin">{en?'Default templates':'默认模板'}</option>
      {catalogs.has('local')&&<option value="local">{en?'Current Document':'当前文档'}</option>}
      {[...catalogs].filter(id=>id!=='local').map(id=><option key={id} value={id}>{sketchLibraryName(doc,id)}</option>)}
    </SketchSelect>}
    {current==='builtin' ? children : <section className="sketch-frame-template-list">
      {filtered.map(({node})=>
        <TemplateItem key={node.id} editor={editor} doc={doc} node={node} swap={swap}/>)}
      {!filtered.length && <p className="sketch-template-empty">{en?'No matching templates':'没有匹配的模板'}</p>}
    </section>}
  </>
}

/** Right-inspector preset browser for the armed Frame/Artboard tool. Sketch
 * keeps its document template-library wrapper; Figma shows the device catalogue. */
export function SketchFrameTemplates({editor}:{editor:Editor}) {
  const {locale,uiMode,tr}=usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const title=tr('画框模板')
  const {tr:category}=useProfessionalDialogText()
  const [query,setQuery]=useState(''), [swap,setSwap]=useState(false)
  const en = locale === 'en'
  const figmaTemplates = uiMode === 'figma'
    ? figmaTemplateSummaries(locale).filter(item => {
        const needle = query.trim().toLocaleLowerCase()
        return !needle || item.name.toLocaleLowerCase().includes(needle) || item.description.toLocaleLowerCase().includes(needle)
      })
    : []
  const figmaLabels = figmaTemplateSectionLabels(locale)
  const presets = filterFramePresets(query, 'all', uiMode)
  const categories = uiMode === 'sketch' ? sketchFrameCategories : frameCategories
  const lists = Object.entries(categories).flatMap(([id,label])=>{
    const matches=presets.filter(p=>p.category===id)
    return matches.length ? [<section key={id} className="sketch-frame-template-list" data-frame-category={id}>
      <h3>{category(label)}</h3>
      {matches.map(p=><button key={p.id} type="button" disabled={readOnly} onClick={()=>{
        if (editor.readOnly) return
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
          onKeyDown={event=>{ if(isPlainKey(event) && event.key==='ArrowDown'){const first=event.currentTarget.parentElement?.parentElement?.querySelector<HTMLButtonElement>('.sketch-frame-template-list button:not(:disabled)'); if(first){event.preventDefault(); first.focus()}} }}/>
        <label><input type="checkbox" checked={swap} onChange={event=>setSwap(event.target.checked)}/>{en ? 'Swap orientation' : '交换横竖方向'}</label>
      </div>
      {uiMode === 'sketch'
        ? <SketchTemplateBrowser editor={editor} graphic={false} query={query} swap={swap}>{lists}</SketchTemplateBrowser>
        : <>
          {lists}
          {figmaTemplates.length > 0 && <section className="sketch-frame-template-list figma-template-library" data-testid="figma-template-browser" data-frame-category="templates">
            <h3>{figmaLabels.library}</h3>
            {figmaTemplates.map(item => <button key={item.id} type="button" data-figma-template={item.id} disabled={readOnly}
              onClick={() => {
                if (editor.readOnly) return
                try {
                  if (!insertFigmaTemplate(editor, item.id, { locale })) editor.notify(tr('模板未创建'))
                  else editor.set({ tool: 'select' })
                } catch (error) {
                  const message = error instanceof Error && error.message ? error.message : tr('模板未创建')
                  editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
                }
              }}>
              <span>{item.name}</span><small>{item.description}</small>
            </button>)}
          </section>}
        </>}
    </div>
  </aside>
}
