import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'
import { previewLibrarySwaps, replaceLibraryInstances } from './sketch-library-replacement'
import './sketch-variants.css'

type Session={base:DesignDocument;selection:string[]}
const messages={
  missing:['无对应组件或变体','No matching component or variant'],
  ambiguous:['存在多个匹配项','Ambiguous match'],
  unavailable:['图层或来源不可用','Layer or source unavailable'],
  incompatible:['覆写或插槽不兼容','Incompatible overrides or slots'],
}

export function SketchLibraryReplacement({editor}:{editor:Editor}) {
  const {uiMode,locale}=useInterfacePreferences()
  const [session,setSession]=useState<Session>()
  if(uiMode!=='sketch' || Object.keys(editor.authoredDocument.designSystem?.libraries??{}).length<2) return null
  return <>
    <button className="dialog-btn" type="button" aria-haspopup="dialog" onClick={()=>{
      if(commitPendingEdits(editor)) setSession({base:editor.authoredDocument,selection:[...editor.state.selection]})
    }}>{locale==='en'?'Replace Library Components…':'替换组件库实例…'}</button>
    {session && <LibraryPreview {...session} editor={editor} close={()=>setSession(undefined)}/>}
  </>
}

function LibraryPreview({editor,base,selection,close}:Session & {editor:Editor;close:()=>void}) {
  const en=useInterfacePreferences().locale==='en'
  const label=(zh:string,english:string)=>en?english:zh
  const title=label('替换组件库实例','Replace Library Components')
  const dialog=useRef<HTMLElement>(null),input=useRef<HTMLSelectElement>(null)
  useModalOwnership(dialog,input)
  const libs=Object.entries(base.designSystem!.libraries)
  const [from,setFrom]=useState(()=>libs.find(([,lib])=>selection.some(id=>
    Object.values(lib.nodeMap).includes(base.nodes[id]?.instance?.componentId ?? '')))?.[0] ?? libs[0][0])
  const [to,setTo]=useState(()=>libs.find(([id])=>id!==from)![0])
  const [only,setOnly]=useState(!!selection.length)
  const [preserve,setPreserve]=useState(true)
  const [excluded,setExcluded]=useState(new Set<string>())
  const [error,setError]=useState('')
  const rows=useMemo(()=>previewLibrarySwaps(base,from,to,only?selection:undefined),[base,from,to,only,selection])
  const selected=rows.filter(row=>row.to && !excluded.has(row.id))
  const options=libs.map(([id,lib])=><option key={id} value={id}>
    {lib.name} · v{lib.version}{libs.some(([other,v])=>id!==other && lib.name===v.name)?' · '+id:''}
  </option>)
  return createPortal(<div className="modal-backdrop sketch-library-backdrop" onPointerDown={e=>{
    e.stopPropagation()
    if(e.target===e.currentTarget)close()
  }}>
    <section role="dialog" aria-label={title} aria-modal="true" tabIndex={-1} ref={dialog}
      className="remote-modal sketch-library-preview" onKeyDown={event=>modalKeyDown(event,close)}>
      <h2>{title}</h2>
      <p>{label('替换文档内所选的组件实例。未勾选的实例、样式、颜色和库文件保持不变。',
        'Replace the checked instances in this document. Unchecked instances, styles, colors and library files stay unchanged.')}</p>
      <label>{label('来源组件库','Source Library')}
        <select value={from} ref={input} onChange={event=>{
          const value=event.currentTarget.value
          setFrom(value); if(to===value)setTo(from); setExcluded(new Set())
        }}>{options}</select>
      </label>
      <label>{label('目标组件库','Replacement Library')}
        <select value={to} onChange={event=>{setTo(event.currentTarget.value);setExcluded(new Set())}}>
          {options.filter(option=>option.props.value!==from)}
        </select>
      </label>
      <label>{label('替换范围','Scope')}
        <select value={only?'selection':'all'} onChange={event=>setOnly(event.currentTarget.value==='selection')}>
          <option value="all">{label('整个文档','All Pages')}</option>
          <option value="selection" disabled={!selection.length}>{label('当前所选图层','Selected Layers')}</option>
        </select>
      </label>
      <label className="check-row"><input type="checkbox" checked={preserve} onChange={e=>setPreserve(e.target.checked)}/>
        {label('保留实例尺寸','Preserve dimensions')}</label>
      <div className="sketch-library-matches">{rows.map(row=>
        <label key={row.id} data-replace-library-id={row.id} title={row.id}>
          <input type="checkbox" disabled={!row.to} checked={!!row.to && !excluded.has(row.id)} onChange={e=>{
            const copy=new Set(excluded)
            if(e.target.checked)copy.delete(row.id)
            else copy.add(row.id)
            setExcluded(copy)
          }}/>
          <span><strong>{base.pages.find(p=>p.id===row.page)?.name} / {base.nodes[row.id].name}</strong>
            <small>{row.label}</small></span>
          {row.problem && <small role="status">{messages[row.problem][en?1:0]}</small>}
        </label>)}</div>
      <p role="status">{rows.length ? label(`将替换 ${selected.length} 个实例，保留 ${rows.length-selected.length} 个实例。`,
        `Replace ${selected.length} and keep ${rows.length-selected.length}.`)
        : label('此范围内没有来源库的实例。','No instances from this library in the selected scope.')}</p>
      {error && <p role="alert">{error}</p>}
      <div className="remote-actions">
        <button type="button" onClick={close}>{label('取消','Cancel')}</button>
        <button className="primary" type="button" disabled={!selected.length} onClick={()=>{
          if(replaceLibraryInstances(editor,base,from,to,selected,only?selection:undefined,preserve)) close()
          else setError(label('文档已更改或组件无法替换。请重新打开预览。','The document changed or the replacement failed. Reopen the preview.'))
        }}>{label('替换','Replace')}</button>
      </div>
    </section>
  </div>,document.body)
}
