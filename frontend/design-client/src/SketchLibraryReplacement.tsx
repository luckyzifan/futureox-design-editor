import { SketchSelect } from './SketchSelect'
import { useMemo, useRef, useState } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'
import { libraryRowKey, previewLibraryResources, replaceLibraryInstances, replaceSingleLibraryWithPackage, type LibraryKind } from './sketch-library-replacement'
import { prepareSketchLibraryFile, libraryMessage } from './sketch-library-operations'
import { registerLibrarySource } from './sketch-library-links'
import { useProfessionalDialogText } from './professional-dialog-messages'
import './sketch-variants.css'

export type LibrarySession={base:DesignDocument;selection:string[];scope?:'all'|'selection'}
const messages={
  missing:['无对应组件或变体','No matching component or variant'],
  ambiguous:['存在多个匹配项','Ambiguous match'],
  unavailable:['图层或来源不可用','Layer or source unavailable'],
  incompatible:['覆盖或插槽不兼容','Incompatible overrides or slots'],
}

export function SingleLibraryReplacement({editor,base,onDone}:{editor:Editor;base:DesignDocument;onDone?:()=>void}) {
  const {locale,tr}=useProfessionalDialogText()
  const picker=useRef<HTMLInputElement>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const id=Object.keys(base.designSystem?.libraries??{})[0]
  if(!id) return null
  const replace=async(file:File)=>{
    setBusy(true);setError('');setNotice('')
    try{
      const prepared=await prepareSketchLibraryFile(editor,file,locale)
      if(editor.authoredDocument!==base) throw new Error(libraryMessage(locale,'文档已更改，请重新打开替换','The document changed. Reopen the replacement.'))
      if(!replaceSingleLibraryWithPackage(editor,base,id,prepared.package))
        throw new Error(libraryMessage(locale,'文档已更改或组件库资源无法替换','The document changed or library resources could not be replaced.'))
      registerLibrarySource(editor,prepared.package.id,file,undefined,prepared.package)
      setNotice(tr('组件库已替换'))
      onDone?.()
    }catch(reason){
      setError(tr(reason instanceof Error?reason.message:String(reason)))
    }finally{setBusy(false)}
  }
  return <span className="sketch-library-single-replace">
    <button className="dialog-btn" type="button" disabled={busy} aria-haspopup="dialog" onClick={()=>picker.current?.click()}>
      {tr('替换组件库文件…')}
    </button>
    <HostFileInput ref={picker} hidden accept=".sketch,.fdlib,.fig,.fd" aria-label={tr('选择替换的组件库文件')}
      onFiles={files=>{const file=files[0];if(file)void replace(file)}}/>
    {notice&&<span role="status">{notice}</span>}
    {error&&<span role="alert">{error}</span>}
  </span>
}

export function SketchLibraryReplacement({editor}:{editor:Editor}) {
  const {uiMode,locale}=useInterfacePreferences()
  const [session,setSession]=useState<LibrarySession>()
  const libraries=Object.keys(editor.authoredDocument.designSystem?.libraries??{})
  if(uiMode!=='sketch' || libraries.length<1) return null
  if(libraries.length<2) return <SingleLibraryReplacement editor={editor} base={editor.authoredDocument}/>
  return <>
    <button className="dialog-btn" type="button" aria-haspopup="dialog" onClick={()=>{
      if(commitPendingEdits(editor)) setSession({base:editor.authoredDocument,selection:[...editor.state.selection]})
    }}>{locale==='en'?'Replace Library Components…':'替换组件库实例…'}</button>
    {session && <LibraryPreview {...session} editor={editor} close={()=>setSession(undefined)}/>}
  </>
}

export function LibraryPreview(props:LibrarySession & {editor:Editor;close:()=>void}) {
  const {locale}=useInterfacePreferences()
  const text=(zh:string,english:string)=>{if(locale==='en')return english;return zh}
  const libraryCount=Object.keys(props.base.designSystem?.libraries??{}).length
  if(libraryCount<2) return createPortal(<div className="modal-backdrop sketch-library-backdrop"><section role="dialog" aria-modal="true" className="remote-modal sketch-library-preview">
    <h2>{text('替换组件库','Replace Library')}</h2>
    <SingleLibraryReplacement editor={props.editor} base={props.base} onDone={props.close}/>
    <div className="remote-actions"><button type="button" onClick={props.close}>{text('取消','Cancel')}</button></div>
  </section></div>,document.body)
  return <MultiLibraryPreview {...props}/>
}

function MultiLibraryPreview({editor,base,selection,scope,close}:LibrarySession & {editor:Editor;close:()=>void}) {
  const en=useInterfacePreferences().locale==='en'
  const label=(zh:string,english:string)=>en?english:zh
  const [kind,setKind]=useState<LibraryKind>(scope ? 'all' : 'symbol')
  const title=scope==='all' ? label('替换组件库','Replace Library')
    : scope==='selection' ? label('替换所选项目的组件库','Replace Library for Selected Items')
    : label('替换组件库实例','Replace Library Components')
  const dialog=useRef<HTMLElement>(null),input=useRef<HTMLSelectElement>(null)
  useModalOwnership(dialog,input)
  const libs=Object.entries(base.designSystem!.libraries)
  const [from,setFrom]=useState(()=>libs.find(([source,lib])=>selection.some(id=>{
    const n=base.nodes[id]
    return n && (Object.values(lib.nodeMap).includes(n.instance?.componentId ?? '') ||
      Object.values({...n.styleRefs,...n.bindings}).some(key=>key.startsWith(source+'/')))
  }))?.[0] ?? libs[0][0])
  const [to,setTo]=useState(()=>libs.find(([id])=>id!==from)![0])
  const [only,setOnly]=useState(scope ? scope==='selection' : !!selection.length)
  const [preserve,setPreserve]=useState(true)
  const [excluded,setExcluded]=useState(new Set<string>())
  const [error,setError]=useState('')
  const rows=useMemo(()=>previewLibraryResources(base,from,to,kind,only?selection:undefined),[base,from,to,kind,only,selection])
  const selected=rows.filter(row=>row.to && !excluded.has(libraryRowKey(row)))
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
      <p>{label('只替换已勾选且有唯一匹配的项目。组件库文件保持不变。',
        'Only checked items with one match will change. Library files stay untouched.')}</p>
      <label>{label('组件类型','Component type')}
        <SketchSelect value={kind} onChange={e=>setKind(e.currentTarget.value as LibraryKind)}>
          <option value="all">{label('所有组件','All Components')}</option>
          <option value="symbol">{label('组件实例','Symbols')}</option>
          <option value="layer">{label('图层样式','Layer Styles')}</option>
          <option value="text">{label('文字样式','Text Styles')}</option>
          <option value="color">{label('颜色变量','Color Variables')}</option>
        </SketchSelect>
      </label>
      <label>{label('来源组件库','Source Library')}
        <SketchSelect value={from} ref={input} onChange={event=>{
          const value=event.currentTarget.value
          setFrom(value); if(to===value)setTo(from); setExcluded(new Set())
        }}>{options}</SketchSelect>
      </label>
      <label>{label('目标组件库','Replacement Library')}
        <SketchSelect value={to} onChange={event=>{setTo(event.currentTarget.value);setExcluded(new Set())}}>
          {options.filter(option=>option.props.value!==from)}
        </SketchSelect>
      </label>
      <label>{label('替换范围','Scope')}
        <SketchSelect value={only?'selection':'all'} onChange={event=>setOnly(event.currentTarget.value==='selection')}>
          <option value="all">{label('整个文档','All Pages')}</option>
          <option value="selection" disabled={!selection.length}>{label('当前所选图层','Selected Layers')}</option>
        </SketchSelect>
      </label>
      {(kind==='symbol'||kind==='all' && rows.some(r=>!r.kind)) && <label className="check-row"><input type="checkbox" checked={preserve} onChange={e=>setPreserve(e.target.checked)}/>
        {label('保留实例尺寸','Preserve dimensions')}</label>}
      <div className="sketch-library-matches">{rows.map(row => {
        const pageName = base.pages.find(p => p.id === row.page)?.name ?? ''
        const nodeName = base.nodes[row.id]?.name ?? ''
        const rowTitle = `${pageName} / ${nodeName}${row.label ? ' · ' + row.label : ''}`
        return <label key={libraryRowKey(row)} data-replace-library-kind={row.kind??'symbol'} data-replace-library-id={row.id} title={rowTitle}>
          <input type="checkbox" disabled={!row.to} checked={!!row.to && !excluded.has(libraryRowKey(row))} onChange={e=>{
            const copy=new Set(excluded)
            if(e.target.checked)copy.delete(libraryRowKey(row))
            else copy.add(libraryRowKey(row))
            setExcluded(copy)
          }}/>
          <span><strong>{pageName} / {nodeName}</strong>
            <small>{row.kind==='layer' ? label('图层样式','Layer Style')+' · ' : row.kind==='text'
              ? label('文字样式','Text Style')+' · ' : row.kind==='color' ? label('颜色变量','Color Variable')+' · ' : ''}{row.label}</small></span>
          {row.problem && <small role="status">{messages[row.problem][en?1:0]}</small>}
        </label>
      })}</div>
      <p role="status">{rows.length ? label(`将替换 ${selected.length} 个${kind==='symbol'?'实例':'项目'}，保留 ${rows.length-selected.length} 个${kind==='symbol'?'实例':'项目'}。`,
        `Replace ${selected.length} and keep ${rows.length-selected.length}.`)
        : label('此范围内没有来自该库的项目。','No items from this library in the selected scope.')}</p>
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
