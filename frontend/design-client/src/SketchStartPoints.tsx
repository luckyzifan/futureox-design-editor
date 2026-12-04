import { CircleArrowRight, Play } from 'lucide-react'
import { jumpToNode } from './canvas-navigation'
import type { Editor } from './engine'
import { commitPendingEdits } from './pending-edits'
import { sketchPreviewFrames } from './sketch-prototype-actions'
import './sketch-prototyping.css'

/** Available only in the Sketch page inspector. Playing leaves the selection
 * alone. Revealing uses the same canvas navigation as the preview window. */
export function SketchStartPoints({ editor, english, play }: {
  editor: Editor; english: boolean; play: (id: string) => void
}) {
  const { doc, page, busy } = editor.state
  const session = editor.sessionGeneration
  if (!doc.prototype) return null
  const { currentStarts } = sketchPreviewFrames(doc, page)
  if (!currentStarts.length) return null
  const title = english ? 'Prototypes' : '原型'
  const preview = english ? 'Preview Prototype' : '预览交互原型'
  const reveal = english ? 'View Frame on Canvas' : '在画布上显示画框'
  const ready = () => !editor.state.busy && !editor.interactionActive &&
    commitPendingEdits(editor) && session === editor.sessionGeneration &&
    editor.state.page === page && editor.state.doc === doc && !editor.state.selection.length
  return <section aria-label={title} data-property-section="sketch-start-points">
    <h3>{title}</h3>
    {currentStarts.map(frame => <div className="sketch-start-point" key={frame.id}>
      <button type="button" disabled={busy} title={preview + ' · ' + frame.name}
        aria-label={preview + ' · ' + frame.name} onClick={() => { if (ready()) play(frame.id) }}>
        <Play size={13} aria-hidden/><span>{frame.name}</span>
      </button>
      <button type="button" disabled={busy} title={reveal} aria-label={reveal + ' · ' + frame.name}
        onClick={() => {
          const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
          if (canvas && ready() && jumpToNode(editor, frame.id, { width: canvas.clientWidth, height: canvas.clientHeight }))
            canvas.focus({ preventScroll: true })
        }}>
        <CircleArrowRight size={15} aria-hidden/>
      </button>
    </div>)}
  </section>
}
