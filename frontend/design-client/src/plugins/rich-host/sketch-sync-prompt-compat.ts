/**
 * Legacy Sketch UI.getStringFromUser bounded replay bridge (#5787).
 *
 * Interpolated into the isolated Sketch runtime shim by sketch-plugin.ts. Kept
 * in its own module so the shared sketch-plugin.ts guest-source file stays
 * under the 3000-line budget across stacked Sketch compatibility PRs.
 * Semantics are identical to the inline implementation this module replaces:
 * the run suspends, the host shows its existing async prompt, and the replayed
 * run returns the memoized answer synchronously through the same bounded
 * promptInputSync replay bridge as UI.getInputFromUser; it never blocks the
 * render thread or bypasses the sandbox. `host` is the guest prelude global;
 * `isPromptSuspendError` is passed in from the runtime closure.
 */
export const SKETCH_SYNC_PROMPT_COMPAT_SOURCE = String.raw`
function __sketchGetStringFromUserBridge(isPromptSuspendError, msg, initialValue, legacyContext) {
  const fallback = initialValue === undefined || initialValue === null ? '' : String(initialValue)
  let syncResult = null
  try {
    syncResult = host('promptInputSync', { message: String(msg ?? ''), options: { type: 'string', ...(fallback === '' ? {} : { initialValue: fallback }) } })
  } catch (error) {
    if (isPromptSuspendError(error)) throw error
    throw new Error('unsupported_api: synchronous Sketch getStringFromUser prompts are unavailable; use UI.getInputFromUser')
  }
  if (syncResult && syncResult.resolved) {
    const outcome = syncResult.outcome
    if (outcome && outcome.ok) return String(outcome.value ?? '')
    if (outcome && outcome.code === 'user_cancelled') return legacyContext ? null : fallback
    throw new Error('unsupported_api: synchronous Sketch getStringFromUser prompt failed (' + ((outcome && outcome.code) || 'prompt_failed') + '); use UI.getInputFromUser')
  }
  throw new Error('unsupported_api: synchronous Sketch getStringFromUser prompts are unavailable after unflushed host work; use UI.getInputFromUser')
}
`
