import { useSyncExternalStore } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import { isPlainKey } from './modal-keyboard'
import { defaultSizing, type DesignNode, type Sizing } from './model'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { commonValue } from './selection-properties'
import { applyWholeTextStyle } from './text'
import { MenuSelect, type MenuSelectOption } from './MenuSelect'

type FigmaTextSizingMode = 'width' | 'height' | 'fixed'

function TextSizingModeIcon({ mode }: { mode: FigmaTextSizingMode }) {
  if (mode === 'width') {
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.5 7h9M9 4.5 11.5 7 9 9.5M2.5 3.5v7" />
      </svg>
    )
  }
  if (mode === 'height') {
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.5 3h9M2.5 6.5h6M9.5 6v5.5M7.5 9.5l2 2 2-2" />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.25" y="2.25" width="9.5" height="9.5" rx="1.5" />
      <path d="M4.5 5.25h5M4.5 8.75h5" />
    </svg>
  )
}

const FIGMA_MODES: readonly { value: FigmaTextSizingMode; label: string }[] = [
  { value: 'width', label: '自动宽度' },
  { value: 'height', label: '自动高度' },
  { value: 'fixed', label: '固定尺寸' },
]

export function TextSizingControls({ editor, nodes, sketch = false, disabled = false }: {
  editor: Editor
  nodes: DesignNode[]
  sketch?: boolean
  disabled?: boolean
}) {
  const { tr } = usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const busyOrActive = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const editableNodeIds = nodes
    .map(target => target.id)
    .filter(id =>
      !!doc.nodes[id] &&
      protectedNodeReason(doc, id, protectedScope) === null &&
      !isEffectivelyLocked(doc, id, parents),
    )
  const controlsDisabled = Boolean(
    disabled || readOnly || editor.readOnly || busyOrActive || editor.state.busy || editor.interactionActive ||
    isProtectedPage(doc, page) || editableNodeIds.length === 0,
  )
  const setSizing = (patch: Partial<Sizing> | ((current: Sizing) => Partial<Sizing>)) => {
    if (disabled || editor.readOnly || editor.state.busy || editor.interactionActive) return
    if (!commitPendingEdits(editor)) return
    const currentDoc = editor.state.doc
    if (isProtectedPage(currentDoc, editor.state.page)) return
    const currentParents = editor.parentMap(currentDoc)
    const currentScope = createProtectedNodeScope(currentDoc, currentParents)
    const targetIds = nodes
      .map(target => target.id)
      .filter(id =>
        !!currentDoc.nodes[id] &&
        protectedNodeReason(currentDoc, id, currentScope) === null &&
        !isEffectivelyLocked(currentDoc, id, currentParents),
      )
    if (!targetIds.length) return
    editor.updateProperties(targetIds, node => {
      const current = { ...defaultSizing(), ...node.sizing }
      const next = typeof patch === 'function' ? patch(current) : patch
      node.sizing = { ...current, ...next }
      applyWholeTextStyle(node, { wrap: node.sizing.width !== 'hug' })
    }, '调整文字尺寸模式')
  }
  if (sketch) {
    const allowFill = nodes.every(node => {
      const container = doc.nodes[parents.get(node.id) || '']
      return !!container?.layout && container.layout.mode !== 'none' && !node.sizing?.absolute
    })
    return <div className="text-sizing-axes">
      {(['width', 'height'] as const).map(axis => {
        const mode = commonValue(nodes.map(node => node.sizing?.[axis] ?? 'fixed'))
        const label = tr(axis === 'width' ? '宽度模式' : '高度模式')
        const options: MenuSelectOption[] = [
          ...(mode === undefined ? [{ value: '', label: tr('混合'), disabled: true }] : []),
          { value: 'fixed', label: tr('固定') },
          { value: 'hug', label: tr('适应') },
          ...((allowFill || mode === 'fill') ? [{ value: 'fill', label: tr('填充'), disabled: !allowFill }] : []),
        ]
        return <label key={axis}><span>{tr(axis === 'width' ? '宽度' : '高度')}</span>
          <MenuSelect label={label} value={mode ?? ''} options={options} disabled={controlsDisabled}
            onChange={value => setSizing({ [axis]: value as Sizing['width'] })} />
        </label>
      })}
    </div>
  }
  const mode: FigmaTextSizingMode | undefined = commonValue(nodes.map(node =>
    node.sizing?.width === 'hug' && node.sizing?.height === 'hug' ? 'width'
      : node.sizing?.height === 'hug' ? 'height' : 'fixed'))
  const applyMode = (next: FigmaTextSizingMode) => {
    if (controlsDisabled) return
    setSizing(current => next === 'width'
      ? { width: 'hug', height: 'hug' }
      : next === 'height'
        ? { width: current.width === 'hug' ? 'fixed' : current.width, height: 'hug' }
        : { width: 'fixed', height: 'fixed' })
  }
  return (
    <div
      className="figma-text-sizing-field figma-text-sizing-segmented"
      data-testid="figma-text-sizing-segmented"
      role="radiogroup"
      aria-label={tr('文字尺寸模式')}
      onKeyDown={event => {
        if (controlsDisabled) return
        if (!isPlainKey(event) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        const order = FIGMA_MODES.map(item => item.value)
        const currentIndex = mode ? order.indexOf(mode) : 0
        const nextIndex = event.key === 'Home' ? 0
          : event.key === 'End' ? order.length - 1
            : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length
        const next = order[nextIndex]
        applyMode(next)
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-sizing-mode="${next}"]`)?.focus({ preventScroll: true })
      }}
    >
      {FIGMA_MODES.map((item, idx) => {
        const active = mode === item.value
        const label = tr(item.label)
        return (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={label}
            disabled={controlsDisabled}
            tabIndex={active || (mode === undefined && idx === 0) ? 0 : -1}
            data-sizing-mode={item.value}
            onClick={() => applyMode(item.value)}
          >
            <TextSizingModeIcon mode={item.value} />
          </button>
        )
      })}
    </div>
  )
}
