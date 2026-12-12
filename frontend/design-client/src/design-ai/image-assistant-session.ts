import type { Editor } from '../engine'

export type ImageAssistantMode = 'expand' | 'vectorize'
export const IMAGE_ASSISTANT_REQUEST = 'futureox-image-assistant-request'

let pending: ImageAssistantMode | null = null
const listeners = new Set<(mode: ImageAssistantMode) => void>()

export function requestImageAssistant(editor: Editor, mode: ImageAssistantMode) {
  pending = mode
  for (const listener of listeners) listener(mode)
  window.dispatchEvent(new CustomEvent<ImageAssistantMode>(IMAGE_ASSISTANT_REQUEST, { detail: mode }))
  // The dock module is lazy and imports the panel, which imports this module.
  // Import it on demand to avoid a static cycle; the panel mount effect reads
  // the pending request and opens its image section.
  void import('./design-agent-dock')
    .then(module => module.openAgentDock({ pageId: editor.state.page, send: false }))
    .catch(() => {})
}

export function subscribeImageAssistant(listener: (mode: ImageAssistantMode) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Read without consuming: the panel uses this to open its image settings. */
export function peekImageAssistantRequest(): ImageAssistantMode | null {
  return pending
}

/** The mounted image assistant consumes the request exactly once. */
export function consumeImageAssistantRequest(): ImageAssistantMode | null {
  const mode = pending
  pending = null
  return mode
}

export function resetImageAssistantRequestForTests() {
  pending = null
  listeners.clear()
}