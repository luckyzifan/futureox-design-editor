import { useEffect, useState } from 'react'
import { Check, ChevronLeft, Play, RotateCcw } from 'lucide-react'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { editableOwnsKeyboard, menuOverlayOwnsEscape, modalOwnsKeyboard } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { canEditSketchOverlayFrame, hasSketchFlowOverlayOverrides, promoteSketchFlowOverlayOverrides, resetSketchFlowOverlayOverrides, sketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { sketchNavigationIndex, sketchPrimaryInteraction, sketchWireSources } from './sketch-prototype-actions'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { SketchStartPoints } from './SketchStartPoints'
import { useFloatingPanelOffset } from './floating-panel-position'

export function SketchPrototypePopup({ editor, armed, english, preview, playStart, close }: {
  editor: Editor; armed: boolean; english: boolean; preview?: () => void; playStart?: (id: string) => void; close: () => void
}) {
  const { doc, selection } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, selection: panel.selection, version: panel.version, page: panel.page }),
  )
  useEditorReadOnly(editor)
  const [options, setOptions] = useState<{ frame: string; source?: string }>()
  const panelDrag = useFloatingPanelOffset('futureox.sketch.floating.prototype-panel')
  const frame = options && doc.nodes[options.frame]
  const source = options?.source ? doc.nodes[options.source] : undefined
  const hasOwnSourceEvents = !!source && !!doc.prototype?.interactions[source.id]?.length
  const sourceEventOwner = source && (hasOwnSourceEvents ? source.id : source.instance?.componentId ?? source.id)
  const sourceEvents = sourceEventOwner ? doc.prototype?.interactions[sourceEventOwner] : undefined
  const interaction = sourceEventOwner ? sketchPrimaryInteraction(sourceEvents, sourceEventOwner) : undefined
  const flowOverrides = source && hasSketchFlowOverlayOverrides(sketchFlowOverlay(doc, source))
  const sourceEditable = !!source && sketchWireSources(editor).includes(source.id)
  const frameEditable = canEditSketchOverlayFrame(doc, frame, editor.parentMap())
  const visible = frame && sketchOverlay(doc, frame) &&
    (!source || interaction?.actions[sketchNavigationIndex(interaction)]?.target === frame.id)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat ||
          event.isComposing || event.keyCode === 229 ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (editableOwnsKeyboard(event.target) || modalOwnsKeyboard(event.target) || menuOverlayOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      if (visible) {
        if (commitPendingEdits(editor)) setOptions(undefined)
        return
      }
      if (commitPendingEdits(editor)) close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close, editor, visible])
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
      <strong>{visible ? (english ? 'Overlay Options' : '覆盖层选项') : title}</strong>
      {visible && source && frame && flowOverrides && <>
        <button type="button" data-testid="overlay-reset-overrides" disabled={!sourceEditable}
          title={english ? 'Reset overlay position' : '重置覆盖层位置'}
          aria-label={english ? 'Reset overlay position' : '重置覆盖层位置'}
          onClick={() => {
            if (!source || !sourceEditable || !commitPendingEdits(editor)) return
            editor.change('重置覆盖层设置', draft => {
              const link = draft.nodes[source.id]
              if (link) resetSketchFlowOverlayOverrides(draft, link)
            })
          }}><RotateCcw size={15} /></button>
        <button type="button" data-testid="overlay-set-default" disabled={!sourceEditable || !frameEditable}
          title={english ? 'Set as Default' : '设为默认'} aria-label={english ? 'Set as Default' : '设为默认'}
          onClick={() => {
            if (!frame || !source || !sourceEditable || !frameEditable || !commitPendingEdits(editor)) return
            editor.change('设为默认覆盖层设置', draft => {
              const target = draft.nodes[frame.id], link = draft.nodes[source.id]
              if (target && link) promoteSketchFlowOverlayOverrides(draft, target, link)
            })
          }}><Check size={15} /></button>
      </>}
      <button type="button" aria-label={english ? 'Preview Prototype' : '预览交互原型'} disabled={!preview}
        title={formatShortcutCombo('Mod+P', shortcutPlatform())}
        onClick={() => { if (preview && commitPendingEdits(editor)) preview() }}><Play size={14}/></button>
    </header>
    {visible ? <SketchOverlayOptions editor={editor} frame={frame} source={source} english={english} />
      : <>
        {!selection.length && playStart && <SketchStartPoints editor={editor} english={english} play={id => { if (commitPendingEdits(editor)) playStart(id) }} />}
        {batchOverlays && <SketchOverlayOptions editor={editor} frames={selectedNodes} english={english} />}
        <SketchInteractionPanel editor={editor} doc={doc} selection={selection} armed={armed} floating
          showOverlay={(frame, source) => { if (commitPendingEdits(editor)) setOptions({ frame, source }) }} />
      </>}
  </aside>
}
