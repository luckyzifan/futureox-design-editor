import { useEditorReadOnly } from './editor-selectors'
import { SketchSelect } from './SketchSelect'
import { useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { AppSuggestionInput } from './AppSuggestionInput'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, primaryBackdropPress, useModalEscape, useModalOwnership } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { realPages } from './fig-document'
import { sketchComponentEntries } from './sketch-variants'
import { componentsPage, createSketchSymbol, rememberSketchSymbolDestination, sketchSourceInPlace, sketchSymbolDestination, sketchSymbolSelection } from './sketch-symbol'
import { applySketchSmartLayoutDirection, smartLayoutDirections, type SketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import './frame-presets.css'

export type SketchSymbolTarget = { ids: string[]; documentId: string; page: string; generation: number }

export function SketchSymbolDialog({ editor, target, onClose }: {
  editor: Editor; target: SketchSymbolTarget; onClose: () => void
}) {
  const { locale } = useInterfacePreferences()
  const en = typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim())
  const title = en ? 'Create Component' : '创建组件'
  const dialog = useRef<HTMLElement>(null), input = useRef<HTMLInputElement>(null)
  const readOnly = useEditorReadOnly(editor)
  const busy = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument)
  const missingTarget = !target.ids.length || target.ids.some(id => !doc.nodes[id])
  const [name, setName] = useState(target.ids.length === 1 ? doc.nodes[target.ids[0]]?.name ?? '' : (en ? 'Component' : '组件'))
  const componentPage = componentsPage(doc)
  const inPlace = target.ids.length === 1
    ? sketchSourceInPlace(doc, target.ids)
    : target.ids.every(id => sketchSourceInPlace(doc, [id]))
  const [group, setGroup] = useState('')
  const [smartLayout, setSmartLayout] = useState<SketchSmartLayoutDirection>('none')
  const multiple = target.ids.length > 1
  const rememberedDestination = (() => {
    const stored = sketchSymbolDestination(target.documentId)
    if (stored === undefined) return ''
    if (stored === '' || stored === target.page) return stored
    if (stored === componentPage?.id) return ''
    return realPages(doc).some(page => page.id === stored) ? stored : ''
  })()
  const [destination, setDestination] = useState(rememberedDestination)
  const chooseDestination = (value: string) => {
    setDestination(value)
    rememberSketchSymbolDestination(target.documentId, value)
  }
  const [error, setError] = useState('')
  const groups = [...new Set(sketchComponentEntries(doc).map(({ name }) => name.split('/').slice(0, -1).join('/')).filter(Boolean))]
  useModalOwnership(dialog, input)
  useModalEscape(true, onClose)
  const ownsSelection = () => {
    const ids = sketchSymbolSelection(editor)
    return !editor.readOnly && !missingTarget && !editor.state.busy && !editor.interactionActive && editor.state.doc.id === target.documentId &&
      editor.state.page === target.page && editor.sessionGeneration === target.generation &&
      ids.length === target.ids.length && ids.every(id => target.ids.includes(id))
  }
  return createPortal(
    <div className="frame-preset-backdrop" onPointerDown={event => primaryBackdropPress(event, onClose)}>
      <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
        role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <strong>{title}</strong>
          <button type="button" className="dialog-close-btn" aria-label={en ? 'Close' : '关闭'} onClick={onClose}>×</button>
        </header>
        <form onSubmit={event => {
          event.preventDefault()
          const label = name.trim()
          if (!multiple && !label) return
          if (!ownsSelection() || !commitPendingEdits(editor) || !ownsSelection()) {
            setError(en ? 'The selection changed. Reopen Create Component.' : '选区已变化，请重新打开创建组件。')
            return
          }
          const selected: string[] = []
          const names = target.ids.map(id => editor.authoredDocument.nodes[id]?.name.trim() || (en ? 'Component' : '组件'))
          rememberSketchSymbolDestination(target.documentId, destination)
          const result = editor.change('创建组件', doc => {
            const path = group.trim().replace(/^\/+|\/+$/g, '').trim()
            const applyLayout = (created: string) => {
              if (smartLayout === 'none') return
              const createdNode = doc.nodes[created]
              const source = createdNode?.instance ? doc.nodes[createdNode.instance.componentId] : createdNode
              if (source) applySketchSmartLayoutDirection(doc, source, smartLayout)
            }
            if (multiple) {
              target.ids.forEach((id, index) => {
                if (!doc.nodes[id]) return
                const componentName = path ? path + '/' + names[index] : names[index]
                const created = createSketchSymbol(doc, [id], target.page, componentName,
                  destination, en ? 'Components' : '组件')
                selected.push(created)
                applyLayout(created)
              })
            } else {
              const created = createSketchSymbol(doc, target.ids, target.page, path ? path + '/' + label : label,
                destination, en ? 'Components' : '组件')
              selected.push(created)
              applyLayout(created)
            }
          }, selected)
          if (result.status !== 'committed') {
            setError(result.status === 'rejected' ? result.message : (en ? 'Complete the current edit first.' : '请先完成当前编辑。'))
            return
          }
          onClose()
        }}>
          {!multiple && <div className="dialog-field">
            <span>{en ? 'Component name' : '组件名称'}</span>
            <input ref={input} aria-label={en ? 'Component name' : '组件名称'} value={name}
              onFocus={event => event.currentTarget.select()} onChange={event => { setName(event.target.value); setError('') }} />
          </div>}
          <label className="dialog-field">
            <span>{en ? 'Group' : '分组'}</span>
            <AppSuggestionInput aria-label={en ? 'Group' : '分组'} suggestions={groups} placeholder={en ? 'No Group' : '无分组'} value={group}
              onChange={event => setGroup(event.target.value)} />
          </label>
          <label className="dialog-field">
            <span>{en ? 'Smart Layout' : '智能布局'}</span>
            <AppSelect
              ariaLabel={en ? 'Smart Layout' : '智能布局'}
              value={smartLayout}
              options={smartLayoutDirections.map(option => ({ value: option.id, label: en ? option.en : option.zh }))}
              onChange={next => setSmartLayout(next as SketchSmartLayoutDirection)}
            />
          </label>
          {!inPlace && <label className="dialog-field">
            <span>{en ? 'Page' : '页面'}</span>
            <AppSelect
              ariaLabel={en ? 'Page' : '页面'}
              value={destination}
              options={[
                { value: '', label: componentPage?.name ?? (en ? 'New Components Page' : '新建“组件”页面') },
                { value: target.page, label: en ? 'Current Page' : '当前页面' },
                ...realPages(doc).filter(page => page.id !== target.page && page.id !== componentPage?.id).map(page => ({
                  value: page.id, label: page.name, group: en ? 'Pages' : '页面',
                })),
              ]}
              onChange={chooseDestination}
            />
          </label>}
          {error && <p role="alert">{error}</p>}
          <div className="sketch-dialog-actions">
            <button type="button" className="dialog-btn" onClick={onClose}>{en ? 'Cancel' : '取消'}</button>
            <button type="submit" className="dialog-btn primary" disabled={readOnly || busy || missingTarget || (!multiple && !name.trim())}>{en ? 'Create' : '创建'}</button>
          </div>
        </form>
      </section>
    </div>,
    document.body,
  )
}
