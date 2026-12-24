export function normalizeSavingPreferences(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const interval = Number.isSafeInteger(raw.autosaveIntervalMs) && raw.autosaveIntervalMs >= 1000 && raw.autosaveIntervalMs <= 60000 ? raw.autosaveIntervalMs : 3000
  const limit = Number.isSafeInteger(raw.recoveryLimit) && raw.recoveryLimit >= 1 && raw.recoveryLimit <= 64 ? raw.recoveryLimit : 16
  return { autoSave: raw.autoSave !== false, autosaveIntervalMs: interval, recoveryLimit: limit }
}
