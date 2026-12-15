import type { Editor, View } from './engine'

/** Eight display frames, about 133 ms at 60 Hz: enough context, never a wait. */
export const CAMERA_ANIMATION_FRAMES = 8
type Run = {
  frame: number; last: View; session: number; docId: string; page: string
  cancelled: boolean; scheduled: number | null; unsubscribe: () => void
}
const runs = new WeakMap<Editor, Run>()
const finite = (view: View) => Number.isFinite(view.x) && Number.isFinite(view.y) && Number.isFinite(view.zoom) && view.zoom > 0
const same = (a: View, b: View) => a.x === b.x && a.y === b.y && a.zoom === b.zoom

/** Geometric zoom interpolation keeps the perceived rate even; pan stays linear. */
export function cameraAtAnimationProgress(from: View, to: View, progress: number): View {
  const t = Math.max(0, Math.min(1, progress))
  const eased = 1 - Math.pow(1 - t, 3)
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
    zoom: from.zoom * Math.pow(to.zoom / from.zoom, eased),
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

/** Display-only transition toward a command camera. A wheel, pan, another
 * command, or a document/page switch takes the camera back without a fight.
 * Returns false when no frame scheduler exists so the caller can commit now. */
export function animateCanvasCamera(editor: Editor, target: View): boolean {
  const from = editor.effectiveView()
  if (!finite(from) || !finite(target) || typeof requestAnimationFrame !== 'function') return false
  cancelCanvasCameraAnimation(editor)
  if (same(from, target)) { editor.setViewFromCommand(target); return true }
  const run: Run = {
    frame: 0, last: from, session: editor.sessionGeneration, docId: editor.state.doc.id, page: editor.state.page,
    cancelled: false, scheduled: null, unsubscribe: () => {},
  }
  const ownsCamera = () =>
    editor.sessionGeneration === run.session && editor.state.doc.id === run.docId && editor.state.page === run.page
  const step = () => {
    run.scheduled = null
    if (run.cancelled || runs.get(editor) !== run) return
    if (!ownsCamera() || !same(editor.effectiveView(), run.last)) { cancelCanvasCameraAnimation(editor); return }
    run.frame += 1
    if (run.frame >= CAMERA_ANIMATION_FRAMES) {
      cancelCanvasCameraAnimation(editor)
      editor.setViewFromCommand(target)
      return
    }
    const next = cameraAtAnimationProgress(from, target, run.frame / CAMERA_ANIMATION_FRAMES)
    run.last = next
    editor.setViewCoalesced(next)
    if (!run.cancelled && runs.get(editor) === run) run.scheduled = requestAnimationFrame(step)
  }
  runs.set(editor, run)
  // Switching pages or loading another document (including the same id in a
  // new session) drops the queued frame immediately, not one frame later.
  run.unsubscribe = editor.subscribe(() => { if (!ownsCamera()) cancelCanvasCameraAnimation(editor) })
  run.scheduled = requestAnimationFrame(step)
  return true
}
