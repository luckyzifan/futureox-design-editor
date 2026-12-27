import { SketchSelect } from './SketchSelect'
import { useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Box, Eye, EyeOff, Minus, RotateCcw, Scan, Trash2, X } from 'lucide-react'
import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { ColorInput } from './ColorInput'
import { NumberField } from './fields'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode, SpatialEffects } from './model'
import { commitPendingEdits } from './pending-edits'
import { inspectorPopoverScale, shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

export type SpatialKind = 'pose' | 'perspective'

const originPresets = [
  ['左上', 'Top left', 0, 0], ['上中', 'Top center', 0.5, 0], ['右上', 'Top right', 1, 0],
  ['左中', 'Center left', 0, 0.5], ['中心', 'Center', 0.5, 0.5], ['右中', 'Center right', 1, 0.5],
  ['左下', 'Bottom left', 0, 1], ['下中', 'Bottom center', 0.5, 1], ['右下', 'Bottom right', 1, 1],
] as const

export type SpatialPosePresetId =
  | 'isometric-top'
  | 'isometric-left'
  | 'isometric-right'
  | 'dimetric'
  | 'card-tilt-left'
  | 'card-tilt-right'
  | 'reset'

export type SpatialPosePreset = {
  id: SpatialPosePresetId
  zh: string
  en: string
  rotateX: number
  rotateY: number
  rotateZ: number
  resetAll?: boolean
}

/** Exact Euler angle presets in our Z-then-Y-then-X pose order:
 * - Isometric Top: Rx(atan(sqrt(2)) ≈ 54.74°) · Rz(45°) -> ±30° equal-length axes
 * - Isometric Left/Right: Rx(asin(1/sqrt(3)) ≈ 35.26°) · Ry(±45°) -> vertical Y + ±30° X
 * - Dimetric: Rx(60°) · Rz(45°) -> exact 2:1 dimetric diamond projection
 * - Card Tilt Left/Right: subtle perspective card angles
 */
export const SPATIAL_POSE_PRESETS: readonly SpatialPosePreset[] = [
  { id: 'isometric-top', zh: '等轴顶面', en: 'Isometric Top', rotateX: 54.74, rotateY: 0, rotateZ: 45 },
  { id: 'isometric-left', zh: '等轴左面', en: 'Isometric Left', rotateX: 35.26, rotateY: 45, rotateZ: 0 },
  { id: 'isometric-right', zh: '等轴右面', en: 'Isometric Right', rotateX: 35.26, rotateY: -45, rotateZ: 0 },
  { id: 'dimetric', zh: '二测投影', en: 'Dimetric', rotateX: 60, rotateY: 0, rotateZ: 45 },
  { id: 'card-tilt-left', zh: '卡片左倾', en: 'Card Tilt Left', rotateX: 8, rotateY: 22, rotateZ: -2 },
  { id: 'card-tilt-right', zh: '卡片右倾', en: 'Card Tilt Right', rotateX: 8, rotateY: -22, rotateZ: 2 },
  { id: 'reset', zh: '重置 3D', en: 'Reset 3D', rotateX: 0, rotateY: 0, rotateZ: 0, resetAll: true },
] as const

function spatialEditBlocked(
  editor: Editor,
  layerId: string,
  uiMode = interfacePreference.getSnapshot().uiMode,
  allowActiveInteraction = false,
): boolean {
  if (editor.readOnly || editor.state.busy || (!allowActiveInteraction && editor.interactionActive)) return true
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return true
  const parents = editor.parentMap(doc)
  if (protectedNodeReason(doc, layerId, createProtectedNodeScope(doc, parents)) !== null) return true
  return uiMode === 'sketch' && isEffectivelyLocked(doc, layerId, parents)
}

export function addSpatialEffect(editor: Editor, layerId: string, kind: SpatialKind) {
  if (spatialEditBlocked(editor, layerId)) return false
  const before = editor.authoredDocument
  editor.updateProperties([layerId], (layer, doc) => {
    if (layer.spatial?.[kind]) return
    if (doc.schemaVersion < 24) doc.schemaVersion = 24
    const spatial = layer.spatial ??= {}
    if (kind === 'pose') spatial.pose = {
      rotateX: 0, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true,
    }
    else spatial.perspective = { distance: Math.max(1, Math.min(1e7, Math.round(Math.max(layer.width, layer.height) * 1.8))), visible: true }
  }, kind === 'pose' ? '添加 3D 变换' : '添加透视')
  return before !== editor.authoredDocument && !!editor.authoredDocument.nodes[layerId]?.spatial?.[kind]
}

export function SpatialEffectRow({ editor, layer, kind, open, onOpen }: {
  editor: Editor; layer: DesignNode; kind: SpatialKind; open: boolean; onOpen: (open: boolean) => void
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const readOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const editorBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy)
  const ownInteractionRef = useRef(false)
  if (!interactionActive && !editor.interactionActive) ownInteractionRef.current = false
  const baseDisabled = readOnly || spatialEditBlocked(editor, layer.id, uiMode, true)
  const externalInteraction = (interactionActive || editor.interactionActive) && !ownInteractionRef.current
  const fieldDisabled = baseDisabled || editorBusy || externalInteraction
  const disabled = baseDisabled || editorBusy || interactionActive || editor.interactionActive
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const name = kind === 'pose' ? label('3D 变换', '3D transform') : label('透视', 'Perspective')
  const settings = `${name} · ${label('设置', 'Settings')}`
  const effect = layer.spatial?.[kind]
  // Inspector props intentionally use committed documents; numeric readouts
  // subscribe only to this layer's live spatial object, not the entire canvas.
  const liveSpatial = useSyncExternalStore(editor.subscribe, () => editor.state.doc.nodes[layer.id]?.spatial ?? layer.spatial)
  const pose = kind === 'pose' ? liveSpatial?.pose : undefined
  const perspective = kind === 'perspective' ? liveSpatial?.perspective : undefined
  const origin = pose?.origin.join(',')
  const hasOriginPreset = originPresets.some(([, , x, y]) => `${x},${y}` === origin)
  const perspOrigin: [number, number] = perspective?.origin ?? [0.5, 0.5]
  const perspOriginKey = perspOrigin.join(',')
  const hasPerspOriginPreset = originPresets.some(([, , x, y]) => `${x},${y}` === perspOriginKey)
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const openRef = useRef(onOpen)
  openRef.current = onOpen
  const close = (restore = false) => {
    if (!commitPendingEdits(editor)) return
    openRef.current(false)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open || !popup.current || !trigger.current) return
    const panel = popup.current, button = trigger.current
    try { panel.showPopover?.() } catch (error) { void error }
    const position = () => {
      const box = button.getBoundingClientRect()
      const { scale, toCss, toSizeCss } = inspectorPopoverScale(panel)
      const margin = 8
      const visualWidth = panel.offsetWidth * scale
      const visualLeft = Math.max(margin, Math.min(box.left - visualWidth - margin, window.innerWidth - visualWidth - margin))
      panel.style.left = `${toCss(visualLeft)}px`
      const chrome = ['.canvas-workspace > .floating-toolbar', '.canvas-workspace .canvas-controls']
        .flatMap(selector => [...document.querySelectorAll<HTMLElement>(selector)])
        .filter(element => element.getClientRects().length)
        .map(element => element.getBoundingClientRect().top)
      const bottom = Math.min(window.innerHeight - margin, ...(chrome.length ? [Math.min(...chrome) - margin] : []))
      panel.style.maxHeight = `${toSizeCss(Math.max(0, bottom - margin))}px`
      const visualHeight = panel.offsetHeight * scale
      const visualTop = Math.max(margin, Math.min(box.top, bottom - visualHeight))
      panel.style.top = `${toCss(visualTop)}px`
    }
    const ownedMenu = () => {
      const control = panel.querySelector<HTMLElement>('[role="combobox"][aria-expanded="true"][aria-controls]')
      const menuId = control?.getAttribute('aria-controls')
      return menuId ? document.getElementById(menuId) : null
    }
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node) || panel.contains(target) || button.contains(target) || ownedMenu()?.contains(target)) return
      // ColorInput, AppSelect, and context menus portal to document.body; selecting inside
      // them must keep this settings popover open instead of dismissing it.
      if ((target as Element | null)?.closest?.('.property-color-popover, .editable-context-menu, .canvas-context-menu, .app-select-menu')) return
      close()
    }
    const onBlur = () => close()
    // The manual popover may open while focus stays on its trigger; Escape
    // must work even when the click that opened it left focus outside.
    const escape = (event: KeyboardEvent) => {
      if (shouldYieldInspectorPopoverEscape(event, { editor, panel, ownedMenu: ownedMenu() })) return
      event.preventDefault(); event.stopPropagation(); close(true)
    }
    position()
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      try {
        if (panel.hidePopover && typeof panel.matches === 'function' && panel.matches(':popover-open')) panel.hidePopover()
      } catch (error) { void error }
    }
  }, [open, editor])
  if (!effect) return null
  const change = (history: string, apply: (spatial: SpatialEffects) => void, allowActiveInteraction = false) => {
    const allowOwnActive = allowActiveInteraction && ownInteractionRef.current
    if (spatialEditBlocked(editor, layer.id, uiMode, allowOwnActive)) return
    editor.updateProperties([layer.id], target => {
      if (!target.spatial?.[kind]) return
      apply(target.spatial)
      if (!target.spatial.pose && !target.spatial.perspective && !target.spatial.preserve3d) delete target.spatial
    }, history)
  }
  return <div className="blur-effect spatial-effect">
    <div className="blur-effect-row">
      <button type="button" ref={trigger} className="blur-settings-trigger" aria-label={settings}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={id} onClick={() => open ? close(true) : onOpen(true)}>
        {kind === 'pose' ? <Box size={14} /> : <Scan size={14} />}<span>{name}</span>
      </button>
      <div className="mini-actions">
        <button type="button" disabled={disabled} aria-pressed={effect.visible} aria-label={label(`启用 ${name}`, `Enable ${name}`)}
          title={label(`显示或隐藏 ${name}`, `Show or hide ${name}`)} onClick={() => change('切换 3D 效果可见性', spatial => {
            const target = spatial[kind]
            if (target) target.visible = !target.visible
          })}>{effect.visible ? <Eye size={13} /> : <EyeOff size={13} />}</button>
        <button type="button" disabled={disabled} aria-label={label(`移除 ${name}`, `Remove ${name}`)}
          onClick={() => {
            if (disabled) return
            onOpen(false)
            change('移除 3D 效果', spatial => { delete spatial[kind] })
          }}><Trash2 size={13} /></button>
      </div>
    </div>
    <div ref={popup} id={id} popover="manual" hidden={!open} role="dialog" aria-label={settings}
      className="glass-settings-popover blur-settings-popover"
      onPointerDownCapture={event => {
        if (event.button !== 0 || event.isPrimary === false || baseDisabled || editor.state.busy || editor.interactionActive) return
        const el = event.target instanceof Element ? event.target : null
        const isAltInputScrub = Boolean(el?.closest('input[role="spinbutton"]') && (event.altKey || event.getModifierState?.('Alt')))
        if (!el?.closest('input[type="range"], .number-scrub, [role="slider"]') && !isAltInputScrub) return
        ownInteractionRef.current = true
        queueMicrotask(() => {
          if (!editor.interactionActive) ownInteractionRef.current = false
        })
      }}
      onKeyDown={event => {
        if (shouldYieldInspectorPopoverEscape(event.nativeEvent, { editor, panel: popup.current })) return
        event.preventDefault(); event.stopPropagation(); close(true)
      }}>
      <div className="glass-settings-header">
        <strong>{name}</strong>
        <button type="button" aria-label={label('关闭', 'Close')} onClick={() => close(true)}><X size={15} /></button>
      </div>
      {pose && <div className="blur-settings-body effect-fields spatial-effect-fields">
        <div className="spatial-pose-presets" role="group" aria-label={label('2.5D 预设', '2.5D presets')}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4 }}>
          {SPATIAL_POSE_PRESETS.map(preset => {
            const active = !preset.resetAll
              && Math.abs(pose.rotateX - preset.rotateX) < 0.05
              && Math.abs(pose.rotateY - preset.rotateY) < 0.05
              && Math.abs(pose.rotateZ - preset.rotateZ) < 0.05
            return <button key={preset.id} type="button" disabled={disabled} data-testid={`spatial-preset-${preset.id}`}
              aria-pressed={preset.resetAll ? undefined : active}
              onClick={() => change(preset.resetAll ? '重置 3D 变换' : `应用 3D 预设：${preset.zh}`, spatial => {
                if (!spatial.pose) return
                spatial.pose.rotateX = preset.rotateX
                spatial.pose.rotateY = preset.rotateY
                spatial.pose.rotateZ = preset.rotateZ
                if (preset.resetAll) {
                  spatial.pose.depth = 0
                  spatial.pose.origin = [0.5, 0.5]
                  spatial.pose.visible = true
                  spatial.pose.backfaceVisible = true
                  delete spatial.pose.extrusion
                }
              })}>{label(preset.zh, preset.en)}</button>
          })}
        </div>
        <label>{label('原点', 'Origin point')}<SketchSelect aria-label={label('原点', 'Origin point')} disabled={disabled} value={hasOriginPreset ? origin : 'custom'}
          onChange={event => {
            const preset = originPresets.find(([, , x, y]) => `${x},${y}` === event.target.value)
            if (!preset) return
            const [, , x, y] = preset
            change('修改 3D 原点', spatial => { if (spatial.pose) spatial.pose.origin = [x, y] })
          }}>
          {!hasOriginPreset && <option value="custom" disabled>{label('自定义', 'Custom')}</option>}
          {originPresets.map(([zh, en, x, y]) => <option key={`${x},${y}`} value={`${x},${y}`}>{label(zh, en)}</option>)}
        </SketchSelect></label>
        {(['X', 'Y'] as const).map((axis, index) => <NumberField key={`origin-${axis}`}
          label={label(`原点 ${axis}`, `Origin ${axis}`)} value={pose.origin[index] * 100} min={0} max={100} unit="percent"
          disabled={fieldDisabled}
          formatValue={value => String(Number(value.toFixed(6)))}
          onChange={value => change('修改 3D 原点', spatial => { if (spatial.pose) spatial.pose.origin[index] = value / 100 })}
          onScrubChange={value => change('修改 3D 原点', spatial => { if (spatial.pose) spatial.pose.origin[index] = value / 100 }, true)} />)}
        {(['X', 'Y', 'Z'] as const).map(axis => <NumberField key={axis} label={label(`${axis} 旋转`, `${axis} rotation`)}
          value={pose[`rotate${axis}`]} min={-36000} max={36000} unit="angle" disabled={fieldDisabled}
          onChange={value => change('修改 3D 旋转', spatial => { if (spatial.pose) spatial.pose[`rotate${axis}`] = value })}
          onScrubChange={value => change('修改 3D 旋转', spatial => { if (spatial.pose) spatial.pose[`rotate${axis}`] = value }, true)} />)}
        <NumberField label={label('深度', 'Depth')} value={pose.depth} min={-1e6} max={1e6} unit="number" disabled={fieldDisabled}
          onChange={value => change('修改 3D 深度', spatial => { if (spatial.pose) spatial.pose.depth = value })}
          onScrubChange={value => change('修改 3D 深度', spatial => { if (spatial.pose) spatial.pose.depth = value }, true)} />
        <div className="spatial-extrusion-controls" data-testid="spatial-extrusion-controls">
          <NumberField label={label('挤出深度', 'Extrusion depth')} value={pose.extrusion?.depth ?? 0} min={0} max={2000} unit="number" disabled={fieldDisabled}
            onChange={value => change('修改 3D 挤出深度', spatial => {
              if (!spatial.pose) return
              if (value <= 0) {
                delete spatial.pose.extrusion
              } else {
                spatial.pose.extrusion = {
                  ...(spatial.pose.extrusion ?? { lighting: 0.5 }),
                  depth: value,
                }
              }
            })}
            onScrubChange={value => change('修改 3D 挤出深度', spatial => {
              if (!spatial.pose) return
              if (value <= 0) {
                delete spatial.pose.extrusion
              } else {
                spatial.pose.extrusion = {
                  ...(spatial.pose.extrusion ?? { lighting: 0.5 }),
                  depth: value,
                }
              }
            }, true)} />
          {(pose.extrusion?.depth ?? 0) > 0 && <>
            <fieldset data-testid="spatial-extrusion-color" disabled={disabled}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <ColorInput
                label={label('侧面颜色', 'Side color')}
                value={pose.extrusion?.color ?? '#475569'}
                editableHex
                disabled={disabled}
                editor={editor}
                onChange={color => change('修改 3D 挤出颜色', spatial => {
                  if (spatial.pose?.extrusion) spatial.pose.extrusion.color = color
                })}
              />
              {pose.extrusion?.color && <button type="button" disabled={disabled} data-testid="spatial-extrusion-color-reset"
                aria-label={label('自动侧面颜色', 'Auto side color')}
                onClick={() => change('恢复自动挤出颜色', spatial => {
                  if (spatial.pose?.extrusion) delete spatial.pose.extrusion.color
                })}>{label('自动', 'Auto')}</button>}
            </fieldset>
            <NumberField label={label('光照强度', 'Lighting')} value={(pose.extrusion?.lighting ?? 0.5) * 100} min={0} max={100} unit="percent" disabled={fieldDisabled}
              formatValue={value => String(Math.round(value))}
              onChange={value => change('修改 3D 挤出光照', spatial => {
                if (spatial.pose?.extrusion) spatial.pose.extrusion.lighting = Math.max(0, Math.min(1, value / 100))
              })}
              onScrubChange={value => change('修改 3D 挤出光照', spatial => {
                if (spatial.pose?.extrusion) spatial.pose.extrusion.lighting = Math.max(0, Math.min(1, value / 100))
              }, true)} />
          </>}
        </div>
        <label><input type="checkbox" disabled={disabled} checked={pose.backfaceVisible} onChange={event => {
          const visible = event.target.checked
          change('切换 3D 背面', spatial => { if (spatial.pose) spatial.pose.backfaceVisible = visible })
        }} />{label('显示背面', 'Show backface')}</label>
        <button type="button" disabled={disabled} className="wide-button" onClick={() => change('重置 3D 旋转', spatial => {
          if (spatial.pose) Object.assign(spatial.pose, { rotateX: 0, rotateY: 0, rotateZ: 0 })
        })}><RotateCcw size={13} />{label('重置旋转', 'Reset rotation')}</button>
      </div>}
      {perspective && <div className="blur-settings-body effect-fields spatial-effect-fields">
        <NumberField label={label('透视距离', 'Distance')} value={perspective.distance} min={1} max={1e7} unit="number" disabled={fieldDisabled}
          onChange={value => change('修改透视距离', spatial => { if (spatial.perspective) spatial.perspective.distance = value })}
          onScrubChange={value => change('修改透视距离', spatial => { if (spatial.perspective) spatial.perspective.distance = value }, true)} />
        <label>{label('灭点位置', 'Vanishing point')}<SketchSelect aria-label={label('灭点位置', 'Vanishing point')}
          disabled={disabled} data-testid="perspective-origin-preset" value={hasPerspOriginPreset ? perspOriginKey : 'custom'}
          onChange={event => {
            const preset = originPresets.find(([, , x, y]) => `${x},${y}` === event.target.value)
            if (!preset) return
            const [, , x, y] = preset
            change('修改透视中心', spatial => {
              if (!spatial.perspective) return
              if (x === 0.5 && y === 0.5) delete spatial.perspective.origin
              else spatial.perspective.origin = [x, y]
            })
          }}>
          {!hasPerspOriginPreset && <option value="custom" disabled>{label('自定义', 'Custom')}</option>}
          {originPresets.map(([zh, en, x, y]) => <option key={`${x},${y}`} value={`${x},${y}`}>{label(zh, en)}</option>)}
        </SketchSelect></label>
        {(['X', 'Y'] as const).map((axis, index) => <NumberField key={`persp-origin-${axis}`}
          label={label(`灭点 ${axis}`, `Vanishing ${axis}`)} value={perspOrigin[index] * 100} min={-200} max={300} unit="percent" disabled={fieldDisabled}
          formatValue={value => String(Number(value.toFixed(4)))}
          onChange={value => change('修改透视中心', spatial => {
            if (!spatial.perspective) return
            const next: [number, number] = [...(spatial.perspective.origin ?? [0.5, 0.5])] as [number, number]
            next[index] = Math.max(-2, Math.min(3, value / 100))
            if (Math.abs(next[0] - 0.5) < 1e-6 && Math.abs(next[1] - 0.5) < 1e-6) delete spatial.perspective.origin
            else spatial.perspective.origin = next
          })}
          onScrubChange={value => change('修改透视中心', spatial => {
            if (!spatial.perspective) return
            const next: [number, number] = [...(spatial.perspective.origin ?? [0.5, 0.5])] as [number, number]
            next[index] = Math.max(-2, Math.min(3, value / 100))
            if (Math.abs(next[0] - 0.5) < 1e-6 && Math.abs(next[1] - 0.5) < 1e-6) delete spatial.perspective.origin
            else spatial.perspective.origin = next
          }, true)} />)}
        {perspective.origin && <button type="button" disabled={disabled} className="wide-button" data-testid="perspective-origin-reset"
          onClick={() => change('重置透视中心', spatial => { if (spatial.perspective) delete spatial.perspective.origin })}>
          <RotateCcw size={13} />{label('重置灭点', 'Reset vanishing point')}
        </button>}
      </div>}
    </div>
  </div>
}

export function PreserveDepthControl({ editor, layer }: { editor: Editor; layer: DesignNode }) {
  const { locale, uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const editorBusyOrActive = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const liveSpatial = useSyncExternalStore(editor.subscribe, () => editor.state.doc.nodes[layer.id]?.spatial ?? layer.spatial)
  const disabled = readOnly || editorBusyOrActive || spatialEditBlocked(editor, layer.id, uiMode)
  const enabled = !!liveSpatial?.preserve3d
  const setMode = (preserve: boolean) => {
    if (disabled || spatialEditBlocked(editor, layer.id, uiMode) || preserve === enabled) return
    editor.updateProperties([layer.id], (node, doc) => {
      if (preserve) {
        doc.schemaVersion = Math.max(doc.schemaVersion, 25) as typeof doc.schemaVersion
        ;(node.spatial ??= {}).preserve3d = true
      } else if (node.spatial) {
        delete node.spatial.preserve3d
        if (!node.spatial.pose && !node.spatial.perspective) delete node.spatial
      }
    }, preserve ? '保留嵌套图层 3D' : '转为平面')
  }
  const names = en ? ['Turn into flat plane', 'Keep nested layers 3D'] : ['转为平面', '保留嵌套图层 3D']
  return <div className="spatial-depth-control">
    <span>{en ? 'Preserve 3D' : '保留 3D'}</span>
    <div className="blur-settings-modes" role="radiogroup" aria-label={en ? 'Preserve 3D' : '保留 3D'}
      onKeyDown={event => {
        if (
          disabled ||
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
        ) return
        event.preventDefault()
        event.stopPropagation()
        const preserve = event.key === 'Home' ? false : event.key === 'End' ? true : !enabled
        setMode(preserve)
        event.currentTarget.querySelectorAll('button')[preserve ? 1 : 0]?.focus()
      }}>
      {names.map((name, i) => {
        const selected = enabled === Boolean(i)
        return <button key={i} type="button" role="radio" disabled={disabled} aria-checked={selected}
          aria-label={name} title={name} tabIndex={selected ? 0 : -1}
          onClick={() => setMode(Boolean(i))}>{i ? <Box size={15} aria-hidden /> : <Minus size={15} aria-hidden />}</button>
      })}
    </div>
  </div>
}
