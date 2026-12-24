import type { Editor } from './engine'

export type PaintChannel = 'fill' | 'stroke'
export type GradientStopContext = Readonly<{ channel: PaintChannel; stopIndex: number; paintIndex?: number }>
type TargetScope = {
  session: number
  page: string
  selection: string
}
type RememberedChannel = TargetScope & {
  channel: PaintChannel
}
type RememberedGradientStop = TargetScope & {
  context: GradientStopContext
}
const channels = new WeakMap<Editor, RememberedChannel>()
const gradientStops = new WeakMap<Editor, RememberedGradientStop>()

function selectionKey(editor: Editor) {
  return editor.state.selection.join(',')
}

function targetScope(editor: Editor): TargetScope {
  return { session: editor.sessionGeneration, page: editor.state.page, selection: selectionKey(editor) }
}

function sameScope(scope: TargetScope, editor: Editor) {
  return scope.session === editor.sessionGeneration && scope.page === editor.state.page && scope.selection === selectionKey(editor)
}

/** The paint row last touched for the active selection. Switching layers, pages,
 * or documents resets the default I-shortcut target back to fill so stroke
 * edits on layer A never silently recolor layer B's stroke. */
export function rememberPaintChannel(editor: Editor | null | undefined, channel: PaintChannel) {
  if (!editor) return
  const scope = targetScope(editor)
  channels.set(editor, { channel, ...scope })
  const activeStop = gradientStops.get(editor)
  if (activeStop && (activeStop.context.channel !== channel || !sameScope(activeStop, editor))) {
    gradientStops.delete(editor)
  }
}

export function rememberedPaintChannel(editor: Editor): PaintChannel {
  const entry = channels.get(editor)
  if (!entry) return 'fill'
  if (!sameScope(entry, editor)) {
    channels.delete(editor)
    return 'fill'
  }
  return entry.channel
}

/** Figma 126: Shift-click samples the layer's stroke instead of the remembered
 * fill/border row. Without a visible stroke the sampled solid still replaces
 * the fill rather than doing nothing. */
export function sampledPaintChannel(editor: Editor, shiftKey: boolean): PaintChannel {
  return shiftKey ? 'stroke' : rememberedPaintChannel(editor)
}

/** Remember the active gradient stop so canvas eyedropper updates that stop
 * instead of clobbering the fill. The memory is scoped to the editor session,
 * page, selection, and paint channel; changing any target forgets the stop so a
 * stale index from layer A never edits layer B or the opposite paint row. */
export function rememberGradientStop(editor: Editor | null | undefined, context: GradientStopContext | null) {
  if (!editor) return
  if (!context) {
    gradientStops.delete(editor)
    return
  }
  rememberPaintChannel(editor, context.channel)
  gradientStops.set(editor, { context, ...targetScope(editor) })
}

export function rememberedGradientStop(editor: Editor): GradientStopContext | null {
  const entry = gradientStops.get(editor)
  if (!entry) return null
  if (!sameScope(entry, editor) || entry.context.channel !== rememberedPaintChannel(editor)) {
    gradientStops.delete(editor)
    return null
  }
  return entry.context
}

/** Mac desktop Figma: I, and Control+C, start the sampler. Control+C is not copy on macOS. */
export function eyedropperChord(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; getModifierState?: (key: 'AltGraph') => boolean }, platform: 'mac' | 'other') {
  if (event.getModifierState?.('AltGraph') || event.altKey || event.metaKey || event.shiftKey) return false
  const key = event.key.toLowerCase()
  if (!event.ctrlKey && key === 'i') return true
  return platform === 'mac' && event.ctrlKey && key === 'c'
}
