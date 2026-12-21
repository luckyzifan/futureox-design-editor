import type { Editor } from '../engine'
import { openAgentDock } from './design-agent-dock'

export type ImageAssistantMode = 'expand' | 'vectorize'
export const IMAGE_ASSISTANT_REQUEST = 'futureox-image-assistant-request'

let pending: ImageAssistantMode | null = null
const listeners = new Set<(mode: ImageAssistantMode) => void>()

export function requestImageAssistant(editor: Editor, mode: ImageAssistantMode) {
  pending = mode
  for (const listener of listeners) listener(mode)
  window.dispatchEvent(new CustomEvent<ImageAssistantMode>(IMAGE_ASSISTANT_REQUEST, { detail: mode }))
  // The dock panel is lazy and reads the pending request when it mounts; the
  // lightweight dock state module is always available without a static cycle.
  openAgentDock({ pageId: editor.state.page, send: false })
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