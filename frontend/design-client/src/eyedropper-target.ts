import type { Editor } from './engine'

export type PaintChannel = 'fill' | 'stroke'
export type GradientStopContext = Readonly<{ channel: PaintChannel; stopIndex: number; paintIndex?: number }>
const channels = new WeakMap<Editor, PaintChannel>()
const gradientStops = new WeakMap<Editor, GradientStopContext | null>()

/** The paint row last touched. The I shortcut writes this channel. */
export function rememberPaintChannel(editor: Editor | null | undefined, channel: PaintChannel) {
  if (editor) {
    channels.set(editor, channel)
    const activeStop = gradientStops.get(editor)
    if (activeStop && activeStop.channel !== channel) gradientStops.set(editor, null)
  }
}

export function rememberedPaintChannel(editor: Editor): PaintChannel {
  return channels.get(editor) ?? 'fill'
}

/** Remember the active gradient stop so canvas eyedropper updates that stop instead of clobbering the fill. */
export function rememberGradientStop(editor: Editor | null | undefined, context: GradientStopContext | null) {
  if (!editor) return
  gradientStops.set(editor, context)
  if (context) channels.set(editor, context.channel)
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
