import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ColorInput } from './ColorInput'
import { NumberField } from './fields'
import { PendingEditContext } from './pending-edit-context'
import {
  MESH_COORDINATE_MAX,
  MESH_COORDINATE_MIN,
  clampMeshCoordinate,
  createMeshPreset,
  defaultMeshGradient,
  MAX_MESH_AXIS,
  meshCssPreviewStyle,
  resizeMeshGradient,
  type MeshGradient,
  type MeshPresetId,
} from './mesh-gradient'
import {
  gradientCanvasEdit,
  selectGradientCanvasMeshPoint,
  subscribeGradientCanvasEdit,
  type GradientCanvasEdit,
} from './gradient-canvas-edit'
import { usePropertyText } from './property-interface-messages'

import type { ColorSettings } from './color'
import type { Editor } from './engine'
import type { DesignDocument, Paint } from './model'

const MESH_PRESETS: readonly [MeshPresetId, string][] = [
  ['aurora', '极光'],
  ['sunset', '暮霞'],
  ['ocean', '深海'],
  ['peach', '蜜桃'],
]

type MeshPaintTarget = {
  nodeId: string
  channel: 'fill' | 'stroke'
  index: number
  paintId?: string
}

type MeshPaintHint = {
  nodeId?: string
  channel?: 'fill' | 'stroke'
  paintId?: string
}

function paintMatchesMesh(paint: Paint, mesh: MeshGradient, hint: MeshPaintHint): boolean {
  if (paint.kind !== 'mesh') return false
  if (hint.paintId) return paint.id === hint.paintId
  return paint.mesh === mesh
}

function findMeshTarget(editor: Editor, mesh: MeshGradient, hint: MeshPaintHint): MeshPaintTarget | null {
  const doc = editor.state.doc
  const channels: readonly ('fill' | 'stroke')[] = hint.channel ? [hint.channel] : ['fill', 'stroke']
  const visit = (nodeId: string): MeshPaintTarget | null => {
    const node = doc.nodes[nodeId]
    if (!node) return null
    for (const channel of channels) {
      if (channel === 'fill') {
        const fills = node.fills ?? []
        for (let index = 0; index < fills.length; index++) {
          const paint = fills[index]
          if (paint && paintMatchesMesh(paint, mesh, hint)) {
            return { nodeId, channel, index, paintId: paint.id }
          }
        }
      } else {
        const strokes = node.strokes ?? []
        for (let index = 0; index < strokes.length; index++) {
          const stroke = strokes[index]
          const paint = stroke?.paint
          if (paint && paintMatchesMesh(paint, mesh, hint)) {
            return { nodeId, channel, index, paintId: paint.id }
          }
        }
      }
    }
    return null
  }
  if (hint.nodeId) {
    const hit = visit(hint.nodeId)
    if (hit) return hit
  }
  for (const id of editor.state.selection) {
    const hit = visit(id)
    if (hit) return hit
  }
  for (const id of Object.keys(doc.nodes)) {
    const hit = visit(id)
    if (hit) return hit
  }
  const uniqueMesh = (ids: readonly string[]): MeshPaintTarget | null => {
    let found: MeshPaintTarget | null = null
    for (const nodeId of ids) {
      const node = doc.nodes[nodeId]
      if (!node) continue
      for (const channel of channels) {
        if (channel === 'fill') {
          const fills = node.fills ?? []
          for (let index = 0; index < fills.length; index++) {
            const paint = fills[index]
            if (!paint || paint.kind !== 'mesh') continue
            if (found) return null
            found = { nodeId, channel, index, paintId: paint.id }
          }
        } else {
          const strokes = node.strokes ?? []
          for (let index = 0; index < strokes.length; index++) {
            const paint = strokes[index]?.paint
            if (!paint || paint.kind !== 'mesh') continue
            if (found) return null
            found = { nodeId, channel, index, paintId: paint.id }
          }
        }
      }
    }
    return found
  }
  if (hint.nodeId) {
    const hit = uniqueMesh([hint.nodeId])
    if (hit) return hit
  }
  const selected = uniqueMesh(editor.state.selection)
  if (selected) return selected
  return uniqueMesh(Object.keys(doc.nodes))
}

function applyMeshPreview(draft: DesignDocument, target: MeshPaintTarget, next: MeshGradient) {
  const node = draft.nodes[target.nodeId]
  if (!node) return
  if (target.channel === 'fill') {
    const paint = node.fills?.[target.index]
    if (!paint || paint.kind !== 'mesh') return
    paint.mesh = next
    return
  }
  const stroke = node.strokes?.[target.index]
  if (!stroke || stroke.paint.kind !== 'mesh') return
  stroke.paint.mesh = next
}

function meshMatchesPreset(mesh: MeshGradient, id: MeshPresetId): boolean {
  const preset = createMeshPreset(id)
  if (mesh.rows !== preset.rows || mesh.columns !== preset.columns) return false
  if (mesh.points.length !== preset.points.length) return false
  return mesh.points.every((point, index) => {
    const expected = preset.points[index]
    if (!expected) return false
    return (
      Math.abs(point.x - expected.x) < 0.0005 &&
      Math.abs(point.y - expected.y) < 0.0005 &&
      Math.abs((point.opacity ?? 1) - 1) < 0.0005 &&
      point.color.toLowerCase() === expected.color.toLowerCase()
    )
  })
}

function detectPreset(mesh: MeshGradient): MeshPresetId | null {
  for (const [id] of MESH_PRESETS) {
    if (meshMatchesPreset(mesh, id)) return id
  }
  return null
}

export function MeshGradientEditor({
  mesh: rawMesh,
  colorSettings,
  onChange,
  editor: editorProp,
  nodeId,
  channel,
  paintId,
}: {
  mesh?: MeshGradient
  colorSettings?: ColorSettings
  onChange: (next: MeshGradient) => void
  editor?: Editor | null
  nodeId?: string
  channel?: 'fill' | 'stroke'
  paintId?: string
}) {
  const { tr } = usePropertyText()
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const editorRef = useRef<Editor | null>(editor)
  editorRef.current = editor
  const mesh = rawMesh ?? defaultMeshGradient()
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [chosenPreset, setChosenPreset] = useState<MeshPresetId | null>(null)
  const chosenPresetMeshRef = useRef<MeshGradient | null>(null)
  const [draftMesh, setDraftMesh] = useState<MeshGradient | null>(null)
  const canvasEdit = useSyncExternalStore(subscribeGradientCanvasEdit, gradientCanvasEdit)
  const ownsEdit = (edit: GradientCanvasEdit | null): boolean =>
    !!edit && !!nodeId && !!paintId && edit.nodeId === nodeId && edit.paintId === paintId &&
    (!editor || (edit.session === editor.sessionGeneration && edit.page === editor.state.page))
  const selectMeshIndex = (index: number) => {
    setSelectedIndex(index)
    const active = gradientCanvasEdit()
    if (active && ownsEdit(active)) selectGradientCanvasMeshPoint(index)
  }
  const draftRef = useRef<MeshGradient | null>(null)
  const draggingRef = useRef<{
    index: number
    pointerId: number
    moved: boolean
    cleanup: () => void
    target: MeshPaintTarget | null
  } | null>(null)
  const previewingRef = useRef(false)
  const padRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => () => {
    draggingRef.current?.cleanup()
    draggingRef.current = null
    draftRef.current = null
    if (previewingRef.current) {
      previewingRef.current = false
      editorRef.current?.clearTransientPreview()
    }
  }, [])

  // A preset highlight belongs to one layer/paint; clear it when the target
  // changes so the previous layer's choice cannot leak onto the new mesh.
  useEffect(() => {
    chosenPresetMeshRef.current = null
    setChosenPreset(null)
  }, [nodeId, paintId])

  // Also drop a stale manual choice when the mesh prop itself is replaced
  // (layer/undo/paint changes), unless it is the preset mesh we just emitted.
  useEffect(() => {
    if (chosenPresetMeshRef.current && rawMesh === chosenPresetMeshRef.current) {
      chosenPresetMeshRef.current = null
      return
    }
    chosenPresetMeshRef.current = null
    setChosenPreset(null)
  }, [rawMesh])

  const displayMesh = draftMesh ?? mesh
  const activeIdx = Math.min(selectedIndex, Math.max(0, displayMesh.points.length - 1))
  useEffect(() => {
    if (canvasEdit && ownsEdit(canvasEdit) && canvasEdit.selectedMeshPoint !== undefined &&
        canvasEdit.selectedMeshPoint >= 0 && canvasEdit.selectedMeshPoint < displayMesh.points.length) {
      setSelectedIndex(canvasEdit.selectedMeshPoint)
    }
  }, [canvasEdit, nodeId, paintId, editor, displayMesh.points.length])
  const activePoint = displayMesh.points[activeIdx] ?? { x: 0, y: 0, color: '#4f46e5', opacity: 1 }
  const activePreset = chosenPreset ?? detectPreset(displayMesh)

  const patchPoint = (source: MeshGradient, index: number, patch: Partial<MeshGradient['points'][number]>): MeshGradient => ({
    ...source,
    points: source.points.map((pt, i) => (i === index ? { ...pt, ...patch } : pt)),
  })

  const updatePoint = (index: number, patch: Partial<MeshGradient['points'][number]>) => {
    setChosenPreset(null)
    onChange(patchPoint(mesh, index, patch))
  }

  const clearTransientPreview = () => {
    if (!previewingRef.current) return
    previewingRef.current = false
    editorRef.current?.clearTransientPreview()
  }

  const finishDrag = (commit: boolean, pointerId?: number) => {
    const active = draggingRef.current
    if (!active) return
    if (pointerId !== undefined && active.pointerId !== pointerId) return
    draggingRef.current = null
    active.cleanup()
    if (padRef.current?.hasPointerCapture?.(active.pointerId)) {
      padRef.current.releasePointerCapture(active.pointerId)
    }
    clearTransientPreview()
    const finalDraft = commit && active.moved ? draftRef.current : null
    draftRef.current = null
    setDraftMesh(null)
    if (!finalDraft) return
    const currentEditor = editorRef.current
    if (currentEditor && !currentEditor.interactionActive && !currentEditor.state.busy) {
      currentEditor.begin('调整网格渐变')
      if (currentEditor.interactionActive) {
        try {
          onChangeRef.current(finalDraft)
          currentEditor.commit()
        } catch (error) {
          currentEditor.cancel()
          throw error
        }
        return
      }
    }
    onChangeRef.current(finalDraft)
  }
  const finishDragRef = useRef(finishDrag)
  finishDragRef.current = finishDrag

  const moveVertexFromPointer = (index: number, clientX: number, clientY: number) => {
    const rect = padRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    const x = clampMeshCoordinate((clientX - rect.left) / rect.width)
    const y = clampMeshCoordinate((clientY - rect.top) / rect.height)
    const next = patchPoint(draftRef.current ?? mesh, index, { x, y })
    if (draggingRef.current) draggingRef.current.moved = true
    setChosenPreset(null)
    draftRef.current = next
    setDraftMesh(next)
    const target = draggingRef.current?.target
    const currentEditor = editorRef.current
    if (target && currentEditor) {
      const previewed = currentEditor.setTransientPreview(draft => {
        applyMeshPreview(draft, target, next)
      })
      if (previewed) previewingRef.current = true
    }
  }

  const lines: { key: string; x1: number; y1: number; x2: number; y2: number }[] = []
  for (let r = 0; r < displayMesh.rows; r++) {
    for (let c = 0; c < displayMesh.columns; c++) {
      const p = displayMesh.points[r * displayMesh.columns + c]
      if (!p) continue
      if (c + 1 < displayMesh.columns) {
        const right = displayMesh.points[r * displayMesh.columns + c + 1]
        if (right) lines.push({ key: `h-${r}-${c}`, x1: p.x * 100, y1: p.y * 100, x2: right.x * 100, y2: right.y * 100 })
      }
      if (r + 1 < displayMesh.rows) {
        const down = displayMesh.points[(r + 1) * displayMesh.columns + c]
        if (down) lines.push({ key: `v-${r}-${c}`, x1: p.x * 100, y1: p.y * 100, x2: down.x * 100, y2: down.y * 100 })
      }
    }
  }

  return (
    <div className="mesh-gradient-editor" data-testid="mesh-gradient-editor">
      <div className="field-grid">
        <NumberField
          label={tr('网格行数')}
          value={mesh.rows}
          min={2}
          max={MAX_MESH_AXIS}
          step={1}
          onChange={rows => {
            selectMeshIndex(0)
            setChosenPreset(null)
            onChange(resizeMeshGradient(mesh, rows, mesh.columns, colorSettings))
          }}
        />
        <NumberField
          label={tr('网格列数')}
          value={mesh.columns}
          min={2}
          max={MAX_MESH_AXIS}
          step={1}
          onChange={columns => {
            selectMeshIndex(0)
            setChosenPreset(null)
            onChange(resizeMeshGradient(mesh, mesh.rows, columns, colorSettings))
          }}
        />
      </div>

      <div
        className="mesh-preset-row"
        role="group"
        aria-label={tr('网格渐变预设')}
        data-testid="mesh-preset-row"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4, margin: '6px 0' }}
      >
        {MESH_PRESETS.map(([id, label]) => {
          const pressed = activePreset === id
          return (
            <button
              key={id}
              type="button"
              className="mesh-preset-button"
              data-mesh-preset={id}
              aria-pressed={pressed}
              onClick={() => {
                const next = resizeMeshGradient(createMeshPreset(id), mesh.rows, mesh.columns, colorSettings)
                selectMeshIndex(0)
                setChosenPreset(id)
                chosenPresetMeshRef.current = next
                onChange(next)
              }}
              style={{
                minWidth: 0,
                minHeight: 24,
                padding: '3px 8px',
                border: pressed ? '1px solid var(--workspace-accent, #0d99ff)' : '1px solid var(--workspace-border, #d4d4d8)',
                borderRadius: 999,
                background: pressed ? 'color-mix(in srgb, var(--workspace-accent, #0d99ff) 16%, var(--workspace-panel))' : 'var(--workspace-field, #f4f4f5)',
                color: pressed ? 'var(--workspace-accent, #0d99ff)' : 'var(--workspace-text, #111827)',
                font: 'inherit',
                fontSize: 11,
                lineHeight: 1.3,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                cursor: 'pointer',
              }}
            >
              {tr(label)}
            </button>
          )
        })}
      </div>

      <div style={{ padding: '16px 14px', marginBottom: 8 }}>
        <div
          ref={padRef}
          role="application"
          aria-label={tr('网格渐变控制面板')}
          data-testid="mesh-gradient-pad"
          style={{
            position: 'relative',
            width: '100%',
            height: 148,
            overflow: 'visible',
            touchAction: 'none',
          }}
          onPointerMove={event => {
            if (draggingRef.current?.pointerId === event.pointerId) {
              moveVertexFromPointer(draggingRef.current.index, event.clientX, event.clientY)
            }
          }}
          onPointerUp={event => {
            finishDrag(true, event.pointerId)
          }}
          onPointerCancel={event => {
            finishDrag(false, event.pointerId)
          }}
          onLostPointerCapture={event => {
            if (draggingRef.current?.pointerId === event.pointerId) {
              finishDrag(false, event.pointerId)
            }
          }}
        >
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 6,
              overflow: 'hidden',
              border: '1px solid rgba(128,128,128,0.35)',
              background: 'repeating-conic-gradient(#d8dbe2 0% 25%, #ffffff 0% 50%) 50% / 12px 12px',
              pointerEvents: 'none',
            }}
          >
            <div
              data-testid="mesh-gradient-pad-preview"
              style={{
                position: 'absolute',
                inset: 0,
                ...meshCssPreviewStyle(displayMesh),
                pointerEvents: 'none',
              }}
            />
          </div>
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
          >
            {lines.map(line => (
              <line
                key={line.key}
                x1={line.x1}
                y1={line.y1}
                x2={line.x2}
                y2={line.y2}
                stroke="rgba(255,255,255,0.65)"
                strokeWidth={0.8}
                strokeDasharray="2 1.5"
              />
            ))}
          </svg>

          {displayMesh.points.map((pt, index) => {
            const r = Math.floor(index / displayMesh.columns) + 1
            const c = (index % displayMesh.columns) + 1
            const selected = index === activeIdx
            return (
              <button
                key={index}
                type="button"
                data-mesh-point={index}
                aria-pressed={selected}
                aria-label={`${tr('网格顶点')} ${r},${c}`}
                onClick={() => selectMeshIndex(index)}
                onPointerDown={event => {
                  if (event.button !== 0 || event.isPrimary === false) return
                  event.stopPropagation()
                  draggingRef.current?.cleanup()
                  clearTransientPreview()
                  selectMeshIndex(index)
                  draftRef.current = mesh
                  const pointerId = event.pointerId
                  const onWinUp = (e: PointerEvent) => finishDragRef.current(true, e.pointerId)
                  const onWinCancel = (e: PointerEvent) => finishDragRef.current(false, e.pointerId)
                  const onWinKeyDown = (e: KeyboardEvent) => {
                    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
                    e.preventDefault()
                    e.stopPropagation()
                    finishDragRef.current(false)
                  }
                  const onWinBlur = () => finishDragRef.current(false)
                  window.addEventListener('pointerup', onWinUp)
                  window.addEventListener('pointercancel', onWinCancel)
                  window.addEventListener('keydown', onWinKeyDown, true)
                  window.addEventListener('blur', onWinBlur)
                  const target = editor ? findMeshTarget(editor, mesh, { nodeId, channel, paintId }) : null
                  draggingRef.current = {
                    index,
                    pointerId,
                    moved: false,
                    cleanup: () => {
                      window.removeEventListener('pointerup', onWinUp)
                      window.removeEventListener('pointercancel', onWinCancel)
                      window.removeEventListener('keydown', onWinKeyDown, true)
                      window.removeEventListener('blur', onWinBlur)
                    },
                    target,
                  }
                  padRef.current?.setPointerCapture?.(pointerId)
                }}
                style={{
                  position: 'absolute',
                  left: `${pt.x * 100}%`,
                  top: `${pt.y * 100}%`,
                  width: selected ? 14 : 11,
                  height: selected ? 14 : 11,
                  padding: 0,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  background: pt.color,
                  border: selected ? '2px solid #ffffff' : '1.5px solid rgba(255,255,255,0.85)',
                  boxShadow: selected ? '0 0 0 2px #2563eb' : '0 1px 3px rgba(0,0,0,0.45)',
                  cursor: 'grab',
                }}
              />
            )
          })}
        </div>
      </div>

      <div className="stop-row" data-testid="mesh-active-vertex">
        <ColorInput
          label={`${tr('网格顶点颜色')} ${Math.floor(activeIdx / mesh.columns) + 1},${(activeIdx % mesh.columns) + 1}`}
          value={activePoint.color}
          onChange={color => updatePoint(activeIdx, { color })}
        />
        <NumberField
          label={tr('顶点 X %')}
          value={Math.round(activePoint.x * 1000) / 10}
          min={MESH_COORDINATE_MIN * 100}
          max={MESH_COORDINATE_MAX * 100}
          onChange={v => updatePoint(activeIdx, { x: Math.round(v * 10) / 1000 })}
        />
        <NumberField
          label={tr('顶点 Y %')}
          value={Math.round(activePoint.y * 1000) / 10}
          min={MESH_COORDINATE_MIN * 100}
          max={MESH_COORDINATE_MAX * 100}
          onChange={v => updatePoint(activeIdx, { y: Math.round(v * 10) / 1000 })}
        />
        <NumberField
          label={tr('顶点不透明度 %')}
          value={Math.round((activePoint.opacity ?? 1) * 100)}
          min={0}
          max={100}
          onChange={v => updatePoint(activeIdx, { opacity: Math.max(0, Math.min(1, v / 100)) })}
        />
      </div>
    </div>
  )
}
