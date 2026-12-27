import { Fragment, useRef, useState } from 'react'
import { AppSuggestionInput } from './AppSuggestionInput'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import type { Editor } from './engine'
import { isCompositionKey } from './modal-keyboard'
import type { DesignNode, DesignDocument } from './model'
import { VariantPropertyButton } from './SketchVariantProperty'
import { EditVariants } from './SketchVariantEditor'
import { readVariantDraft, type VariantDraft } from './sketch-variant-draft'
import { commitPendingEdits } from './pending-edits'
import { renameSketchVariantValue, sketchVariantChoices, variantAxisOrder, variantMembers } from './sketch-variants'
import './sketch-variants.css'

type PillProps = {
  editor: Editor
  node: DesignNode
  owner: DesignNode
  selected: boolean
  editable: boolean
  english: boolean
}

/** Inactive variants have no executable properties. Display their actual
 * native values by identity without substituting a member's layer name. */
const catalogs = new WeakMap<DesignDocument,Map<string, VariantDraft|undefined>>()
function InactivePills({editor,node,owner,selected,editable,english}: PillProps) {
  const [opened,setOpened] = useState<{base:DesignDocument; draft:VariantDraft; index:number}>()
  const base = editor.authoredDocument
  if (!catalogs.has(base)) catalogs.set(base,new Map())
  const cache = catalogs.get(base)!
  if (!cache.has(owner.id)) cache.set(owner.id, readVariantDraft(base,base.nodes[owner.id]))
  const draft = cache.get(owner.id), row = draft?.rows.find(row=>row.id===node.id)
  if (!draft || !row) return <span data-frame-title={node.id}>{node.name}</span>
  return <div className="sketch-variant-pills" data-variant-owner={node.id}>
    {row.values.map((value,index)=>{
      const name = draft.properties[index].name
      const caption = value || (english ? 'No Values' : '没有值')
      const attributes = { title:name, 'data-missing-value':!value || undefined }
      return selected && editable
        ? <button key={name} type="button" {...attributes}
            onPointerDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
            onClick={e=>{
              e.stopPropagation()
              if(commitPendingEdits(editor) && editor.authoredDocument===base)
                setOpened({base,draft,index})
            }}>{caption}</button>
        : <span key={name} {...attributes} data-frame-title={node.id}>{caption}</span>
    })}
    {opened && <EditVariants editor={editor} setId={owner.id} base={opened.base} draft={opened.draft}
      focusCell={[node.id,opened.index]} close={()=>setOpened(undefined)}/>}
  </div>
}

/** Only the selected variant is editable. The other labels remain drag targets. */
export function SketchVariantPills(pill: PillProps) {
  const { editor, node, owner, selected, editable, english } = pill
  const [axis, setAxis] = useState<string>()
  const [validationError, setValidationError] = useState('')
  const cancelling = useRef(false)
  if (!owner.componentSet) return <InactivePills {...pill}/>
  const props = node.component!.variants
  const properties = variantAxisOrder(editor.state.doc,owner,props).map(name=>[name,props[name]])
  return <div className="sketch-variant-pills" data-variant-owner={node.id}>
    {properties.map(([name, value]) => {
      if (!selected || !editable)
        return <span key={name} data-frame-title={node.id} title={name}>{value}</span>
      if (axis !== name)
        return <Fragment key={name}><button type="button" title={name} aria-label={name + ' ' + value}
          onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
          onClick={() => {
            if (commitPendingEdits(editor)) {
              cancelling.current = false
              setValidationError('')
              setAxis(name)
            }
          }}>{value}</button>
          <VariantPropertyButton editor={editor} owner={owner} axis={name} value={value}/>
        </Fragment>
      const values = variantMembers(editor.state.doc, owner).map(id => editor.state.doc.nodes[id].component!.variants[name])
      const finishBlur = (input: HTMLInputElement) => {
        const next = input.value.trim()
        if (next && next !== value) {
          renameSketchVariantValue(editor, owner.id, name, value, next)
        }
        setValidationError('')
        setAxis(undefined)
      }
      return <label key={name} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <AppSuggestionInput suggestions={sketchVariantChoices(editor.state.doc, owner, name, values)}
          aria-label={name} aria-invalid={validationError ? true : undefined} autoFocus defaultValue={value}
          onFocus={event => event.currentTarget.select()}
          onBlur={event => {
            const input = event.currentTarget
            if (deferBlurForEditableContextMenu(event, () => {
              if (!cancelling.current) finishBlur(input)
            })) return
            if (cancelling.current) {
              cancelling.current = false
              return
            }
            finishBlur(input)
          }}
          onInput={() => { if (validationError) setValidationError('') }}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.defaultPrevented || isCompositionKey(event.nativeEvent) || !['Enter', 'Escape'].includes(event.key)) return
            event.preventDefault()
            const input = event.currentTarget
            const next = input.value.trim()
            if (event.key === 'Enter' && next !== value) {
              if (!next || !renameSketchVariantValue(editor, owner.id, name, value, next)) {
                setValidationError(english ? 'Choose a unique variant value.' : '请选择不冲突的变体值。')
                return
              }
            }
            cancelling.current = true
            setValidationError('')
            setAxis(undefined)
            input.closest<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
          }} />
      </label>
    })}
    {validationError && <span className="sketch-variant-pill-error" role="alert">{validationError}</span>}
  </div>
}
