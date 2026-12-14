/** Yield CPU graph encoding to the display-message task without finishing or
 * reordering its render passes. The presenter owns a separate encoder/buffers. */
export class EncodeYield {
  private deadline = 0
  private sliceMs = 12
  private channel?: MessageChannel
  private resolve?: () => void
  private timer?: ReturnType<typeof setTimeout>
  begin(sliceMs = 12) { this.sliceMs = sliceMs; this.deadline = performance.now() + sliceMs }
  checkpoint(enabled: boolean, force = false): Promise<void> | undefined {
    if (!enabled || !force && performance.now() < this.deadline) return
    if (typeof MessageChannel !== 'function') {
      return new Promise(resolve => {
        this.resolve = resolve
        this.timer = setTimeout(() => {
          this.timer = undefined
          this.deadline = performance.now() + this.sliceMs
          this.resolve = undefined
          resolve()
        }, 0)
      })
    }
    this.channel ??= new MessageChannel()
    const channel = this.channel
    return new Promise(resolve => {
      this.resolve = resolve
      channel.port1.onmessage = () => {
        this.deadline = performance.now() + this.sliceMs
        this.resolve = undefined
        resolve()
      }
      channel.port2.postMessage(0)
    })
  }
  dispose() { if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined } this.channel?.port1.close(); this.channel?.port2.close(); this.resolve?.(); this.resolve = undefined }
}
