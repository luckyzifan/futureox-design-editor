// Chromium caches failed module imports for the current document. Vite emits
// the query imports at distinct URLs, with their normal CSS and dependencies.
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
  () => import('./VariablesPanel'),
  () => import('./VariablesPanel?panel-retry'),
)
const prototypeModule = withAlternateModule(
  () => import('./PrototypePlayer'),
  () => import('./PrototypePlayer?panel-retry'),
)

export const loadVariablesPanel = (attempt = 0) =>
  variablesModule(attempt).then(module => ({ default: module.VariablesPanel }))
export const loadPrototypePlayer = (attempt = 0) =>
  prototypeModule(attempt).then(module => ({ default: module.PrototypePlayer }))
