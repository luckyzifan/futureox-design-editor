// Per-document recovery snapshot identity and native dialog shaping. Kept out
// of main.mjs so the host entry stays within its recorded line budget.
import { randomUUID } from 'node:crypto'
const OWNER_LIMIT = 64
const UNSAFE_DIALOG_CHARS = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu
const sanitizeDialogText = (value, max) => String(value ?? '').replace(UNSAFE_DIALOG_CHARS, '').slice(0, max)
export class RecoverySlots {
  #ids = new Map()
  documentOwner(documentId) {
    if (typeof documentId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(documentId))
      throw new Error('Invalid recovery document id')
    return `document:${documentId}`
  }
  owner(params, validHandle) {
    if (params.documentId !== undefined) return this.documentOwner(params.documentId)
    if (params.handle !== undefined) {
      if (!validHandle(params.handle)) throw new Error('Invalid file handle')
      return `handle:${params.handle}`
    }
    return 'default'
  }
  id(owner) {
    let id = this.#ids.get(owner)
    if (!id) {
      id = randomUUID()
      if (this.#ids.size >= OWNER_LIMIT) this.#ids.delete(this.#ids.keys().next().value)
      this.#ids.set(owner, id)
    }
    return id
  }
  async remove(owner, backend) {
    const current = this.#ids.get(owner)
    if (current === undefined) return
    await backend.request('recovery.remove', { recoveryId: current })
    if (this.#ids.get(owner) === current) this.#ids.delete(owner)
  }
  forgetAdopted(sourceId) {
    for (const [owner, id] of this.#ids) if (id === sourceId) this.#ids.delete(owner)
  }
  clearWindow() { this.#ids.clear() }
  static timestamp(value, locale) {
    const time = Number(value)
    if (!Number.isFinite(time) || time < 0) return '—'
    try {
      const localeTag = ({ en: 'en-US', 'zh-CN': 'zh-CN' })[locale] ?? 'zh-CN'
      return new Intl.DateTimeFormat(localeTag, {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).format(new Date(time))
    } catch { return '—' }
  }
  static prompt(text, candidate, index, total, warning, locale) {
    const name = sanitizeDialogText(candidate.name, 160)
    const rawSourcePath = typeof candidate.sourcePath === 'string'
      ? sanitizeDialogText(candidate.sourcePath, 512) : ''
    const sourcePath = rawSourcePath || text.recoverNoSource
    const info = [
      text.recoverSnapshotLabel(index + 1, total),
      `${text.recoverSavedAt}: ${RecoverySlots.timestamp(candidate.updatedAt, locale)}`,
      `${text.recoverSourcePath}: ${sourcePath}`,
    ].join('\n')
    const buttons = [text.recoverCopy]
    const nextIndex = index < total - 1 ? buttons.push(text.nextSnapshot) - 1 : -1
    const discardIndex = buttons.push(text.discardSnapshot) - 1
    const cancelIndex = buttons.push(text.cancel) - 1
    return {
      type: 'question', title: text.recoverTitle, message: text.recoverMessage(name),
      detail: warning + info + '\n' + text.recoverDetail, buttons, defaultId: 0, cancelId: cancelIndex, noLink: true,
      nextIndex, discardIndex, cancelIndex, name,
    }
  }
  static confirm(text, name) {
    const safeName = sanitizeDialogText(name, 160)
    return {
      type: 'warning', title: text.discardSnapshotTitle, message: text.discardSnapshotMessage(safeName),
      detail: text.discardSnapshotDetail, buttons: [text.cancel, text.discardSnapshot],
      defaultId: 0, cancelId: 0, noLink: true,
    }
  }
  static missingPollError(error) {
    return error?.code === 'NOT_FOUND' || /File does not exist/.test(String(error?.message ?? ''))
  }
}
