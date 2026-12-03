import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import type { DesignNode, DesignDocument } from './model'
import { useInterfacePreferences } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { readVariantDraft, variantIssues, commitVariantDraft, type VariantDraft } from './sketch-variant-draft'
import './sketch-variants.css'

export function SketchVariantEditor({editor,owner}:{editor:Editor;owner:DesignNode}) {
  const en = useInterfacePreferences().locale === 'en'
  const [opened,setOpened] = useState<{draft:VariantDraft; base:DesignDocument}|null>(null)
  const incomplete = !owner.componentSet
  const current = incomplete ? readVariantDraft(editor.authoredDocument, owner) : undefined
  if (incomplete && !current) return <p className="muted" role="note">
    {en ? 'This set has unsupported members or property references. Sketch files keep the original configurations.'
      : '此变体集含有暂不支持的子项或属性引用。Sketch 文件会保留原始配置。'}
  </p>
  const count = current && variantIssues(current).filter(Boolean).length
  return <>
    <button type="button" data-sketch-edit-variants={owner.id}
      disabled={owner.locked || !owner.children.length}
      onClick={() => {
        if (!commitPendingEdits(editor)) return
        const base = editor.authoredDocument
        const draft = base.nodes[owner.id] && readVariantDraft(base,base.nodes[owner.id])
        if (draft) setOpened({base,draft})
        else editor.notify(en ? 'This variant catalog cannot be edited safely.' : '无法安全编辑这些变体属性。')
      }}>
      {count ? (en ? `Resolve issues (${count})` : `解决问题（${count}）`) : (en ? 'Edit variants…' : '编辑变体…')}
    </button>
    {opened && <EditVariants {...opened} setId={owner.id} editor={editor} close={() => setOpened(null)}/>}
  </>
}

function EditVariants({editor,base,setId,draft,close}:{editor:Editor;base:DesignDocument;setId:string;draft:VariantDraft;close:()=>void}) {
  const panel = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  const [rows, setRows] = useState(draft.rows)
  const [error, setError] = useState('')
  const { locale } = useInterfacePreferences()
  const label = (zh:string,en:string) => locale === 'en' ? en : zh
  const uid = useId()
  const properties = draft.properties
  const issues = variantIssues({properties,rows})
  useModalOwnership(panel,first)
  const title = label('编辑变体','Edit variants')
  return createPortal(<div className="modal-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget) close()
  }}>
    <section ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      className="remote-modal sketch-edit-variants" onKeyDown={event => modalKeyDown(event,close)}>
      <h2>{base.nodes[setId].name} · {title}</h2>
      <p>{label('选择已有值或输入新的值。每个变体都需要完整且唯一的组合。',
        'Choose an existing value or enter a new one. Each variant needs a complete, unique combination.')}</p>
      <div className="sketch-edit-variants-grid">
        <table><thead><tr><th>{label('变体','Variant')}</th>
          {properties.map(p => <th key={p.do_objectID}>{p.name}</th>)}
          <th>{label('问题','Issues')}</th></tr></thead>
          <tbody>{rows.map(({id,values},i) => <tr key={id} data-variant-id={id}>
            <th title={id}>{base.nodes[id].name}</th>
            {properties.map((p,k) => <td key={p.do_objectID}>
              <input ref={!i && !k ? first : undefined} list={uid+'-'+k}
                maxLength={128} value={values[k]} aria-label={p.name} aria-invalid={!!issues[i]}
                placeholder={label('缺少值','Missing value')}
                onChange={event => {
                  const value = event.currentTarget.value
                  setRows(rows.map(row => row.id===id ? {id,values:values.map((old,j)=>j===k?value:old)} : row))
                }}/>
            </td>)}
            <td role="status">{issues[i] === 'duplicate' ? label('组合重复','Duplicate')
              : issues[i] === 'incomplete' ? label('不完整','Incomplete') : ''}</td>
          </tr>)}</tbody>
        </table>
        {properties.map((p,k)=><datalist key={p.do_objectID} id={uid+'-'+k}>
          {p.values.map(v=><option key={v.do_objectID} value={v.name}/>)}
        </datalist>)}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="remote-actions">
        <button type="button" onClick={close}>{label('取消','Cancel')}</button>
        <button type="button" className="primary" disabled={issues.some(Boolean)} onClick={() => {
          if (commitVariantDraft(editor,setId,base,{properties,rows})) close()
          else setError(label('图层已锁定或文档已经更改，请检查后重试。','A layer is locked or the document changed. Check the set and try again.'))
        }}>{label('应用','Apply')}</button>
      </div>
    </section>
  </div>,document.body)
}
