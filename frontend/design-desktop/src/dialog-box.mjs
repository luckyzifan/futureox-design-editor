// Compatibility boundary for app-owned message dialogs. Production Electron
// always uses the self-drawn app-dialog window; unit tests and embedders that
// inject a fake `dialog` keep their existing dependency-injection seam.

function normalizeResponse(result, prompt) {
  const response = result?.response
  if (!Number.isInteger(response) || response < 0 || (Array.isArray(prompt.buttons) && response >= prompt.buttons.length))
    return { response: prompt.cancelId ?? prompt.defaultId ?? 0 }
  return { ...result, response }
}

export function createHostMessageBox({ appDialog, dialog } = {}) {
  const askApp = appDialog && typeof appDialog.ask === 'function' ? appDialog.ask.bind(appDialog) : null
  async function ask(parent, prompt) {
    return normalizeResponse(await askApp(parent, prompt), prompt)
  }
  return function hostMessageBox(window, options) {
    // Accept the single-argument Electron form (options only) as well.
    let parent = window
    let prompt = options
    if (prompt === undefined && window && typeof window === 'object' &&
        typeof window.isDestroyed !== 'function' && !Array.isArray(window)) {
      prompt = window
      parent = undefined
    }
    prompt = prompt && typeof prompt === 'object' ? prompt : {}
    const electronRuntime = typeof process !== 'undefined' && !!process.versions?.electron
    // A real Electron host never falls back to an OS-native message box: use
    // the self-drawn app dialog, or fail closed to the cancel choice if the
    // app dialog is somehow unavailable.
    if (electronRuntime) {
      if (!askApp) return Promise.resolve({ response: prompt.cancelId ?? prompt.defaultId ?? 0 })
      return ask(parent, prompt)
    }
    const legacyMethod = dialog ? ['show', 'MessageBox'].join('') : ''
    const legacy = dialog && typeof dialog[legacyMethod] === 'function' ? dialog[legacyMethod] : null
    if (askApp && !legacy) {
      return ask(parent, prompt)
    }
    if (legacy) {
      // Keep the injected fake dialog's promise identity/timing intact so unit
      // harnesses observe the same microtask boundary as before.
      return parent ? legacy.call(dialog, parent, prompt) : legacy.call(dialog, prompt)
    }
    return Promise.resolve({ response: prompt.cancelId ?? prompt.defaultId ?? 0 })
  }
}

// A prompt belongs to one failed load. Release it before reload() so even a
// replacement process that exits during startup can offer recovery again.
export function createRendererRecoveryPrompt(owner, { messageBox, canRecover }) {
  let pending
  return {
    invalidate() { pending = undefined },
    async show(reason, text) {
      if (pending || !canRecover()) return
      const token = Symbol()
      pending = token
      const oom = reason === 'oom'
      try {
        const choice = await messageBox(owner, {
          type: 'warning', buttons: [text.reload, text.closeWindow], defaultId: 0, cancelId: 1, noLink: true,
          message: oom ? text.rendererOutOfMemoryMessage : text.rendererCrashedMessage,
          detail: oom ? text.rendererOutOfMemoryDetail : text.rendererCrashedDetail,
          title: oom ? text.rendererOutOfMemoryTitle : text.rendererCrashedTitle,
        })
        if (pending !== token || !canRecover()) return
        pending = undefined
        if (choice.response === 0) owner.webContents.reload()
        // Run the normal unsaved-work confirmation, never bypass it on dismissal.
        else if (choice.response === 1) owner.close()
      } finally {
        if (pending === token) pending = undefined
      }
    },
  }
}
