import { useEditorReadOnly } from './editor-selectors'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { displayColorHex } from './color'
import { ColorSwatchPicker } from './ColorInput'
import { variableValue } from './design-system'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { isPlainKey, modalKeyDown, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'
import { availableSketchColor, colorPlan, documentColorChoices, replaceDocumentColors, type ColorChoice } from './sketch-find-color'
import { selectionColors, type SelectionColor } from './selection-colors'
import './sketch-variants.css'

type Draft = {value:string; percent:string; variable:string}
function initialColorPercent(doc:DesignDocument, color?:SelectionColor):string {
  const first=color?.uses[0]
  if(!first) return '100'
  const node=doc.nodes[first.id]
  if(!node) return '100'
  const parts=first.path.split('.')
  parts.pop()
  let at:unknown=node
  for(const key of parts) at=at && typeof at==='object' ? (at as Record<string,unknown>)[key] : undefined
  const opacity=at && typeof at==='object' && typeof (at as {opacity?:unknown}).opacity==='number'
    ? (at as {opacity:number}).opacity : undefined
  if(opacity===undefined || !Number.isFinite(opacity)) return '100'
  return String(Number((100*Math.max(0,Math.min(1,opacity))).toFixed(2)))
}
export function SketchFindColor({editor,doc,close}: {editor:Editor;doc:DesignDocument;close:()=>void}) {
  const readOnly=useEditorReadOnly(editor)
  const busy=useSyncExternalStore(
    editor.subscribe,
    ()=>editor.state.busy || editor.interactionActive,
    ()=>false,
  )
  const blocked=readOnly || busy
  const en=useInterfacePreferences().locale==='en'
  const label=(zh:string,english:string)=>en?english:zh
  const title=label('查找并替换颜色','Find and Replace Color')
  const dialog=useRef<HTMLElement>(null),input=useRef<HTMLInputElement>(null)
  useModalOwnership(dialog,input)
  const [find,setFind]=useState<Draft>(()=>{
    const color=selectionColors(doc,editor.state.selection,true)[0]
    return {value:color?.color??'#000000',percent:initialColorPercent(doc,color),variable:color?.variable && doc.designSystem && availableSketchColor(doc.designSystem,color.variable) ? color.variable : ''}
  })
  const [replace,setReplace]=useState(find)
  const [create,setCreate]=useState<string>()
  const [all,setAll]=useState(false),[preserve,setPreserve]=useState(false)
  const [error,setError]=useState(false)
  const system=doc.designSystem
  const vars=useMemo(()=>Object.entries(system?.variables??{}).filter(([id])=>!!system && availableSketchColor(system,id)),[system])
  const palette=useMemo(()=>documentColorChoices(doc),[doc])
  const options=useMemo(()=>{
    function choice({value,percent,variable}:Draft, ignoreOpacity:boolean):ColorChoice {
      let resolvedColor=/^[0-9a-f]{6}$/i.test(value)?'#'+value:value
      let resolvedVariable:string|undefined
      if(variable && system && availableSketchColor(system,variable)) {
        try {
          resolvedColor=String(variableValue(system,variable))
          resolvedVariable=variable
        } catch (err) {
          void err
        }
      }
      return {
        color:resolvedColor,
        opacity:ignoreOpacity?1:/^\d+(\.\d+)?$/.test(percent)?Number(percent)/100:NaN,
        variable:resolvedVariable,
      }
    }
    return {find:choice(find,all),replace:choice(replace,preserve),create,allOpacities:all,preserveOpacity:preserve}
  },[system,find,replace,all,preserve,create])
  const {changes,skipped}=useMemo(()=>colorPlan(doc,options),[doc,options])
  // colorPlan treats an unparseable or out-of-range opacity as "nothing to
  // change", so surface the reason inline instead of a silent 0/0 status (#4731).
  const percentValid=(percent:string)=>{const value=Number(percent);return /^\d+(\.\d+)?$/.test(percent)&&value>=0&&value<=100}
  const findPercentValid=all||percentValid(find.percent),replacePercentValid=preserve||percentValid(replace.percent)
  const percentInvalid=!findPercentValid||!replacePercentValid
  const apply=()=>{
    if(editor.readOnly || editor.state.busy || editor.interactionActive || percentInvalid || !changes.length) return
    if(replaceDocumentColors(editor,doc,options)) close()
    else setError(true)
  }
  function fields(search:boolean) {
    const caption=search?label('查找','Find'):label('替换为','Replace with')
    const draft=search?find:replace, set=search?setFind:setReplace
    const patch=(data:Partial<Draft>)=>set(v=>({...v,...data}))
    const value=(search?options.find:options.replace).color
    const toggle=search?label('包括所有该颜色的不透明度','Include all opacities of this color')
      :label('保持原来的不透明度','Preserve original opacity')
    return <fieldset><legend>{caption}</legend>
      <div className="sketch-find-well">
        <ColorSwatchPicker
          label={caption + label('色板', ' swatch')}
          value={displayColorHex(value) || (/^#[0-9a-f]{6,8}$/i.test(value) || /^color\(/i.test(value.trim()) ? value : '#000000')}
          onChange={next => patch({ value: next, variable: '' })}
        />
        <input aria-label={caption+label('颜色',' color')} ref={search?input:undefined}
          value={draft.variable?value:draft.value} spellCheck={false}
          onChange={e=>patch({value:e.target.value.trim(),variable:''})}/>
        <input aria-label={caption+label('不透明度',' opacity')} value={draft.percent} inputMode="decimal"
          aria-invalid={!(search?findPercentValid:replacePercentValid)||undefined}
          disabled={search?all:preserve} onChange={e=>patch({percent:e.target.value.trim().replace(/\s*%$/,'')})}/><span>%</span>
      </div>
      {!!palette.length && (search || create===undefined) && <AppSelect
        ariaLabel={caption+label('文档颜色',' document color')}
        triggerTestId={search ? 'sketch-find-document-color' : 'sketch-replace-document-color'}
        menuTestId={search ? 'sketch-find-document-color-menu' : 'sketch-replace-document-color-menu'}
        value={(() => {
          const key = draft.variable ? `var:${draft.variable}` : `color:${/^#?[0-9a-f]{6}$/i.test(draft.value) ? '#' + draft.value.replace(/^#/, '').toLowerCase() : draft.value}`
          return palette.some(item => item.key === key) ? key : ''
        })()}
        options={[
          { value: '', label: label('自定义颜色','Custom color') },
          ...palette.map(item=>({ value: item.key, label: item.label })),
        ]}
        onChange={key=>{
          const choice=palette.find(item=>item.key===key)
          if (!choice) { patch({variable:''}); return }
          patch({value:choice.color, variable:choice.variable??''})
        }}/>}
      {!!vars.length && (search || create===undefined) && <AppSelect
        ariaLabel={caption+label('变量',' variable')}
        triggerTestId={search ? 'sketch-find-variable' : 'sketch-replace-variable'}
        menuTestId={search ? 'sketch-find-variable-menu' : 'sketch-replace-variable-menu'}
        value={draft.variable}
        options={[
          { value: '', label: label('自定义颜色','Custom Color') },
          ...vars.map(([id,v])=>({ value: id, label: `${system?.collections[v.collection]?.name ?? ''} / ${v.name}` })),
        ]}
        onChange={nextVar=>{
          if(!nextVar) { patch({variable:'',value}); return }
          let nextColor=''
          try { if(system) nextColor=String(variableValue(system,nextVar)) } catch (err) { void err }
          patch({variable:nextVar,value:nextColor})
        }}/>}
      {!search && <label className="check-row"><input type="checkbox" checked={create!==undefined}
        onChange={e=>{
          setCreate(e.target.checked?'':undefined)
          if(e.target.checked) patch({value,variable:''})
        }}/>{label('新建颜色变量','Create Color Variable')}</label>}
      {!search && create!==undefined && <input autoFocus aria-label={label('颜色变量名称','Color variable name')}
        value={create} maxLength={120} onChange={e=>setCreate(e.target.value)}/>}
      <label className="check-row"><input type="checkbox" checked={search?all:preserve}
        onChange={e=>(search?setAll:setPreserve)(e.target.checked)}/>{toggle}</label>
    </fieldset>
  }
  return createPortal(<div className="modal-backdrop sketch-library-backdrop" onPointerDown={e=>primaryBackdropPress(e,close)}>
    <section role="dialog" aria-label={title} aria-modal="true" tabIndex={-1} ref={dialog}
      className="remote-modal sketch-library-preview sketch-find-color" onKeyDown={event=>{
        modalKeyDown(event,close)
        if (!isPlainKey(event) || event.key !== 'Enter' || event.repeat) return
        const target=event.target as HTMLElement | null
        if(target?.closest?.('button,textarea,[role="listbox"]')) return
        event.preventDefault()
        apply()
      }}>
      <h2>{title}</h2>
      <p>{label('在整个文档中替换匹配的颜色。','Replace matching colors throughout this document.')}</p>
      {fields(true)}{fields(false)}
      {percentInvalid && <p className="sketch-find-percent-error" role="alert">
        {label('不透明度需为 0 到 100 的数字。','Opacity must be a number from 0 to 100.')}
      </p>}
      <p role="status">{label(`将更改 ${changes.length} 处，跳过 ${skipped} 处。`,
        `Change ${changes.length} matches and skip ${skipped}.`)}</p>
      {error && <p role="alert">{label('文档已变化或无法应用替换，请重试。','The document changed or could not be updated. Try again.')}</p>}
      <div className="remote-actions">
        <button type="button" onClick={close}>{label('取消','Cancel')}</button>
        <button type="button" className="primary" disabled={blocked || percentInvalid || !changes.length} onClick={apply}>{label('替换','Replace')}</button>
      </div>
    </section>
  </div>,document.body)
}
