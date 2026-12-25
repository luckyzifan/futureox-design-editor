import type { Editor, Tool, View } from './engine'
import { recordSketchCanvasPosition } from './sketch-zoom-back'

/** Eight display frames at 60 Hz, about 133 ms: enough context, never a wait. */
export const CAMERA_ANIMATION_FRAMES = 8
/** Wall-clock transition duration. Deriving progress from rAF timestamps keeps
 * the same ~133 ms feel on 120/144 Hz displays instead of compressing it to
 * 8 raw frames (half the duration on a 120 Hz panel) or stretching it on 30 Hz. */
export const CAMERA_ANIMATION_DURATION_MS = (CAMERA_ANIMATION_FRAMES * 1000) / 60
type Run = {
  last: View; target: View; session: number; docId: string; page: string
  startedAt: number; cancelled: boolean; scheduled: number | null; unsubscribe: () => void
}
const nowMs = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
const runs = new WeakMap<Editor, Run>()
const finite = (view: View) => Number.isFinite(view.x) && Number.isFinite(view.y) && Number.isFinite(view.zoom) && view.zoom > 0
const same = (a: View, b: View) => a.x === b.x && a.y === b.y && a.zoom === b.zoom

/** Linear zoom + pan interpolation keeps every world point's screen path a
 * straight line toward its destination (no curved geometric-zoom arc), matching
 * Sketch's anchor-based zoom animation. */
export function cameraAtAnimationProgress(from: View, to: View, progress: number): View {
  const t = Math.max(0, Math.min(1, progress))
  if (t === 0) return { ...from }
  if (t === 1) return { ...to }
  const eased = 1 - Math.pow(1 - t, 3)
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
    zoom: from.zoom + (to.zoom - from.zoom) * eased,
  }
}

export function cancelCanvasCameraAnimation(editor: Editor) {
  const run = runs.get(editor)
  if (!run) return
  run.cancelled = true
  runs.delete(editor)
  if (run.scheduled !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(run.scheduled)
  run.scheduled = null
  run.unsubscribe()
}

/** In-flight command animation destination for this editor's active session and
 * page. Chaining rapid zoom commands from the target instead of the transient
 * eased frame avoids swallowed presses, non-round zooms, and fractional zoom-back
 * stack entries (#6565). */
export function activeCanvasCameraTarget(editor: Editor): View | undefined {
  const run = runs.get(editor)
  if (!run || run.cancelled) return undefined
  if (editor.sessionGeneration !== run.session || editor.state.doc.id !== run.docId || editor.state.page !== run.page) {
    cancelCanvasCameraAnimation(editor)
    return undefined
  }
  if (!same(editor.effectiveView(), run.last)) {
    cancelCanvasCameraAnimation(editor)
    return undefined
  }
  return { ...run.target }
}

/** Display-only transition toward a command camera. A wheel, pan, another
 * command, or a document/page switch takes the camera back without a fight.
 * Returns false when no frame scheduler exists so the caller can commit now. */
export function animateCanvasCamera(editor: Editor, target: View): boolean {
  const from = editor.effectiveView()
  if (!finite(from) || !finite(target) || typeof requestAnimationFrame !== 'function') return false
  cancelCanvasCameraAnimation(editor)
  if (same(from, target)) { editor.setViewFromCommand(target); return true }
  const run: Run = {
    last: from, target: { ...target }, session: editor.sessionGeneration, docId: editor.state.doc.id, page: editor.state.page,
    startedAt: nowMs(), cancelled: false, scheduled: null, unsubscribe: () => {},
  }
  const ownsCamera = () =>
    editor.sessionGeneration === run.session && editor.state.doc.id === run.docId && editor.state.page === run.page
  const step = (timestamp: number) => {
    run.scheduled = null
    if (run.cancelled || runs.get(editor) !== run) return
    if (!ownsCamera() || !same(editor.effectiveView(), run.last)) { cancelCanvasCameraAnimation(editor); return }
    // rAF timestamps share performance.now()'s time origin. Guard an
    // environment whose callback clock starts below the call-time reading.
    const at = Number.isFinite(timestamp) ? timestamp : nowMs()
    if (at < run.startedAt) run.startedAt = at
    const elapsed = Math.max(0, at - run.startedAt)
    if (elapsed >= CAMERA_ANIMATION_DURATION_MS - 1e-6) {
      cancelCanvasCameraAnimation(editor)
      editor.setViewFromCommand(target)
      return
    }
    const next = cameraAtAnimationProgress(from, target, elapsed / CAMERA_ANIMATION_DURATION_MS)
    run.last = next
    // Already running inside requestAnimationFrame: publish on this frame
    // instead of queuing a second rAF tick before the camera commits.
    editor.setViewCoalesced(next, true)
    if (!run.cancelled && runs.get(editor) === run) run.scheduled = requestAnimationFrame(step)
  }
  runs.set(editor, run)
  // Switching pages or loading another document (including the same id in a
  // new session) drops the queued frame immediately, not one frame later.
  run.unsubscribe = editor.subscribe(() => { if (!ownsCamera()) cancelCanvasCameraAnimation(editor) })
  run.scheduled = requestAnimationFrame(step)
  return true
}

/** Commit a Z-tool click or marquee zoom through the command camera pipeline
 * (`setViewFromCommand` / Sketch zoom animation) and record Sketch Zoom Back
 * when zooming in (#6565). */
export function commitCanvasZoomToolGesture(
  editor: Editor,
  startView: View,
  nextView: View,
  uiMode: 'figma' | 'sketch',
  restoreTool?: Tool,
  animated = false,
  recordZoomBack = false,
) {
  if (restoreTool && editor.state.tool === 'zoom') editor.set({ tool: restoreTool })
  if (uiMode === 'sketch' && recordZoomBack && nextView.zoom > startView.zoom) {
    recordSketchCanvasPosition(editor, startView)
  }
  if (animated && animateCanvasCamera(editor, nextView)) return
  editor.setViewFromCommand(nextView)
}
