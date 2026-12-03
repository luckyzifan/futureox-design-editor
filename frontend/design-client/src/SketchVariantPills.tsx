import { Fragment, useId, useState } from 'react'
import type { Editor } from './engine'
import type { DesignNode } from './model'
import { VariantPropertyButton } from './SketchVariantProperty'
import { commitPendingEdits } from './pending-edits'
import { setSketchVariantValue, sketchVariantChoices, variantAxisOrder, variantMembers } from './sketch-variants'
import './sketch-variants.css'

/** Only the selected variant is editable. The other labels remain drag targets. */
export function SketchVariantPills({ editor, node, owner, selected, editable, english }: {
  editor: Editor
  node: DesignNode
  owner: DesignNode
  selected: boolean
  editable: boolean
  english: boolean
}) {
  const list = useId()
  const [axis, setAxis] = useState<string>()
  const props = node.component!.variants
  const properties = variantAxisOrder(editor.state.doc,owner,props).map(name=>[name,props[name]])
  return <div className="sketch-variant-pills" data-variant-owner={node.id}>
    {properties.map(([name, value]) => {
      if (!selected || !editable)
        return <span key={name} data-frame-title={node.id} title={name}>{value}</span>
      if (axis !== name)
        return <Fragment key={name}><button type="button" title={name} aria-label={name + ' ' + value}
          onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
          onClick={() => { if (commitPendingEdits(editor)) setAxis(name) }}>{value}</button>
          <VariantPropertyButton editor={editor} owner={owner} axis={name} value={value}/>
        </Fragment>
      const values = variantMembers(editor.state.doc, owner).map(id => editor.state.doc.nodes[id].component!.variants[name])
      return <label key={name} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <input list={list} aria-label={name} autoFocus defaultValue={value}
          onFocus={event => event.currentTarget.select()}
          onBlur={() => setAxis(undefined)}
          onInput={event => event.currentTarget.setCustomValidity('')}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return
            event.preventDefault()
            const input = event.currentTarget
            const next = input.value.trim()
            if (event.key === 'Enter' && next !== value) {
              if (!next || !setSketchVariantValue(editor, node.id, name, next)) {
                input.setCustomValidity(english ? 'Choose a unique variant value.' : '请选择不冲突的变体值。')
                input.reportValidity()
                return
              }
            }
            setAxis(undefined)
            input.closest<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
          }} />
        <datalist id={list}>{sketchVariantChoices(editor.state.doc,owner,name,values).map(option => <option key={option} value={option} />)}</datalist>
      </label>
    })}
  </div>
}
