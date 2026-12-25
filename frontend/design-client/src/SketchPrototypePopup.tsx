import { useState } from 'react'
import { ChevronLeft, Play, RotateCcw } from 'lucide-react'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import type { Editor } from './engine'
import { commitPendingEdits } from './pending-edits'
import { sketchFlowOverlay, setSketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { sketchNavigationIndex, sketchPrimaryInteraction, sketchWireSources } from './sketch-prototype-actions'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { SketchStartPoints } from './SketchStartPoints'
import { useFloatingPanelOffset } from './floating-panel-position'

export function SketchPrototypePopup({ editor, armed, english, preview, playStart, close }: {
  editor: Editor; armed: boolean; english: boolean; preview?: () => void; playStart?: (id: string) => void; close: () => void
}) {
  // The floating prototype panel remains available beside the design inspector;
  // keep the prop for hosts that still pass it without rendering a duplicate ×.
  void close
  const { doc, selection } = editor.state
  const [options, setOptions] = useState<{ frame: string; source?: string }>()
  const panelDrag = useFloatingPanelOffset('futureox.sketch.floating.prototype-panel')
  const frame = options && doc.nodes[options.frame]
  const source = options?.source ? doc.nodes[options.source] : undefined
  const interaction = source && sketchPrimaryInteraction(doc.prototype?.interactions[source.id], source.id)
  const visible = frame && sketchOverlay(doc, frame) &&
    (!source || interaction?.actions[sketchNavigationIndex(interaction)]?.target === frame.id)
  const selectedNodes = selection.flatMap(id => doc.nodes[id] ? [doc.nodes[id]] : [])
  const batchOverlays = !visible && selectedNodes.length > 1 &&
    selectedNodes.every(node => node.kind === 'frame' && !!sketchOverlay(doc, node))
  const title = english ? 'Prototyping' : '原型设计'
  return <aside className="sketch-prototype-inspector sketch-prototype-popup" aria-label={title}
    data-panel-offset-x={panelDrag.offset.x || undefined} data-panel-offset-y={panelDrag.offset.y || undefined}
    style={panelDrag.offset.x || panelDrag.offset.y ? { transform: `translate(${panelDrag.offset.x}px, ${panelDrag.offset.y}px)` } : undefined}>
    <header {...panelDrag.dragHandleProps}>
      {visible && <button type="button" data-testid="overlay-back" aria-label={english ? 'Back' : '返回'}
        onClick={() => { if (commitPendingEdits(editor)) setOptions(undefined) }}><ChevronLeft size={15} /></button>}
      {visible && <strong>{english ? 'Overlay Options' : '覆盖层选项'}</strong>}
      {visible && source && sketchFlowOverlay(doc, source)?.settings &&
        <button type="button" disabled={!sketchWireSources(editor).includes(source.id)}
          title={english ? 'Reset overlay position' : '重置覆盖层位置'}
          aria-label={english ? 'Reset overlay position' : '重置覆盖层位置'}
          onClick={() => {
            if (!commitPendingEdits(editor)) return
            editor.change('重置覆盖层位置', draft => {
              const link = draft.nodes[source.id]
              if (link) setSketchFlowOverlay(draft, link, { ...sketchFlowOverlay(draft, link), settings: undefined })
            })
          }}><RotateCcw size={15} /></button>}
      <button type="button" aria-label={english ? 'Preview Prototype' : '预览交互原型'} disabled={!preview}
        title={formatShortcutCombo('Mod+P', shortcutPlatform())} onClick={preview}><Play size={14}/></button>
    </header>
    {visible ? <SketchOverlayOptions editor={editor} frame={frame} source={source} english={english} />
      : <>
        {!selection.length && playStart && <SketchStartPoints editor={editor} english={english} play={playStart} />}
        {batchOverlays && <SketchOverlayOptions editor={editor} frames={selectedNodes} english={english} />}
        <SketchInteractionPanel editor={editor} doc={doc} selection={selection} armed={armed} floating
          showOverlay={(frame, source) => { if (commitPendingEdits(editor)) setOptions({ frame, source }) }} />
      </>}
  </aside>
}
