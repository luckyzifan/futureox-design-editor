import { registerPendingEdit, pendingEditsChanged } from './pending-edits'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { NumericDraftControl } from './NumericDraftControl'
import { useEffect, useRef, useState } from 'react'
import { buildSmartLayoutModelJson } from './sketch-smart-layout-baseline'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
export { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { MenuSelect } from './MenuSelect'

export type SketchSmartLayoutDirection =
  | 'none'
  | 'ltr'
  | 'h-center'
  | 'rtl'
  | 'ttb'
  | 'v-center'
  | 'btt'

export const smartLayoutDirections: readonly {
  id: SketchSmartLayoutDirection
  axis?: 0 | 1
  anchor?: 0 | 1 | 2
  zh: string
  en: string
}[] = [
  { id: 'none', zh: '无', en: 'None' },
  { id: 'ltr', axis: 0, anchor: 0, zh: '从左到右', en: 'Left to Right' },
  { id: 'h-center', axis: 0, anchor: 1, zh: '水平居中', en: 'Horizontally Centered' },
  { id: 'rtl', axis: 0, anchor: 2, zh: '从右到左', en: 'Right to Left' },
  { id: 'ttb', axis: 1, anchor: 0, zh: '从上到下', en: 'Top to Bottom' },
  { id: 'v-center', axis: 1, anchor: 1, zh: '垂直居中', en: 'Vertically Centered' },
  { id: 'btt', axis: 1, anchor: 2, zh: '从下到上', en: 'Bottom to Top' },
]

type RawInferred = {
  _class?: unknown
  axis?: unknown
  layoutAnchor?: unknown
  minSize?: unknown
  maxSize?: unknown
}

export function readSketchSmartLayoutDirection(
  document: DesignDocument,
  node: DesignNode,
): SketchSmartLayoutDirection {
  const raw = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (!raw) return 'none'
  try {
    const parsed = JSON.parse(raw) as RawInferred | null
    if (!parsed || (parsed._class !== 'MSImmutableInferredGroupLayout' && parsed._class !== 'MSInferredGroupLayout'))
      return 'none'
    const axis = parsed.axis
    const anchor = parsed.layoutAnchor === undefined ? 0 : parsed.layoutAnchor
    const match = smartLayoutDirections.find(entry => entry.axis === axis && entry.anchor === anchor)
    return match ? match.id : 'none'
  } catch {
    return 'none'
  }
}

/** Rebuild measurements after rebasing a group without rewriting its source direction or limits. */
export function rebaseSketchSmartLayout(document: DesignDocument, node: DesignNode) {
  const direction = readSketchSmartLayoutDirection(document, node)
  const spec = smartLayoutDirections.find(entry => entry.id === direction)
  const raw = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (!raw || spec?.axis === undefined || spec.anchor === undefined) return
  const archived = JSON.parse(raw) as RawInferred
  const limit = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  setSketchNodeBinding(document, node, 'sketchSmartLayout',
    buildSmartLayoutModelJson(document, node, spec.axis, spec.anchor, limit(archived.minSize), limit(archived.maxSize)))
}
export function readSketchSmartLayoutLimits(
  document: DesignDocument,
  node: DesignNode,
): { minSize: number; maxSize: number } {
  const raw = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (!raw) return { minSize: 0, maxSize: 0 }
  try {
    const parsed = JSON.parse(raw) as RawInferred | null
    const sanitize = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
    return {
      minSize: sanitize(parsed?.minSize),
      maxSize: sanitize(parsed?.maxSize),
    }
  } catch {
    return { minSize: 0, maxSize: 0 }
  }
}

export function applySketchSmartLayoutDirection(
  document: DesignDocument,
  node: DesignNode,
  direction: SketchSmartLayoutDirection,
  limits?: { minSize?: number; maxSize?: number },
) {
  if (direction === 'none') {
    deleteSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
    deleteSketchNodeBinding(document, node, 'sketchSmartLayout')
    return
  }
  const spec = smartLayoutDirections.find(entry => entry.id === direction)
  if (!spec || spec.axis === undefined || spec.anchor === undefined) return
  const previousDirection = readSketchSmartLayoutDirection(document, node)
  const previousSpec = smartLayoutDirections.find(entry => entry.id === previousDirection)
  const sameAxis = previousSpec?.axis !== undefined && previousSpec.axis === spec.axis
  const existingLimits = sameAxis ? readSketchSmartLayoutLimits(document, node) : { minSize: 0, maxSize: 0 }
  const sanitize = (value: unknown, fallback: number) =>
    value === undefined ? fallback : (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  const minSize = sanitize(limits?.minSize, existingLimits.minSize)
  const maxSize = sanitize(limits?.maxSize, existingLimits.maxSize)
  if (minSize > 0 && maxSize > 0 && minSize > maxSize) {
    throw new Error('最小尺寸不能大于最大尺寸')
  }
  deleteSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  deleteSketchNodeBinding(document, node, 'sketchSmartLayout')
  const archivePayload = JSON.stringify({
    _class: 'MSImmutableInferredGroupLayout',
    axis: spec.axis,
    layoutAnchor: spec.anchor,
    ...(minSize > 0 ? { minSize } : {}),
    ...(maxSize > 0 ? { maxSize } : {}),
  })
  setSketchNodeBinding(document, node, 'sketchInferredGroupLayout', archivePayload)
  setSketchNodeBinding(
    document,
    node,
    'sketchSmartLayout',
    buildSmartLayoutModelJson(document, node, spec.axis, spec.anchor, minSize, maxSize),
  )
}

export function supportsSketchSmartLayout(node: DesignNode): boolean {
  if (node.graphic || node.componentSet) return false
  if (node.layout && node.layout.mode !== 'none') return false
  return node.kind === 'group' || node.kind === 'frame' || !!node.component || !!node.instance
}

export function parseSmartLayoutLimitDraft(raw: string): { valid: boolean; value: number } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, value: 0 }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0) return { valid: false, value: 0 }
  return { valid: true, value: parsed }
}

export function validateSmartLayoutLimits(minRaw: string, maxRaw: string): {
  min: number
  max: number
  minInvalid: boolean
  maxInvalid: boolean
  rangeInvalid: boolean
} {
  const parsedMin = parseSmartLayoutLimitDraft(minRaw)
  const parsedMax = parseSmartLayoutLimitDraft(maxRaw)
  const rangeInvalid = parsedMin.valid && parsedMax.valid && parsedMin.value > 0 && parsedMax.value > 0 && parsedMin.value > parsedMax.value
  return {
    min: parsedMin.value,
    max: parsedMax.value,
    minInvalid: !parsedMin.valid || rangeInvalid,
    maxInvalid: !parsedMax.valid || rangeInvalid,
    rangeInvalid,
  }
}

export function SketchSmartLayoutEditor({
  editor,
  doc,
  node,
  ids,
}: {
  editor: Editor
  doc: DesignDocument
  node: DesignNode
  ids: string[]
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const busy = useEditorPanelSlice(editor, panel => panel.busy, Object.is)
  const current = supportsSketchSmartLayout(node) ? readSketchSmartLayoutDirection(doc, node) : 'none'
  const limits = supportsSketchSmartLayout(node) ? readSketchSmartLayoutLimits(doc, node) : { minSize: 0, maxSize: 0 }
  const formatLimit = (value: number) => (value > 0 ? String(value) : '')
  const [minDraft, setMinDraft] = useState(() => formatLimit(limits.minSize))
  const [maxDraft, setMaxDraft] = useState(() => formatLimit(limits.maxSize))
  const focusedAxis = useRef<'min' | 'max' | null>(null)
  useEffect(() => {
    if (focusedAxis.current !== 'min') setMinDraft(formatLimit(limits.minSize))
  }, [node.id, limits.minSize])
  useEffect(() => {
    if (focusedAxis.current !== 'max') setMaxDraft(formatLimit(limits.maxSize))
  }, [node.id, limits.maxSize])
  const pending = useRef<{ min:string; max:string; session:number; owner:string } | null>(null)
  const committing = useRef(false)
  const commitPending = useRef<() => boolean>(() => false)
  const limitOwner = useRef<HTMLDivElement>(null)
  const targetIds = ids.includes(node.id) ? ids : [node.id, ...ids]
  const isLiveLocked = () => {
    const liveDoc = editor.state.doc
    if (editor.readOnly || isProtectedPage(liveDoc, editor.state.page) || !liveDoc.nodes[node.id]) return true
    const liveParents = editor.parentMap(liveDoc)
    const liveScope = createProtectedNodeScope(liveDoc, liveParents)
    return targetIds.some(
      id =>
        isEffectivelyLocked(liveDoc, id, liveParents) ||
        protectedNodeReason(liveDoc, id, liveScope) !== null,
    )
  }
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const locked =
    editorReadOnly ||
    editor.readOnly ||
    isProtectedPage(doc, editor.state.page) ||
    targetIds.some(
      id =>
        isEffectivelyLocked(doc, id, parents) ||
        protectedNodeReason(doc, id, protectedScope) !== null,
    )
  const controlsDisabled = locked || busy || interactionActive
  const liveLockedRef = useRef(isLiveLocked)
  liveLockedRef.current = isLiveLocked
  useEffect(() => {
    const unregister = registerPendingEdit(editor, {
      dirty: () => {
        const draft = pending.current
        if (!draft || committing.current) return false
        if (draft.session !== editor.sessionGeneration || draft.owner !== node.id || liveLockedRef.current()) {
          return false
        }
        return true
      },
      commit: () => commitPending.current(),
      ownsTarget: element => !!limitOwner.current?.contains(element),
    })
    return () => { pending.current = null; unregister() }
  }, [editor, node.id, current])
  useEffect(() => {
    if (!locked || !pending.current) return
    pending.current = null
    pendingEditsChanged(editor)
    setMinDraft(formatLimit(limits.minSize))
    setMaxDraft(formatLimit(limits.maxSize))
  }, [locked, editor, limits.minSize, limits.maxSize])
  if (!supportsSketchSmartLayout(node)) return null
  const label = en ? 'Smart Layout' : '智能布局'
  const minLabel = en ? 'Min Size' : '最小尺寸'
  const maxLabel = en ? 'Max Size' : '最大尺寸'
  const validation = validateSmartLayoutLimits(minDraft, maxDraft)
  const errorText = validation.rangeInvalid
    ? (en ? 'Min Size must be less than or equal to Max Size.' : '最小尺寸不能大于最大尺寸。')
    : (validation.minInvalid || validation.maxInvalid)
      ? (en ? 'Enter a non-negative number.' : '请输入非负数值。')
      : ''
  const revertDrafts = () => {
    const hadPending = !!pending.current
    pending.current = null
    if (hadPending) pendingEditsChanged(editor)
    setMinDraft(formatLimit(limits.minSize))
    setMaxDraft(formatLimit(limits.maxSize))
  }
  const changeLimit = (key:'min'|'max', value:string) => {
    if (locked || editor.readOnly || editor.interactionActive || editor.state.busy) return
    const draft = pending.current ?? { min:minDraft, max:maxDraft, session:editor.sessionGeneration, owner:node.id }
    pending.current = {...draft, [key]:value}
    if (key === 'min') setMinDraft(value)
    else setMaxDraft(value)
    pendingEditsChanged(editor)
  }
  const commitLimits = () => {
    const draft = pending.current
    if (!draft) return true
    if (committing.current) return false
    if (draft.session !== editor.sessionGeneration || draft.owner !== node.id || locked || isLiveLocked()) {
      revertDrafts()
      return true
    }
    if (editor.interactionActive || editor.state.busy) return false
    const {min:nextMinRaw,max:nextMaxRaw} = draft
    const check = validateSmartLayoutLimits(nextMinRaw, nextMaxRaw)
    if (check.minInvalid || check.maxInvalid) return false
    if (check.min !== limits.minSize || check.max !== limits.maxSize) {
      committing.current = true
      try {
        editor.update(ids, (target, document) => {
          if (!supportsSketchSmartLayout(target)) throw Error('图层不支持智能布局')
          const targetDirection = readSketchSmartLayoutDirection(document, target)
          if (targetDirection === 'none') return
          applySketchSmartLayoutDirection(document, target, targetDirection, { minSize: check.min, maxSize: check.max })
        }, '修改智能布局')
        if (editor.lastChangeOutcome === 'rejected') return false
      } finally { committing.current = false }
    }
    if (pending.current === draft) {
      pending.current = null
      pendingEditsChanged(editor)
    }
    return true
  }
  commitPending.current = commitLimits
  return (
    <div className="sketch-smart-layout-editor" data-testid="sketch-smart-layout-editor">
      <label className="labeled-select">
        {label}
        <MenuSelect<SketchSmartLayoutDirection>
          label={label}
          value={current}
          disabled={controlsDisabled}
          options={smartLayoutDirections.map(option => ({
            value: option.id,
            label: en ? option.en : option.zh,
          }))}
          onChange={next => {
            if (locked || editor.readOnly || editor.interactionActive || editor.state.busy) return
            if (next === 'none') {
              revertDrafts()
            } else if (!commitLimits()) {
              return
            }
            editor.update(ids, (target, draft) => {
              if (!supportsSketchSmartLayout(target)) return
              applySketchSmartLayoutDirection(draft, target, next)
            }, '修改智能布局')
          }}
        />
      </label>
      {current !== 'none' && (
        <>
          <div ref={limitOwner} className="field-grid sketch-smart-layout-limits">
            <label>
              <span>{minLabel}</span>
              <NumericDraftControl min={0} max={Number.MAX_SAFE_INTEGER} step={0.01}
                aria-label={minLabel}
                aria-invalid={validation.minInvalid || undefined}
                data-testid="sketch-smart-layout-min-size"
                placeholder={en ? 'Auto' : '自动'}
                disabled={controlsDisabled}
                value={minDraft}
                onFocus={() => { focusedAxis.current = 'min' }}
                onValue={value => changeLimit('min',value)}
                onBlur={event => {
                  focusedAxis.current = null
                  if (commitLimits()) {
                    const parsed = parseSmartLayoutLimitDraft(event.currentTarget.value)
                    if (parsed.valid) setMinDraft(formatLimit(parsed.value))
                  }
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    if (commitLimits()) event.currentTarget.blur()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    revertDrafts()
                    event.currentTarget.blur()
                  }
                }}
              />
            </label>
            <label>
              <span>{maxLabel}</span>
              <NumericDraftControl min={0} max={Number.MAX_SAFE_INTEGER} step={0.01}
                aria-label={maxLabel}
                aria-invalid={validation.maxInvalid || undefined}
                data-testid="sketch-smart-layout-max-size"
                placeholder={en ? 'Auto' : '自动'}
                disabled={controlsDisabled}
                value={maxDraft}
                onFocus={() => { focusedAxis.current = 'max' }}
                onValue={value => changeLimit('max',value)}
                onBlur={event => {
                  focusedAxis.current = null
                  if (commitLimits()) {
                    const parsed = parseSmartLayoutLimitDraft(event.currentTarget.value)
                    if (parsed.valid) setMaxDraft(formatLimit(parsed.value))
                  }
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    if (commitLimits()) event.currentTarget.blur()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    revertDrafts()
                    event.currentTarget.blur()
                  }
                }}
              />
            </label>
          </div>
          {errorText && <p className="sketch-smart-layout-error" role="alert">{errorText}</p>}
        </>
      )}
    </div>
  )
}
