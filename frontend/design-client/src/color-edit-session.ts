import type { Editor } from './engine'
import { validColor } from './color'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'
import type { PaintColorTarget, PropertyPreviewLease, PropertyPreviewResult } from './property-preview'
import { recentColorsStore } from './recent-colors'

export type ColorDraft = Readonly<{ color: string; opacity: string }>
/** Local UI draft. The Editor retains all target/transaction authority. */
export class ColorEditSession {
  private currentLease: PropertyPreviewLease
  private baseline: ColorDraft
  private baselineOpacity: number
  private value: ColorDraft
  private composing = false
  private closed = false
  private generation = 0
  /** Internal commit/undo transitions retire one lease and acquire the next.
   * Subscribers must not mistake that gap for an externally ended session. */
  private transition = false
  private committedSteps = 0
  private undoneSteps = 0
  private listeners = new Set<() => void>()
  private unregister: () => void
  private unsubscribe: () => void
  private controller: AbortController | null = null
  valid = true
  error = ''
  private constructor(readonly editor: Editor, private readonly target: PaintColorTarget, lease: PropertyPreviewLease, initial: ColorDraft, initialOpacity: number) {
    this.currentLease = lease
    this.baseline = initial
    this.baselineOpacity = initialOpacity
    this.value = initial
    this.unregister = registerPendingEdit(editor, { dirty: () => this.active && (this.dirty || !this.valid || this.composing),
      commit: () => this.commit(), deferNavigation: true })
    this.unsubscribe = editor.subscribe(() => {
      if (!this.closed && !this.transition && !editor.isPropertyPreviewCurrent(this.currentLease)) {
        editor.cancelProperty(this.currentLease); this.finish()
      }
    })
  }
  static open(editor: Editor, target: PaintColorTarget): ColorEditSession | null {
    const lease = editor.acquirePropertyPreview([target])
    if (!lease) return null
    const sourceNode = editor.authoredDocument.nodes[target.nodeId] ?? editor.state.doc.nodes[target.nodeId]
    const p = target.kind === 'solid-fill' ? sourceNode.fills[target.fillIndex] : sourceNode.strokes[target.strokeIndex].paint
    return new ColorEditSession(editor, target, lease, { color: p.color, opacity: String(p.opacity * 100) }, p.opacity)
  }
  get lease(): PropertyPreviewLease { return this.currentLease }
  get draft(): ColorDraft { return this.value }
  /** Current session baseline: the paint value when the popover opened or when
   * the last drag gesture was checkpointed into its own undo step. */
  get original(): ColorDraft { return this.baseline }
  get active() { return !this.closed && !this.transition && this.editor.isPropertyPreviewCurrent(this.currentLease) }
  get canCommit() { return this.valid && !this.composing }
  get dirty() { return this.value.color !== this.baseline.color || this.value.opacity !== this.baseline.opacity }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private emit() { for (const listener of this.listeners) listener(); pendingEditsChanged(this.editor) }
  private paint() {
    const node = this.editor.state.doc.nodes[this.target.nodeId]
    if (!node) return undefined
    const paint = this.target.kind === 'solid-fill' ? node.fills[this.target.fillIndex] : node.strokes[this.target.strokeIndex]?.paint
    return paint?.kind === 'solid' ? paint : undefined
  }
  private reopen(): boolean {
    const lease = this.editor.acquirePropertyPreview([this.target])
    if (!lease) return false
    this.currentLease = lease
    const paint = this.paint()
    if (!paint) return false
    this.baseline = { color: paint.color, opacity: String(paint.opacity * 100) }
    this.baselineOpacity = paint.opacity
    this.value = { ...this.baseline }
    this.valid = true
    this.error = ''
    this.generation++
    this.controller?.abort(); this.controller = null
    return true
  }
  setComposing(composing: boolean) {
    if (!this.active) return
    this.composing = composing
    if (composing) { this.editor.setPropertyPreviewValidity(this.currentLease, false); this.emit() }
    else this.update({})
  }
  update(patch: Partial<ColorDraft>): PropertyPreviewResult {
    if (!this.active) return 'stale'
    this.generation++
    this.controller?.abort(); this.controller = null
    this.value = { ...this.value, ...patch }
    const opacity = this.value.opacity.trim()
    this.valid = validColor(this.value.color, !!this.editor.authoredDocument.colorManagement) &&
      /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(opacity) && Number(opacity) >= 0 && Number(opacity) <= 100
    this.error = this.valid ? '' : '请输入有效颜色和 0–100 的填充不透明度'
    this.editor.setPropertyPreviewValidity(this.currentLease, this.valid && !this.composing)
    if (!this.valid || this.composing) { this.emit(); return 'blocked' }
    // Alpha-only changes preserve the original color bytes, including HDR.
    const result = this.editor.previewProperty(this.currentLease, { color: this.value.color, opacity: this.value.opacity === this.baseline.opacity ? this.baselineOpacity : Number(opacity) / 100 })
    if (result === 'rejected') { this.valid = false; this.error = '当前颜色无法应用，输入已保留' }
    this.emit()
    return result
  }
  commit(): boolean {
    if (!this.active) return this.closed
    if (!this.canCommit) { this.error = '请先完成有效颜色输入'; this.emit(); return false }
    const committedColor = this.value.color
    const changed = this.dirty
    const result = this.editor.commitProperty(this.currentLease)
    if (result === 'committed' || result === 'unchanged') {
      if (changed) recentColorsStore.record(committedColor)
      this.finish(); return true
    }
    this.error = '颜色提交失败，输入已保留'; this.emit(); return false
  }
  /** Close one pointer gesture as its own undo step while the popover stays
   * open. A fresh lease keeps the next gesture previewing from this baseline. */
  checkpoint(): boolean {
    if (!this.active || !this.canCommit) return false
    if (!this.dirty) return true
    const committedColor = this.value.color
    this.transition = true
    let result: PropertyPreviewResult
    try {
      result = this.editor.commitProperty(this.currentLease)
      if (result === 'committed' || result === 'unchanged') {
        if (result === 'committed') {
          recentColorsStore.record(committedColor)
          this.committedSteps++; this.undoneSteps = 0
        }
        if (!this.reopen()) { this.finish(); return false }
      } else {
        this.error = result === 'stale' ? '当前颜色已失效，请重新打开' : '颜色提交失败，输入已保留'
      }
    } finally { this.transition = false }
    this.emit()
    return result === 'committed' || result === 'unchanged'
  }
  /** ⌘Z inside the popover: discard an in-flight draft or step back through the
   * gesture checkpoints without closing the popover. */
  undo(): boolean {
    if (!this.active || this.composing) return false
    const pending = this.dirty
    if (!pending && this.committedSteps <= 0) return true
    this.transition = true
    try {
      this.editor.cancelProperty(this.currentLease)
      if (!pending) {
        this.editor.undo()
        this.committedSteps = Math.max(0, this.committedSteps - 1)
        this.undoneSteps++
      }
      if (!this.reopen()) { this.finish(); return false }
    } finally { this.transition = false }
    this.emit()
    return true
  }
  redo(): boolean {
    if (!this.active || this.composing) return false
    if (this.dirty || this.undoneSteps <= 0) return true
    this.transition = true
    try {
      this.editor.cancelProperty(this.currentLease)
      this.editor.redo()
      this.committedSteps++
      this.undoneSteps = Math.max(0, this.undoneSteps - 1)
      if (!this.reopen()) { this.finish(); return false }
    } finally { this.transition = false }
    this.emit()
    return true
  }
  cancel() { if (this.active) this.editor.cancelProperty(this.currentLease); this.finish() }
  private finish() {
    if (this.closed) return
    this.closed = true
    this.generation++
    this.controller?.abort(); this.controller = null
    this.unsubscribe(); this.unregister()
    this.emit()
  }
  dispose() { this.cancel(); this.listeners.clear() }
  /** Preview a color during a live drag without invalidating the sampling generation. */
  previewSample(color: string) {
    if (!this.active || this.composing) return
    if (!validColor(color, !!this.editor.authoredDocument.colorManagement)) return
    this.value = { ...this.value, color }
    const opacity = this.value.opacity.trim()
    this.valid = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(opacity) && Number(opacity) >= 0 && Number(opacity) <= 100
    this.error = ''
    this.editor.setPropertyPreviewValidity(this.currentLease, this.valid)
    if (this.valid) {
      this.editor.previewProperty(this.currentLease, {
        color,
        opacity: this.value.opacity === this.baseline.opacity ? this.baselineOpacity : Number(opacity) / 100,
      })
    }
    this.emit()
  }
  /** Every await retains both the lease and local draft generation. Typing,
   * cancellation, session reset or a newer request rejects an old sample. */
  async sample(read: (
    signal: AbortSignal,
    lease: PropertyPreviewLease,
    callbacks: { onPreview: (color: string) => void; onCancelPreview: () => void },
  ) => Promise<{ sRGBHex: string; color?: string }>) {
    if (!this.active || this.composing) return
    this.controller?.abort()
    const controller = new AbortController(), generation = ++this.generation
    const preSampleColor = this.value.color
    this.controller = controller
    try {
      const result = await read(controller.signal, this.currentLease, {
        onPreview: color => {
          if (controller.signal.aborted || !this.active || generation !== this.generation) return
          this.previewSample(color)
        },
        onCancelPreview: () => {
          if (!this.active || generation !== this.generation) return
          this.previewSample(preSampleColor)
        },
      })
      if (controller.signal.aborted || !this.active || generation !== this.generation) return
      const picked = result.color ?? result.sRGBHex
      const managed = !!this.editor.authoredDocument.colorManagement
      if (!validColor(picked, managed)) throw new Error('invalid sample')
      this.update({ color: picked })
    } catch (error) {
      if (!controller.signal.aborted && this.active && generation === this.generation && (error as Error).name !== 'AbortError') {
        this.previewSample(preSampleColor)
        this.error = '画布取色失败，请重试'; this.emit()
      }
    } finally { if (this.controller === controller) this.controller = null }
  }
}