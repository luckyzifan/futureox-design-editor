import { useEditorReadOnly } from './editor-selectors'
import { useSyncExternalStore } from 'react'
import { isProtectedPage } from './fig-document'
import { AppSelect } from './AppSelect'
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
  variant?: 'overlay' | 'dock' | 'inspector'
}) {
  const blocked = () => editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)
  useEditorReadOnly(editor)
  const readOnly = useSyncExternalStore(editor.subscribe, blocked)
  if (readOnly || !freehandToolIds.has(state.tool)) return null
  const activeTool = state.tool as FreehandTool
  return (
    <div
      className={variant === 'dock' ? 'pencil-controls draw-freehand-tools' : 'pencil-controls'}
      data-pencil-inspector={variant === 'inspector' || undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {state.tool === 'brush' && uiMode === 'figma' && (
        <>
          <AppSelect
            ariaLabel={chromeCopy.brushStyle}
            value={state.brush.style ?? ''}
            minMenuWidth={180}
            options={[
              { value: '', label: chromeCopy.brushStyleBasic },
              ...DRAW_BRUSH_STRETCH_PRESETS.map(preset => ({
                value: preset.id,
                label: preset.label,
                group: chromeCopy.brushStyleStretch,
              })),
              ...DRAW_BRUSH_SCATTER_PRESETS.map(preset => ({
                value: preset.id,
                label: preset.label,
                group: chromeCopy.brushStyleScatter,
              })),
            ]}
            onChange={(value) => {
              const brush = { ...state.brush }
              if (isDrawBrushStyle(value)) brush.style = value
              else delete brush.style
              !blocked() && editor.set({ brush })
            }}
          />
          {state.brush.style && (
            <AppSelect
              ariaLabel={chromeCopy.brushDirection}
              value={state.brush.direction ?? 'forward'}
              minMenuWidth={120}
              options={[
                { value: 'forward', label: chromeCopy.brushDirectionForward },
                { value: 'backward', label: chromeCopy.brushDirectionBackward },
              ]}
              onChange={(value) => {
                const brush = { ...state.brush }
                if (value === 'backward') brush.direction = 'backward'
                else delete brush.direction
                !blocked() && editor.set({ brush })
              }}
            />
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
          !blocked() && editor.set({ [activeTool]: { ...state[activeTool], width } })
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
          !blocked() && editor.set({ [activeTool]: { ...state[activeTool], smoothing } })
        }}
      />
      <ColorSwatchPicker
        label={chromeCopy.brushColor}
        value={state[activeTool].color}
        onChange={(color) => {
          !blocked() && editor.set({ [activeTool]: { ...state[activeTool], color } })
        }}
      />
      {variant !== 'inspector' && <label className="brush-pressure-label">
        <input
          type="checkbox"
          aria-label={chromeCopy.brushPressure}
          checked={state[activeTool].pressure}
          disabled={state.tool !== 'brush'}
          onChange={(e) => !blocked() && editor.set({ brush: { ...state.brush, pressure: e.target.checked } })}
        />
        {chromeCopy.brushPressure}
      </label>}
      {variant === 'overlay' && <small>{chromeCopy.brushHelp}</small>}
    </div>
  )
}
