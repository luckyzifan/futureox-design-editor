import { useEffect, useRef, useState } from 'react'
import { ColorInput } from './ColorInput'
import { NumberField } from './fields'
import {
  createMeshPreset,
  defaultMeshGradient,
  meshCssPreviewBackground,
  resizeMeshGradient,
  type MeshGradient,
  type MeshPresetId,
} from './mesh-gradient'
import { usePropertyText } from './property-interface-messages'

import type { ColorSettings } from './color'

export function MeshGradientEditor({
  mesh: rawMesh,
  colorSettings,
  onChange,
}: {
  mesh?: MeshGradient
  colorSettings?: ColorSettings
  onChange: (next: MeshGradient) => void
}) {
  const { tr } = usePropertyText()
  const mesh = rawMesh ?? defaultMeshGradient()
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [draftMesh, setDraftMesh] = useState<MeshGradient | null>(null)
  const draftRef = useRef<MeshGradient | null>(null)
  const draggingRef = useRef<{ index: number; pointerId: number; moved: boolean; cleanup: () => void } | null>(null)
  const padRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => () => {
    draggingRef.current?.cleanup()
    draggingRef.current = null
    draftRef.current = null
  }, [])

  const displayMesh = draftMesh ?? mesh
  const activeIdx = Math.min(selectedIndex, Math.max(0, displayMesh.points.length - 1))
  const activePoint = displayMesh.points[activeIdx] ?? { x: 0, y: 0, color: '#4f46e5', opacity: 1 }

  const patchPoint = (source: MeshGradient, index: number, patch: Partial<MeshGradient['points'][number]>): MeshGradient => ({
    ...source,
    points: source.points.map((pt, i) => (i === index ? { ...pt, ...patch } : pt)),
  })

  const updatePoint = (index: number, patch: Partial<MeshGradient['points'][number]>) => {
    onChange(patchPoint(mesh, index, patch))
  }

  const finishDrag = (commit: boolean, pointerId?: number) => {
    const active = draggingRef.current
    if (!active) return
    if (pointerId !== undefined && active.pointerId !== pointerId) return
    draggingRef.current = null
    active.cleanup()
    const finalDraft = commit && active.moved ? draftRef.current : null
    draftRef.current = null
    setDraftMesh(null)
    if (finalDraft) onChangeRef.current(finalDraft)
  }

  const moveVertexFromPointer = (index: number, clientX: number, clientY: number) => {
    const rect = padRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    const x = Math.round(Math.max(-0.25, Math.min(1.25, (clientX - rect.left) / rect.width)) * 1000) / 1000
    const y = Math.round(Math.max(-0.25, Math.min(1.25, (clientY - rect.top) / rect.height)) * 1000) / 1000
    const next = patchPoint(draftRef.current ?? mesh, index, { x, y })
    if (draggingRef.current) draggingRef.current.moved = true
    draftRef.current = next
    setDraftMesh(next)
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
          max={8}
          step={1}
          onChange={rows => {
            setSelectedIndex(0)
            onChange(resizeMeshGradient(mesh, rows, mesh.columns, colorSettings))
          }}
        />
        <NumberField
          label={tr('网格列数')}
          value={mesh.columns}
          min={2}
          max={8}
          step={1}
          onChange={columns => {
            setSelectedIndex(0)
            onChange(resizeMeshGradient(mesh, mesh.rows, columns, colorSettings))
          }}
        />
      </div>

      <div className="mesh-preset-row" style={{ display: 'flex', gap: 4, margin: '6px 0' }}>
        {([
          ['aurora', '极光'],
          ['sunset', '暮霞'],
          ['ocean', '深海'],
          ['peach', '蜜桃'],
        ] as [MeshPresetId, string][]).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="text-button"
            onClick={() => {
              setSelectedIndex(0)
              onChange(resizeMeshGradient(createMeshPreset(id), mesh.rows, mesh.columns, colorSettings))
            }}
          >
            {tr(label)}
          </button>
        ))}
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
        >
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 6,
              overflow: 'hidden',
              border: '1px solid rgba(128,128,128,0.35)',
              background: meshCssPreviewBackground(displayMesh),
              pointerEvents: 'none',
            }}
          />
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
                onClick={() => setSelectedIndex(index)}
                onPointerDown={event => {
                  event.stopPropagation()
                  draggingRef.current?.cleanup()
                  setSelectedIndex(index)
                  draftRef.current = mesh
                  const pointerId = event.pointerId
                  const onWinUp = (e: PointerEvent) => finishDrag(true, e.pointerId)
                  const onWinCancel = (e: PointerEvent) => finishDrag(false, e.pointerId)
                  window.addEventListener('pointerup', onWinUp)
                  window.addEventListener('pointercancel', onWinCancel)
                  draggingRef.current = {
                    index,
                    pointerId,
                    moved: false,
                    cleanup: () => {
                      window.removeEventListener('pointerup', onWinUp)
                      window.removeEventListener('pointercancel', onWinCancel)
                    },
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
          min={-25}
          max={125}
          onChange={v => updatePoint(activeIdx, { x: Math.round(v * 10) / 1000 })}
        />
        <NumberField
          label={tr('顶点 Y %')}
          value={Math.round(activePoint.y * 1000) / 10}
          min={-25}
          max={125}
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
