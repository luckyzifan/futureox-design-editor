import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey, modalKeyDown, useBackdropRelease, useModalEscape, useModalOwnership } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { interactivePath } from './selection-hierarchy'
import {
  canEditVariantSet, commitVariantDraft, editVariantProperty, newProperty, newValue, readVariantDraft,
  removeVariantProperty, type VariantDraft,
} from './sketch-variant-draft'

type Session = { base:DesignDocument; draft:VariantDraft; index:number }

function available(prefix:string,names:string[]) {
  const used = new Set(names)
  let i = 1
  while (used.has(prefix+i)) i++
  return prefix+i
}

/** Only Apply or Remove submits a single change. Escape discards the draft. */
export function VariantPropertyButton({editor,owner,axis,value}:{
  editor:Editor; owner:DesignNode; axis?:string; value?:string
}) {
  const [opened,setOpened] = useState<Session>()
  const readOnly = useEditorReadOnly(editor)
  const editable = useSyncExternalStore(editor.subscribe, () => canEditVariantSet(editor, owner.id)) && !readOnly
  useEffect(() => {
    if (!editable) setOpened(undefined)
  }, [editable])
  const en = useInterfacePreferences().locale === 'en'
  const title = axis ? (en ? 'Edit variant property ' : '编辑变体属性 ')+axis
    : en ? 'Add Variant Property' : '添加变体属性'
  return <>
    <button type="button" className="sketch-property-button" aria-haspopup="dialog"
      aria-label={title} title={title} disabled={!editable}
      onPointerDown={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}
      onClick={event=>{
        event.stopPropagation()
        if (!canEditVariantSet(editor, owner.id) || !commitPendingEdits(editor) || !canEditVariantSet(editor, owner.id)) return
        const base = editor.authoredDocument
        const draft = base.nodes[owner.id]?.componentSet && readVariantDraft(base,base.nodes[owner.id])
        if (!draft) return
        const index = draft.properties.findIndex(p=>p.name===axis)
        if (axis && index===-1) return
        if (!axis && draft.properties.length>=16) {
          editor.notify(en ? 'A set supports up to 16 properties.' : '一个变体集最多支持 16 个属性。')
          return
        }
        setOpened({base,draft,index})
      }}>{axis ? '…' : '⊕ '+title}</button>
    {editable && opened && <PropertyDialog {...opened} setId={owner.id} editor={editor}
      value={value} close={()=>setOpened(undefined)}/>}
  </>
}

function PropertyDialog({editor,base,draft,index,setId,value,close}:Session & {
  editor:Editor; setId:string; value?:string; close:()=>void
}) {
  const panel = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  const en = useInterfacePreferences().locale === 'en'
  const label = (zh:string,english:string) => en ? english : zh
  const title = label('变体属性','Variant Property')
  const [property,setProperty] = useState(()=>draft.properties[index] ?? {
    ...newProperty(available(label('属性 ','Property '),draft.properties.map(p=>p.name))),
    values:[newValue(label('值 1','Value 1'))],
  })
  const [error,setError] = useState('')
  const [focusId,setFocusId] = useState('')
  useModalOwnership(panel,first)
  useModalEscape(true, close)
  useSyncExternalStore(editor.subscribe, () => editor.state, () => editor.state)
  const busyOrInteracting = editor.state.busy || editor.interactionActive
  const backdrop = useBackdropRelease(close)
  const next = editVariantProperty(draft,property)
  const without = removeVariantProperty(draft,index)
  const add = (i:number) => {
    const values = [...property.values]
    const entry = newValue(available(label('值 ','Value '),values.map(v=>v.name)))
    values.splice(i+1,0,entry)
    setProperty({...property,values})
    setFocusId(entry.do_objectID)
  }
  const move = (i:number, delta:-1|1) => {
    const to = i + delta
    if (to < 0 || to >= property.values.length) return
    const values = [...property.values]
    const [moved] = values.splice(i, 1)
    values.splice(to, 0, moved)
    setProperty({...property, values})
  }
  const usedIds = new Set<string>()
  const originalNames = new Set(draft.rows.map(row => row.values[index]))
  for (const value of draft.properties[index]?.values ?? []) {
    if (originalNames.has(value.name)) usedIds.add(value.do_objectID)
  }
  const remove = (i:number) => {
    const current = property.values[i]
    if (!current || property.values.length <= 1 || usedIds.has(current.do_objectID)) return
    setProperty({...property, values: property.values.filter((_,k) => k !== i)})
  }
  const apply = (change:VariantDraft|undefined) => {
    if (editor.state.busy || editor.interactionActive) return
    if (change && commitVariantDraft(editor,setId,base,change)) close()
    else setError(label('文档已更改或变体不可编辑。','The document changed or a variant is unavailable.'))
  }
  const dirty = property !== draft.properties[index]
  return createPortal(<div className="modal-backdrop" {...backdrop} onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}>
    <section role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={panel}
      className="remote-modal sketch-property-dialog" onKeyDown={event=>modalKeyDown(event,close)}>
      <h2>{title}</h2>
      <label>{label('名称','Name')}<input aria-label={label('属性名称','Property name')} ref={first}
        value={property.name} onFocus={e=>e.currentTarget.select()}
        onChange={e=>setProperty({...property,name:e.currentTarget.value})}/></label>
      <div className="sketch-property-values">
        <div><b>{label('值','Values')}</b>
          <button type="button" aria-label={label('添加值','Add Value')} title={`${label('添加值','Add Value')} ${formatShortcutCombo('Mod+Enter', shortcutPlatform())}`}
            onClick={()=>add(property.values.length-1)}>⊕</button>
        </div>
        {property.values.map((v,i)=>
          <div key={v.do_objectID} className="sketch-property-value-row">
            <input aria-label={label('值 ','Value ')+(i+1)}
              value={v.name} autoFocus={focusId===v.do_objectID}
              onFocus={e=>e.currentTarget.select()} onKeyDown={e=>{
                const primary = shortcutPlatform() === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
                if (e.key !== 'Enter' || !primary || e.altKey || e.shiftKey || e.defaultPrevented ||
                    isCompositionKey(e.nativeEvent) || e.repeat) return
                e.preventDefault()
                add(i)
              }}
              onChange={e=>setProperty({...property,values:property.values.map((old,k)=>
                k===i ? {...old,name:e.currentTarget.value} : old)})}/>
            <button type="button" aria-label={`${label('上移值','Move value up')} ${i+1}`} title={label('上移值','Move value up')}
              disabled={i===0} onClick={()=>move(i,-1)}>↑</button>
            <button type="button" aria-label={`${label('下移值','Move value down')} ${i+1}`} title={label('下移值','Move value down')}
              disabled={i===property.values.length-1} onClick={()=>move(i,1)}>↓</button>
            <button type="button" aria-label={`${label('删除值','Delete value')} ${i+1}`} title={usedIds.has(v.do_objectID)
              ? label('该值正被变体使用，无法删除。','This value is used by a variant and cannot be deleted.')
              : label('删除值','Delete value')}
              disabled={property.values.length<=1 || usedIds.has(v.do_objectID)} onClick={()=>remove(i)}>×</button>
          </div>
        )}
      </div>
      {value && <button type="button" disabled={dirty} onClick={()=>{
        if(editor.authoredDocument!==base) return
        const parents = editor.parentMap(base)
        const ids = draft.rows.filter(r=>r.values[index]===value &&
          interactivePath(base,editor.state.page,r.id,false,parents).length).map(r=>r.id)
        close()
        if(ids.length) editor.select(ids)
      }}>{label('选择值为“'+value+'”的变体','Select Variants with “'+value+'”')}</button>}
      {index>=0 && <button type="button" disabled={dirty || !without || busyOrInteracting}
        title={without ? undefined : label('移除后无法区分变体。','This property is required to distinguish variants.')}
        onClick={()=>apply(without)}>{label('移除属性','Remove Property')}</button>}
      {!next && <p role="alert">{label('请使用不重复的有效名称。','Enter unique, valid names.')}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="remote-actions">
        <button type="button" onClick={close}>{label('取消','Cancel')}</button>
        <button type="button" className="primary" disabled={!next || !dirty || busyOrInteracting}
          onClick={()=>apply(next)}>{label('应用','Apply')}</button>
      </div>
    </section>
  </div>,document.body)
}
