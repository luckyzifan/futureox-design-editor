import type { Editor } from '../engine'
import { hasPendingEdits } from '../pending-edits'
import { CANVAS_SETTING_KEYS, settingsPreference, type CanvasSettings } from '../settings-preference'
import { SHORTCUT_PROFILE_KEY, getShortcutProfile, shortcutPreference } from '../shortcut-preference'
import { interfacePreference } from '../interface-preference'
import { applyInterfaceLayout } from '../interface-layout'
import type { ShortcutProfile } from '../shortcut-profiles'
import type { WorkspaceAutomationGuard } from './workspace-bridge'

export type AutomationSettingsValues = CanvasSettings & { scrollWheelZoom: boolean; shortcutProfile: ShortcutProfile }
export type AutomationSettingsResult = { settingsRevision: number; values: AutomationSettingsValues; persistence: 'available' | 'session-only'; persistenceByGroup: { canvas: 'available' | 'session-only'; keyboard: 'available' | 'session-only'; wheel: 'available' | 'session-only' }; atomicDurability: false }
const fail = (code: string, message: string): never => { throw Object.assign(new Error(message), { code }) }
const isPersistenceAvailable = (value: boolean | 'available' | 'session-only'): boolean => value === true || value === 'available'
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

/** Tracks live menu/keyboard/store changes too. Uses the same preference stores as
 * SettingsDialog; no credentials, grants, paths or network settings are exposed. */
export function createAutomationSettingsAdapter(editor: Editor, options: {
  canvas?: typeof settingsPreference
  keyboard?: typeof shortcutPreference
  storage?: () => Pick<Storage, 'getItem'> | undefined
} = {}) {
  const canvas = options.canvas ?? settingsPreference, keyboard = options.keyboard ?? shortcutPreference
  const storage = options.storage ?? (() => typeof window === 'undefined' ? undefined : window.localStorage)
  let revision = 0, applying = false, disposed = false
  const readKeyboard = options.keyboard ? keyboard.getSnapshot : getShortcutProfile
  let keyboardProfile = readKeyboard()
  const readValues = (): AutomationSettingsValues => ({
    snap: !!editor.state.snap, snapPixels: !!editor.state.snapPixels, pixelGrid: !!editor.state.pixelGrid,
    rulers: !!editor.state.rulers, checkerboard: !!editor.state.checkerboard, grid: !!editor.state.grid,
    scrollWheelZoom: !!editor.state.scrollWheelZoom, shortcutProfile: keyboardProfile,
  })
  let snapshot = readValues()
  const refresh = () => {
    if (disposed || applying) return
    // Camera/selection notifications must not read localStorage or allocate a
    // preference snapshot when all eight primitive preferences are unchanged.
    if (CANVAS_SETTING_KEYS.every(key => !!editor.state[key] === snapshot[key]) && !!editor.state.scrollWheelZoom === snapshot.scrollWheelZoom && keyboardProfile === snapshot.shortcutProfile) return
    snapshot = readValues(); revision++
  }
  const syncKeyboard = () => { keyboardProfile = readKeyboard(); refresh() }
  const keyboardSubscriptions = options.keyboard
    ? [keyboard.subscribe(syncKeyboard)]
    : [interfacePreference.subscribe(syncKeyboard), shortcutPreference.subscribe(syncKeyboard)]
  const subscriptions = [editor.subscribe(refresh), canvas.subscribe(refresh), ...keyboardSubscriptions]
  let receiptOwner: string | undefined
  const receipts = new Map<string, { fingerprint: string; result: AutomationSettingsResult }>()
  const stored = (key: string, value: string, absentAvailable: boolean) => {
    try {
      const raw = storage()?.getItem(key)
      // A key that was never written carries the built-in default, not a failed
      // write: a fresh launch must not report that preference as session-only.
      return raw === null ? absentAvailable : raw === value
    } catch { return false }
  }
  const get = (): AutomationSettingsResult => {
    if (disposed) return fail('SESSION_CLOSED', 'The settings adapter was disposed')
    keyboardProfile = readKeyboard(); refresh()
    const keyboardAvailable = options.keyboard
      ? stored(SHORTCUT_PROFILE_KEY, snapshot.shortcutProfile, snapshot.shortcutProfile === 'figma-like')
      : shortcutPreference.getMode() === 'follow-layout'
        ? isPersistenceAvailable(interfacePreference.getPersistenceSnapshot())
        : isPersistenceAvailable(interfacePreference.getPersistenceSnapshot()) &&
          stored(SHORTCUT_PROFILE_KEY, snapshot.shortcutProfile, false)
    const persistenceByGroup = { canvas: canvas.getPersistenceSnapshot(),
      keyboard: keyboardAvailable ? 'available' as const : 'session-only' as const,
      wheel: stored('forma-scroll-wheel-zoom', String(snapshot.scrollWheelZoom), !snapshot.scrollWheelZoom) ? 'available' as const : 'session-only' as const }
    return { settingsRevision: revision, values: { ...snapshot }, persistence: Object.values(persistenceByGroup).every(value => value === 'available') ? 'available' : 'session-only', persistenceByGroup, atomicDurability: false }
  }
  return {
    get,
    update(params: Record<string, unknown>, guard: WorkspaceAutomationGuard, signal: AbortSignal): AutomationSettingsResult {
      const check = () => {
        if (disposed) fail('SESSION_CLOSED', 'The settings adapter was disposed')
        if (signal.aborted) throw signal.reason ?? Object.assign(new Error('Settings request cancelled'), { code: 'CANCELLED' })
        if (editor.state.doc.id !== guard.documentId || editor.sessionGeneration !== guard.session) fail('STALE_SESSION', 'The selected editor changed')
        if (editor.state.version !== guard.expectedRevision) fail('REVISION_CONFLICT', 'The editor changed')
        if (editor.state.busy) fail('BUSY', 'The editor is busy')
        if (hasPendingEdits(editor)) fail('PENDING_EDITS', 'Finish pending input before changing preferences')
        if (editor.interactionActive) fail('INTERACTION_ACTIVE', 'Finish the current gesture first')
      }
      check()
      if (!plain(params) || Object.keys(params).some(key => !['patch', 'expectedSettingsRevision', 'mutationId'].includes(key)) ||
        !Number.isSafeInteger(params.expectedSettingsRevision) || (params.expectedSettingsRevision as number) < 0 ||
        typeof params.mutationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(params.mutationId) || !plain(params.patch) || !Object.keys(params.patch).length) return fail('INVALID_PARAMS', 'Invalid settings update')
      const patch = params.patch
      if (Object.entries(patch).some(([key, value]) => [...CANVAS_SETTING_KEYS, 'scrollWheelZoom'].includes(key as never) ? typeof value !== 'boolean' : key !== 'shortcutProfile' || !['figma-like', 'sketch-like'].includes(value as string))) return fail('INVALID_PARAMS', 'Only supported canvas and keyboard preferences are allowed')
      const owner = guard.grantSessionId ?? `editor:${editor.sessionGeneration}`
      if (receiptOwner !== owner) { receipts.clear(); receiptOwner = owner }
      const fingerprint = JSON.stringify({ params, guard }), receipt = receipts.get(params.mutationId)
      if (receipt) { if (receipt.fingerprint !== fingerprint) fail('MUTATION_CONFLICT', 'Settings mutationId was reused with different arguments'); return structuredClone(receipt.result) }
      if (receipts.size >= 128) fail('RECEIPT_LIMIT', 'Settings receipt store is full; reconnect with fresh native approval before new mutations')
      refresh()
      if (params.expectedSettingsRevision !== revision) return fail('SETTINGS_REVISION_CONFLICT', 'Preferences changed; read them again before updating')
      check()
      const canvasPatch = Object.fromEntries(Object.entries(patch).filter(([key]) => CANVAS_SETTING_KEYS.includes(key as typeof CANVAS_SETTING_KEYS[number]))) as Partial<CanvasSettings>
      const hasCanvasPatch = Object.keys(canvasPatch).length > 0
      const prevCanvas = hasCanvasPatch ? canvas.getSnapshot() : undefined
      const prevEditorCanvas = hasCanvasPatch
        ? Object.fromEntries(Object.keys(canvasPatch).map(key => [key, !!editor.state[key as keyof CanvasSettings]])) as Partial<CanvasSettings>
        : undefined
      const prevKeyboard = patch.shortcutProfile !== undefined
        ? (options.keyboard
          ? { kind: 'injected' as const, profile: keyboard.getSnapshot() }
          : shortcutPreference.getMode() === 'follow-layout'
            ? { kind: 'layout' as const, uiMode: interfacePreference.getSnapshot().uiMode }
            : { kind: 'explicit' as const, mode: shortcutPreference.getMode() })
        : undefined
      const prevRevision = revision
      const prevWheel = patch.scrollWheelZoom !== undefined ? !!editor.state.scrollWheelZoom : undefined
      const rollback = () => {
        applying = true
        try {
          if (hasCanvasPatch && prevCanvas && prevEditorCanvas) {
            const restoreCanvas = Object.fromEntries(Object.keys(canvasPatch).map(key => [key, prevCanvas[key as keyof CanvasSettings]])) as Partial<CanvasSettings>
            canvas.set(restoreCanvas)
            editor.set(prevEditorCanvas)
          }
          if (prevKeyboard) {
            if (prevKeyboard.kind === 'injected') keyboard.set(prevKeyboard.profile)
            else if (prevKeyboard.kind === 'layout') applyInterfaceLayout(prevKeyboard.uiMode)
            else shortcutPreference.setMode(prevKeyboard.mode)
          }
          if (prevWheel !== undefined) editor.setScrollWheelZoom(prevWheel)
        } finally {
          applying = false
          keyboardProfile = readKeyboard()
          snapshot = readValues()
          revision = prevRevision
        }
      }
      applying = true
      try {
        if (hasCanvasPatch) {
          canvas.set(canvasPatch)
          // Keep the actual editor correct even when a caller has not mounted
          // the normal app-level preference binding yet.
          editor.set(canvasPatch)
        }
        if (patch.shortcutProfile !== undefined) {
          const profile = patch.shortcutProfile as ShortcutProfile
          if (options.keyboard) keyboard.set(profile)
          else if (shortcutPreference.getMode() === 'follow-layout') applyInterfaceLayout(profile === 'sketch-like' ? 'sketch' : 'figma')
          // An explicit keyboard scheme is decoupled from the UI layout; update
          // it without silently switching the layout to match.
          else shortcutPreference.setMode(profile)
        }
        if (patch.scrollWheelZoom !== undefined) editor.setScrollWheelZoom(patch.scrollWheelZoom as boolean)
      } catch (error) {
        rollback()
        throw error
      } finally { applying = false; refresh() }
      try {
        check()
      } catch (error) {
        rollback()
        throw error
      }
      const result = get()
      receipts.set(params.mutationId, { fingerprint, result: structuredClone(result) })
      return result
    },
    dispose() { disposed = true; subscriptions.forEach(stop => stop()); receipts.clear() },
  }
}
