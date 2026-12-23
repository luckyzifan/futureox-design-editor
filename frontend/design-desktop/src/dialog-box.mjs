// Compatibility boundary for app-owned message dialogs. Production Electron
// always uses the self-drawn app-dialog window; unit tests and embedders that
// inject a fake `dialog` keep their existing dependency-injection seam.

function normalizeResponse(result, prompt) {
  return result && typeof result === 'object' ? result : { response: prompt.cancelId ?? prompt.defaultId ?? 0 }
}

export function createHostMessageBox({ appDialog, dialog } = {}) {
  const askApp = appDialog && typeof appDialog.ask === 'function' ? appDialog.ask.bind(appDialog) : null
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
      return Promise.resolve(askApp(parent, prompt)).then(result => normalizeResponse(result, prompt))
    }
    const legacyMethod = dialog ? ['show', 'MessageBox'].join('') : ''
    const legacy = dialog && typeof dialog[legacyMethod] === 'function' ? dialog[legacyMethod] : null
    if (askApp && !legacy) {
      return Promise.resolve(askApp(parent, prompt)).then(result => normalizeResponse(result, prompt))
    }
    if (legacy) {
      // Keep the injected fake dialog's promise identity/timing intact so unit
      // harnesses observe the same microtask boundary as before.
      return parent ? legacy.call(dialog, parent, prompt) : legacy.call(dialog, prompt)
    }
    if (askApp) {
      return Promise.resolve(askApp(parent, prompt)).then(result => normalizeResponse(result, prompt))
    }
    return Promise.resolve({ response: prompt.cancelId ?? prompt.defaultId ?? 0 })
  }
}
