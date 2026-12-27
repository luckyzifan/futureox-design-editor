import { isPlainKey } from './modal-keyboard'
import { useEditorReadOnly } from './editor-selectors'
import { usePropertyText } from './property-interface-messages'
import { useEffect, useRef, useState } from 'react'
import { AlignLeft, AlignCenterHorizontal, AlignRight, AlignStartVertical, AlignCenterVertical, AlignEndVertical, FlipHorizontal2, FlipVertical2, AlignHorizontalDistributeCenter, AlignVerticalDistributeCenter, MoreHorizontal, Grid2X2, RotateCcw, RotateCw } from 'lucide-react'
import type { Editor } from './engine'
import { alignmentAvailability, alignSelection, canTidySelection, previewAlignment, previewTidy, tidySelection } from './alignment-availability'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { dispatchEditorCommand } from './editor-commands'
import { isMultiFrameSelection } from './multi-edit'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { decomposeLayerMatrix, preferredNodeFlipAxis } from './rotation-field'

export function FlipControls({ editor }: { editor: Editor }) {
  const { tr } = usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const { uiMode, figmaPropertyLabels } = useInterfacePreferences()
  const showLabels = uiMode === 'figma' && figmaPropertyLabels
  const [optionHeld, setOptionHeld] = useState(false)
  useEffect(() => {
    if (uiMode !== 'sketch') { setOptionHeld(false); return }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setOptionHeld(event.altKey)
    }
    const clear = () => setOptionHeld(false)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('blur', clear)
    }
  }, [uiMode])
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const editBlocked = readOnly || isProtectedPage(doc, editor.state.page) ||
    editor.state.selection.some(id => protectedNodeReason(doc, id, protectedScope) !== null)
  const ids = editor.topSelection()
  const multiFrame = isMultiFrameSelection(doc, editor.topSelection(true))
  const disabled = editBlocked || editor.state.busy || editor.interactionActive || !ids.length || (!multiFrame && editor.selectionSplitsLocked()) ||
    editor.state.selection.some(id => doc.nodes[id]?.kind === 'section')
  // The flip buttons are toggles: reflect each layer's own local mirror state
  // (not inherited parent mirrors) so children inside a flipped group stay accurate.
  const mirrors = ids.flatMap(id => {
    const n = editor.state.doc.nodes[id]
    return n ? [decomposeLayerMatrix(n.transform, preferredNodeFlipAxis(n.id, n.transform))] : []
  })
  const pressed = {
    'flip-horizontal': mirrors.length > 0 && mirrors.every(mirror => mirror.flipH),
    'flip-vertical': mirrors.length > 0 && mirrors.every(mirror => mirror.flipV),
  }
  // lucide names FlipHorizontal2/FlipVertical2 after the dashed axis, not the
  // mirror direction: FlipHorizontal2 draws carets over a horizontal axis (a
  // vertical flip). Map each command to the icon that points across its own
  // axis so the Sketch inspector buttons match their actions (#3097).
  const flipIcons = {
    'flip-horizontal': FlipVertical2,
    'flip-vertical': FlipHorizontal2,
  } as const
  return <>
    {([['flip-horizontal', '水平翻转', '逆时针旋转 90°', 'rotate-90-left'],
      ['flip-vertical', '垂直翻转', '顺时针旋转 90°', 'rotate-90-right']] as const).map(([command, title, rotateTitle, rotateCommand]) => {
      const rotate = uiMode === 'sketch' && optionHeld
      const Icon = rotate ? (command === 'flip-horizontal' ? RotateCcw : RotateCw) : flipIcons[command]
      const label = tr(rotate ? rotateTitle : title)
      return <button type="button" key={command} title={label} aria-label={label} disabled={disabled}
        aria-pressed={rotate ? undefined : pressed[command]} data-option-command={rotate ? rotateCommand : undefined}
        onClick={event => {
          if (disabled) return
          void dispatchEditorCommand(editor, (event.altKey || optionHeld) && uiMode === 'sketch' ? rotateCommand : command)
        }}><Icon size={16}/>
        {showLabels && <span className="property-control-caption" aria-hidden="true">{label}</span>}</button>
    })}
  </>
}

export function AlignmentControls({ editor, compact = false, vectorOnly = false }: { editor: Editor; compact?: boolean; vectorOnly?: boolean }) {
  const { tr } = usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const { uiMode, locale, figmaPropertyLabels } = useInterfacePreferences()
  const availability = alignmentAvailability(editor)
  const sketch = uiMode === 'sketch'
  const showLabels = !sketch && figmaPropertyLabels
  const [optionHeld, setOptionHeld] = useState(false)
  const hovered = useRef<{ axis: 'x' | 'y'; mode: 'start' | 'center' | 'end' | 'distribute' } | null>(null)
  const moreRef = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (moreRef.current?.open && !moreRef.current.contains(event.target as Node)) moreRef.current.open = false
    }
    const blur = () => { if (moreRef.current?.open) moreRef.current.open = false }
    document.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('blur', blur)
    return () => { document.removeEventListener('pointerdown', dismiss, true); window.removeEventListener('blur', blur) }
  }, [])
  const clear = () => {
    hovered.current = null
    editor.setLiveArrangement(null)
  }
  const clearPreview = sketch ? clear : undefined
  const tidyPreview = useRef<Editor['liveArrangement']>(null)
  const clearTidy = () => {
    if (tidyPreview.current && editor.liveArrangement === tidyPreview.current) editor.setLiveArrangement(null)
    tidyPreview.current = null
  }
  useEffect(() => {
    window.addEventListener('blur', clearTidy)
    return () => {
      window.removeEventListener('blur', clearTidy)
      clearTidy()
    }
  }, [editor, sketch, readOnly, compact])
  useEffect(() => {
    if (!sketch) { setOptionHeld(false); return }
    const modifiers = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.type === 'keydown' && hovered.current && !event.defaultPrevented &&
          !event.isComposing && event.keyCode !== 229 && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        event.preventDefault()
        clear()
        return
      }
      if (event.key !== 'Alt') return
      setOptionHeld(event.altKey)
      const control = hovered.current
      if (control && control.mode !== 'distribute') previewAlignment(editor, control.axis, control.mode, event.altKey)
    }
    const blur = () => {
      hovered.current = null
      setOptionHeld(false)
      editor.setLiveArrangement(null)
    }
    window.addEventListener('keydown', modifiers, true)
    window.addEventListener('keyup', modifiers, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', modifiers, true)
      window.removeEventListener('keyup', modifiers, true)
      window.removeEventListener('blur', blur)
      if (hovered.current) {
        hovered.current = null
        editor.setLiveArrangement(null)
      }
    }
  }, [editor, sketch])
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const editBlocked = readOnly || isProtectedPage(doc, editor.state.page) ||
    editor.state.selection.some(id => protectedNodeReason(doc, id, protectedScope) !== null)
  const hasLockedSelection = editor.state.selection.some(id => isEffectivelyLocked(doc, id, parents))
  const canAttemptFrame = sketch && optionHeld && !!editor.state.selection.length &&
    !editBlocked && !hasLockedSelection && !editor.state.busy && !editor.interactionActive
  const canTidy = canTidySelection(editor)
  const tidyLabel = locale === 'en' ? 'Tidy' : '整理'
  const positions = [
    ['x', 'start', '左对齐', AlignLeft], ['x', 'center', '水平居中', AlignCenterHorizontal], ['x', 'end', '右对齐', AlignRight],
    ['y', 'start', '顶对齐', AlignStartVertical], ['y', 'center', '垂直居中', AlignCenterVertical], ['y', 'end', '底对齐', AlignEndVertical],
    ['x', 'distribute', '水平等距分布', AlignHorizontalDistributeCenter], ['y', 'distribute', '垂直等距分布', AlignVerticalDistributeCenter],
  ] as const
  const buttons = (controls: readonly typeof positions[number][]) => controls.map(([axis, mode, title, Icon]) => <button
    type="button" key={`${axis}:${mode}`} title={tr(title)} aria-label={tr(title)}
    disabled={mode === 'distribute' ? !availability.distribute : !availability.align && !canAttemptFrame}
    onPointerEnter={sketch ? event => {
      if (editBlocked || hasLockedSelection) return
      hovered.current = { axis, mode }
      setOptionHeld(event.altKey)
      previewAlignment(editor, axis, mode, event.altKey && mode !== 'distribute')
    } : undefined}
    onPointerLeave={clearPreview} onBlur={clearPreview}
    onClick={event => {
      hovered.current = null
      if (mode === 'distribute' ? !availability.distribute : !availability.align && !canAttemptFrame) return
      alignSelection(editor, axis, mode, sketch && (event.altKey || optionHeld) && mode !== 'distribute')
      event.currentTarget.closest('details')?.removeAttribute('open')
    }}><Icon size={16}/>
      {showLabels && <span className="property-control-caption" aria-hidden="true">{tr(title)}</span>}</button>)
  return <div className={`alignment-controls${compact ? ' compact-alignment' : ''}`} role="group" data-property-labels={showLabels || undefined} aria-label={tr(compact ? "对齐" : "对齐与翻转")}>
    {buttons((compact || vectorOnly) && !sketch ? positions.slice(0, 6) : positions)}
    {compact && !vectorOnly && !sketch && <details ref={moreRef} className="alignment-more" onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open || !isPlainKey(event)) return
      event.preventDefault()
      clearPreview?.()
      event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary aria-label={tr("更多对齐选项")} title={tr("更多对齐选项")}><MoreHorizontal size={16}/>
        {showLabels && <span className="property-control-caption" aria-hidden="true">{tr("更多对齐选项")}</span>}</summary>
      <div>{buttons(positions.slice(6))}</div>
    </details>}
    {!compact && !vectorOnly && <FlipControls editor={editor}/>}
    {compact && !vectorOnly && <button type="button" title={tidyLabel} aria-label={tidyLabel}
      disabled={!canTidy} onPointerEnter={() => {
        if (!canTidy) return
        previewTidy(editor)
        tidyPreview.current = editor.liveArrangement
      }}
      onPointerLeave={clearTidy} onBlur={clearTidy}
      onClick={() => { if (canTidy) tidySelection(editor) }}><Grid2X2 size={16} /></button>}
  </div>
}
