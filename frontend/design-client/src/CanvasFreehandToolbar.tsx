import React from 'react'
import { ColorSwatchPicker } from './ColorInput'
import { freehandToolIds } from './app-tool-catalog'
import { DRAW_BRUSH_SCATTER_PRESETS, DRAW_BRUSH_STRETCH_PRESETS, isDrawBrushStyle } from './draw-brush-style'
import type { Editor, EditorState } from './engine'
import { NumberField } from './fields'
import type { FreehandTool } from './freehand'
import type { canvasText } from './canvas-interface-messages'

export function CanvasFreehandToolbar({
  editor,
  state,
  uiMode,
  chromeCopy,
  variant = 'overlay',
}: {
  editor: Editor
  state: Omit<EditorState, 'view'>
  uiMode: 'figma' | 'sketch'
  chromeCopy: (typeof canvasText)[keyof typeof canvasText]
  /** `dock` keeps the same panel above the Figma Draw bottom toolbelt. */
  variant?: 'overlay' | 'dock'
}) {
  if (!freehandToolIds.has(state.tool)) return null
  const activeTool = state.tool as FreehandTool
  return (
    <div
      className={variant === 'dock' ? 'pencil-controls draw-freehand-tools' : 'pencil-controls'}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {state.tool === 'brush' && uiMode === 'figma' && (
        <>
          <select
            aria-label={chromeCopy.brushStyle}
            value={state.brush.style ?? ''}
            onChange={(event) => {
              const brush = { ...state.brush }
              const value = event.target.value
              if (isDrawBrushStyle(value)) brush.style = value
              else delete brush.style
              editor.set({ brush })
            }}
          >
            <option value="">{chromeCopy.brushStyleBasic}</option>
            <optgroup label={chromeCopy.brushStyleStretch}>
              {DRAW_BRUSH_STRETCH_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </optgroup>
            <optgroup label={chromeCopy.brushStyleScatter}>
              {DRAW_BRUSH_SCATTER_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </optgroup>
          </select>
          {state.brush.style && (
            <select
              aria-label={chromeCopy.brushDirection}
              value={state.brush.direction ?? 'forward'}
              onChange={(event) => {
                const brush = { ...state.brush }
                const value = event.target.value
                if (value === 'backward') brush.direction = 'backward'
                else delete brush.direction
                editor.set({ brush })
              }}
            >
              <option value="forward">{chromeCopy.brushDirectionForward}</option>
              <option value="backward">{chromeCopy.brushDirectionBackward}</option>
            </select>
          )}
        </>
      )}
      <NumberField
        label={chromeCopy.brushWidth}
        historyLabel="笔宽"
        unit="length"
        value={state[activeTool].width}
        min={0.5}
        max={200}
        step={0.5}
        onChange={(width) => {
          editor.set({ [activeTool]: { ...state[activeTool], width } })
        }}
      />
      <NumberField
        label={chromeCopy.brushSmoothing}
        historyLabel="平滑"
        value={state[activeTool].smoothing}
        min={0.1}
        max={5}
        step={0.1}
        onChange={(smoothing) => {
          editor.set({ [activeTool]: { ...state[activeTool], smoothing } })
        }}
      />
      <ColorSwatchPicker
        label={chromeCopy.brushColor}
        value={state[activeTool].color}
        onChange={(color) => {
          editor.set({ [activeTool]: { ...state[activeTool], color } })
        }}
      />
      <label className="brush-pressure-label">
        <input
          type="checkbox"
          aria-label={chromeCopy.brushPressure}
          checked={state[activeTool].pressure}
          disabled={state.tool !== 'brush'}
          onChange={(e) => editor.set({ brush: { ...state.brush, pressure: e.target.checked } })}
        />
        {chromeCopy.brushPressure}
      </label>
      {variant === 'overlay' && <small>{chromeCopy.brushHelp}</small>}
    </div>
  )
}
