import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AppSuggestionInput } from './AppSuggestionInput'
import type { Editor } from './engine'
import type { DesignNode, DesignDocument } from './model'
import { useInterfacePreferences } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { modalKeyDown, useBackdropRelease, useModalEscape, useModalOwnership } from './modal-keyboard'
import { canEditVariantSet, readVariantDraft, variantIssues, commitVariantDraft, unusedVariantEntries, newProperty, newValue, editVariantProperty, type VariantDraft } from './sketch-variant-draft'
import './sketch-variants.css'

const isEnglishLocale = (locale: string | undefined) =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim())

export function SketchVariantEditor({editor,owner}:{editor:Editor;owner:DesignNode}) {
  const en = isEnglishLocale(useInterfacePreferences().locale)
  const [opened,setOpened] = useState<{draft:VariantDraft; base:DesignDocument}|null>(null)
  const readOnly = useEditorReadOnly(editor)
  const editable = useSyncExternalStore(editor.subscribe, () => canEditVariantSet(editor, owner.id)) && !readOnly
  useEffect(() => { if (!editable) setOpened(null) }, [editable])
  const current = owner.children.length ? readVariantDraft(editor.authoredDocument, owner) : undefined
  if (owner.children.length && !current) return <p className="muted" role="note">
    {en ? 'This set has unsupported members or property references. Sketch files keep the original configurations.'
      : '此变体集含有暂不支持的子项或属性引用。Sketch 文件会保留原始配置。'}
  </p>
  const count = current ? variantIssues(current).filter(Boolean).length : 0
  const unused = current ? unusedVariantEntries(current) : { unusedProperties: [], unusedValues: [] }
  const unusedCount = current ? unused.unusedProperties.length + new Set(unused.unusedValues).size : 0
  return <>
    <button type="button" data-sketch-edit-variants={owner.id}
      disabled={!editable || !owner.children.length}
      onClick={() => {
        if (!canEditVariantSet(editor, owner.id) || !commitPendingEdits(editor) || !canEditVariantSet(editor, owner.id)) return
        const base = editor.authoredDocument
        const draft = base.nodes[owner.id] && readVariantDraft(base,base.nodes[owner.id])
        if (draft) setOpened({base,draft})
        else editor.notify(en ? 'This variant catalog cannot be edited safely.' : '无法安全编辑这些变体属性。')
      }}>
      {count ? (en ? `Resolve issues (${count})` : `解决问题（${count}）`)
        : unusedCount ? (en ? `Edit variants… (${unusedCount} unused)` : `编辑变体…（${unusedCount} 个未使用）`)
        : (en ? 'Edit variants…' : '编辑变体…')}
    </button>
    {opened && editable && <EditVariants {...opened} setId={owner.id} editor={editor} close={() => setOpened(null)}/>}
  </>
}

export function EditVariants({editor,base,setId,draft,close,focusCell}:{
  editor:Editor;base:DesignDocument;setId:string;draft:VariantDraft;close:()=>void;focusCell?:[string,number]
}) {
  const readOnly = useEditorReadOnly(editor)
  const busy = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const canEdit = useSyncExternalStore(editor.subscribe, () => canEditVariantSet(editor, setId))
  const panel = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  const [rows, setRows] = useState(draft.rows)
  const [error, setError] = useState('')
  const { locale } = useInterfacePreferences()
  const en = isEnglishLocale(locale)
  const label = (zh: string, text: string) => (en ? text : zh)
  const [properties,setProperties] = useState(draft.properties)
  const [needsProperty,setNeedsProperty] = useState(!!draft.needsProperty)
  const [newName,setNewName] = useState(label('属性 1','Property 1'))
  const [extra,setExtra] = useState('')
  const issues = variantIssues({properties,rows})
  const {unusedProperties,unusedValues} = unusedVariantEntries({properties,rows})
  const unused = new Set(unusedValues)
  useModalOwnership(panel,first)
  useModalEscape(true, close)
  const backdrop = useBackdropRelease(close)
  const title = label('编辑变体','Edit variants')
  return createPortal(<div className="modal-backdrop" {...backdrop} onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}>
    <section ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      className="remote-modal sketch-edit-variants" onKeyDown={event => modalKeyDown(event,close)}>
      <h2>{base.nodes[setId].name} · {title}</h2>
      <p>{label('选择已有值或输入新的值。每个变体都需要完整且唯一的组合。',
        'Choose an existing value or enter a new one. Each variant needs a complete, unique combination.')}</p>
      {needsProperty ? <div>
        <h3>{label('没有属性','No Properties')}</h3>
        <input ref={first} aria-label={label('属性名称','Property name')} value={newName}
           onChange={event=>setNewName(event.currentTarget.value)}/>
        <button type="button" disabled={!newName.trim()} onClick={()=>{
          setProperties([{...properties[0],name:newName.trim()}])
          setRows(rows.map((row,i)=>({...row,values:[label('值 ','Value ')+(i+1)]})))
          setNeedsProperty(false)
        }}>{label('添加属性','Add Property')}</button>
      </div> : <div className="sketch-edit-variants-grid">
        <table><thead><tr><th>{label('变体','Variant')}</th>
          {properties.map(p => <th key={p.do_objectID}>{p.name}</th>)}
          <th>{label('问题','Issues')}</th></tr></thead>
          <tbody>{rows.map(({id,values},i) => <tr key={id} data-variant-id={id}>
            <th title={id}>{base.nodes[id].name}</th>
            {properties.map((p,k) => <td key={p.do_objectID}>
              <AppSuggestionInput ref={(focusCell ? focusCell[0]===id && focusCell[1]===k : !i && !k) ? first : undefined}
                suggestions={p.values.map(v=>v.name)}
                maxLength={128} value={values[k]} aria-label={p.name} aria-invalid={!!issues[i]}
                placeholder={label('缺少值','Missing value')}
                onChange={event => {
                  const value = event.currentTarget.value
                  setRows(rows.map(row => row.id===id ? {id,values:values.map((old,j)=>j===k?value:old)} : row))
                }}/>
            </td>)}
            <td role="status">{issues[i] === 'duplicate' ? label('组合重复','Duplicate')
              : issues[i] === 'incomplete' ? label('不完整','Incomplete'): ''}</td>
          </tr>)}</tbody>
        </table>
        {issues.includes('duplicate') && properties.length<16 && <div className="component-actions">
          <input aria-label={label('新增属性名称','New property name')} placeholder={label('新增属性名称','New property name')}
            value={extra} onChange={e=>setExtra(e.currentTarget.value)} />
          <button type="button" disabled={!extra.trim() || properties.some(p=>p.name===extra.trim())}
            onClick={()=>{
              const property={...newProperty(extra.trim()),values:[newValue(label('值 1','Value 1'))]}
              const added=editVariantProperty({rows,properties},property)
              if(!added){ setError(label('属性名称无效。','Enter a valid property name.')); return }
              setRows(added.rows); setProperties(added.properties); setExtra(''); setError('')
            }}>{label('添加属性','Add Property')}</button>
        </div>}
        {!!unusedProperties.length && <details>
          <summary>{label('未使用的属性','Unused Properties')} ({unusedProperties.length})</summary>
          <p>{unusedProperties.map(i=>properties[i].name).join(', ')}</p>
          <button type="button" disabled={unusedProperties.length===properties.length} onClick={()=>{
            setProperties(properties.filter((_,i)=>!unusedProperties.includes(i)))
            setRows(rows.map(row=>({...row,values:row.values.filter((_,i)=>!unusedProperties.includes(i))})))
          }}>{label('移除未使用的属性','Remove Unused Properties')}</button>
        </details>}
        {!!unused.size && <details>
          <summary>{label('未使用的值','Unused Values')} ({unused.size})</summary>
          {properties.map(p=> {
            const names=p.values.filter(value=>unused.has(value.do_objectID)).map(v=>v.name)
            return names.length ? <p key={p.do_objectID}><strong>{p.name}</strong> · {names.join(', ')}</p> : null
          })}
          <button type="button" onClick={()=>setProperties(properties.map(p=>({
            ...p, values:p.values.filter(value=>!unused.has(value.do_objectID)),
          })))}>{label('移除未使用的值','Remove Unused Values')}</button>
        </details>}
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className="remote-actions">
        <button type="button" onClick={close}>{label('取消','Cancel')}</button>
        <button type="button" className="primary" disabled={readOnly || busy || !canEdit || needsProperty || issues.some(Boolean)} onClick={() => {
          if (commitVariantDraft(editor,setId,base,{properties,rows})) close()
          else setError(label('图层已锁定或文档已经更改，请检查后重试。','A layer is locked or the document changed. Check the set and try again.'))
        }}>{label('应用','Apply')}</button>
      </div>
    </section>
  </div>,document.body)
}
