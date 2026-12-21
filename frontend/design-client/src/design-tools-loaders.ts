// Chromium caches failed module imports for the current document. The retry
// entry is a tiny re-export with its own URL, so the implementation chunk is
// emitted once instead of duplicating every panel's code behind a query suffix.
function withAlternateModule<T>(load: () => Promise<T>, alternate: () => Promise<T>) {
  let recovered: Promise<T> | undefined
  return (attempt = 0) => {
    if (!attempt && !recovered) return load()
    recovered ??= alternate().catch(error => {
      recovered = undefined
      throw error
    })
    return recovered
  }
}

const variablesModule = withAlternateModule(
  () => import('./panel-entry-variables'),
  () => import('./panel-retry-variables'),
)
const prototypeModule = withAlternateModule(
  () => import('./panel-entry-prototype'),
  () => import('./panel-retry-prototype'),
)

export const loadVariablesPanel = (attempt = 0) =>
  variablesModule(attempt).then(module => ({ default: module.VariablesPanel }))
export const loadPrototypePlayer = (attempt = 0) =>
  prototypeModule(attempt).then(module => ({ default: module.PrototypePlayer }))
