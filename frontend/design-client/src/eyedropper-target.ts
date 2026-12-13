import type { Editor } from './engine'

export type PaintChannel = 'fill' | 'stroke'
export type GradientStopContext = Readonly<{ channel: PaintChannel; stopIndex: number; paintIndex?: number }>
type RememberedChannel = {
  channel: PaintChannel
  session: number
  page: string
  selection: string
}
const channels = new WeakMap<Editor, RememberedChannel>()
const gradientStops = new WeakMap<Editor, GradientStopContext | null>()

function selectionKey(editor: Editor) {
  return editor.state.selection.join(',')
}

/** The paint row last touched for the active selection. Switching layers, pages,
 * or documents resets the default I-shortcut target back to fill so stroke
 * edits on layer A never silently recolor layer B's stroke. */
export function rememberPaintChannel(editor: Editor | null | undefined, channel: PaintChannel) {
  if (!editor) return
  channels.set(editor, {
    channel,
    session: editor.sessionGeneration,
    page: editor.state.page,
    selection: selectionKey(editor),
  })
  const activeStop = gradientStops.get(editor)
  if (activeStop && activeStop.channel !== channel) gradientStops.set(editor, null)
}

export function rememberedPaintChannel(editor: Editor): PaintChannel {
  const entry = channels.get(editor)
  if (!entry) return 'fill'
  if (entry.session !== editor.sessionGeneration || entry.page !== editor.state.page || entry.selection !== selectionKey(editor)) {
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

/** Remember the active gradient stop so canvas eyedropper updates that stop instead of clobbering the fill. */
export function rememberGradientStop(editor: Editor | null | undefined, context: GradientStopContext | null) {
  if (!editor) return
  if (context) rememberPaintChannel(editor, context.channel)
  gradientStops.set(editor, context)
}

export function rememberedGradientStop(editor: Editor): GradientStopContext | null {
  return gradientStops.get(editor) ?? null
}

/** Mac desktop Figma: I, and Control+C, start the sampler. Control+C is not copy on macOS. */
export function eyedropperChord(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }, platform: 'mac' | 'other') {
  if (event.altKey || event.metaKey || event.shiftKey) return false
  const key = event.key.toLowerCase()
  if (!event.ctrlKey && key === 'i') return true
  return platform === 'mac' && event.ctrlKey && key === 'c'
}
