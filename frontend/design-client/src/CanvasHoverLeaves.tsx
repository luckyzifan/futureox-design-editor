import { useSyncExternalStore, type ComponentProps } from 'react'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
export { LayerFindHighlightOverlay } from './LayerFindHighlightOverlay'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { PrototypeWire } from './PrototypeWire'
import { addAdjacentFigmaFrame, hoveredAdjacentFrame } from './figma-adjacent-frame'
import { apply, worldMatrix } from './geometry'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'

function useEditorHover(editor: Editor): string | null {
  return useSyncExternalStore(editor.subscribe, () => editor.state.hover)
}

function useEditorHoverSource(editor: Editor): 'canvas' | 'layers' | null {
  return useSyncExternalStore(editor.subscribe, () => editor.state.hoverSource)
}

type HoverProps = { hoverOverride?: string | null; hoverSuppressed?: boolean }

export function CanvasSceneAnnotationsSvgLive({
  editor, hoverOverride, hoverSuppressed = false, ...props
}: Omit<ComponentProps<typeof CanvasSceneAnnotationsSvg>, 'editor' | 'hover'> & HoverProps & { editor: Editor }) {
  const stateHover = useEditorHover(editor)
  const hover = hoverSuppressed ? null : hoverOverride !== undefined ? hoverOverride : stateHover
  return <CanvasSceneAnnotationsSvg {...props} editor={editor} hover={hover} />
}

export function CanvasMaterialAndShapeHandlesSvgLive({
  editor, hoverOverride, hoverSuppressed = false, ...props
}: Omit<ComponentProps<typeof CanvasMaterialAndShapeHandlesSvg>, 'editor' | 'hover'> & HoverProps & { editor: Editor }) {
  const stateHover = useEditorHover(editor)
  const hover = hoverSuppressed ? null : hoverOverride !== undefined ? hoverOverride : stateHover
  return <CanvasMaterialAndShapeHandlesSvg {...props} editor={editor} hover={hover} />
}

export function PrototypeWireLive({
  editor, hoverOverride, hoverSuppressed = false, ...props
}: Omit<ComponentProps<typeof PrototypeWire>, 'editor' | 'hoverId'> & HoverProps & { editor: Editor }) {
  const stateHover = useEditorHover(editor)
  const hover = hoverSuppressed ? null : hoverOverride !== undefined ? hoverOverride : stateHover
  return <PrototypeWire {...props} editor={editor} hoverId={hover} />
}

export function CanvasAdjacentFrameButtons({
  editor, displayView, locale, enabled, onFocusCanvas,
}: {
  editor: Editor
  displayView: CanvasCamera
  locale: 'zh-CN' | 'en'
  enabled: boolean
  onFocusCanvas: () => void
}) {
  const hover = useEditorHover(editor)
  const hoverSource = useEditorHoverSource(editor)
  if (!enabled || hoverSource !== 'canvas' || !hover) return null
  const doc = editor.state.doc
  const node = doc.nodes[hover]
  if (!node) return null
  const page = editor.state.page, parents = editor.parentMap(doc)
  if (hoveredAdjacentFrame(doc, page, hover, parents) !== hover) return null
  const matrix = worldMatrix(doc, hover, parents)
  const edges = ([-1, 1] as const).map(side => ({
    side, ...worldToScreen(displayView, apply(matrix, { x: side < 0 ? 0 : node.width, y: node.height / 2 })),
  }))
  return <>{edges.map(({ side, x, y }) => {
    const label = ({ en: side < 0 ? 'Add frame on the left' : 'Add frame on the right',
      'zh-CN': side < 0 ? '在左侧添加画板' : '在右侧添加画板' } as const)[locale]
    return <button key={side} type="button" data-frame-adjacent={side < 0 ? 'left' : 'right'}
      className="frame-adjacent-button" aria-label={label} title={label}
      style={{ left: 0, top: 0, transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)` }}
      onPointerDown={event => event.stopPropagation()} onPointerMove={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()} onClick={event => {
        event.stopPropagation()
        if (addAdjacentFigmaFrame(editor, hover, side, event.altKey)) {
          editor.hoverLayer(null, 'canvas')
          onFocusCanvas()
        }
      }}>＋</button>
  })}</>
}
