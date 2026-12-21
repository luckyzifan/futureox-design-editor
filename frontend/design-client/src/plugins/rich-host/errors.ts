/** Plugin failures stay distinguishable from editor commit errors. */
export class PluginApiError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'PluginApiError'
    this.code = code
  }
}

/** Text Review is a distinct Figma launch mode that this local host does not provide. */
export const TEXT_REVIEW_UNAVAILABLE = 'Text Review mode is not available in Futureox Design'

export function textReviewUnavailable(): PluginApiError {
  return new PluginApiError('unsupported_api', TEXT_REVIEW_UNAVAILABLE)
}

/** Thrown after a successful flush so the guest script stops at closePlugin. */
export class PluginClosed extends Error {
  readonly code = 'plugin_closed'
  constructor(message: string) {
    super(message)
    this.name = 'PluginClosed'
  }
}

/** Internal sentinel thrown when a synchronous Sketch prompt suspends the current pass for replay. */
export class PluginPromptSuspend extends Error {
  readonly code = 'prompt_suspend'
  constructor() {
    super('prompt_suspend')
    this.name = 'PluginPromptSuspend'
  }
}

/** Explain a malformed legacy package without parsing it permissively. */
export function invalidPluginManifestJson(path: string): PluginApiError {
  const sketch = /(?:^|\/)Contents\/Sketch\/manifest\.json$/.test(path)
  return new PluginApiError('invalid_manifest', sketch
    ? 'Sketch manifest.json is not valid JSON. Use an updated Sketch plugin package with a valid JSON manifest.'
    : 'manifest.json is not valid JSON')
}
