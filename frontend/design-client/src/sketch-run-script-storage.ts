/** Stable Run Script plugin identity/scope shared by settings and draft storage. */
export const SKETCH_RUN_SCRIPT_PLUGIN_ID = 'local.sketch.run-script'
export const SKETCH_RUN_SCRIPT_STORAGE_SCOPE = SKETCH_RUN_SCRIPT_PLUGIN_ID
export const SKETCH_RUN_SCRIPT_DRAFT_KEY = 'futureox.sketch.run-script.draft.v1'
const SKETCH_RUN_SCRIPT_DRAFT_CHARS = 512 * 1024

// Earlier Run Script builds hashed the script body into bundleStorageScope():
// futureox.plugin.clientStorage.v2:pkg%3A<40 hex>%3Alocal.sketch.run-script
const LEGACY_HASHED_RUN_SCRIPT_KEY =
  /^futureox\.plugin\.clientStorage\.v2:pkg%3A[0-9a-f]{40}%3Alocal\.sketch\.run-script$/

function defaultStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

/** Remove orphaned content-hashed scopes left by pre-#5976 Run Script runs. */
export function cleanupLegacySketchRunScriptStorage(storage: Storage | undefined = defaultStorage()): number {
  if (!storage) return 0
  const orphans: string[] = []
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (key && LEGACY_HASHED_RUN_SCRIPT_KEY.test(key)) orphans.push(key)
    }
    for (const key of orphans) storage.removeItem(key)
  } catch (error) { void error }
  return orphans.length
}

export function readSketchRunScriptDraft(storage: Storage | undefined = defaultStorage()): string {
  if (!storage) return ''
  try {
    const value = storage.getItem(SKETCH_RUN_SCRIPT_DRAFT_KEY)
    return typeof value === 'string' ? value.slice(0, SKETCH_RUN_SCRIPT_DRAFT_CHARS) : ''
  } catch { return '' }
}

export function writeSketchRunScriptDraft(source: string, storage: Storage | undefined = defaultStorage()): void {
  if (!storage) return
  try {
    if (!source) storage.removeItem(SKETCH_RUN_SCRIPT_DRAFT_KEY)
    else if (source.length <= SKETCH_RUN_SCRIPT_DRAFT_CHARS) storage.setItem(SKETCH_RUN_SCRIPT_DRAFT_KEY, source)
  } catch (error) { void error }
}
