import type { DesignDocument } from '../../model'
import type { PluginUiState, PluginCodegenOutput } from './session-jobs'

export type PluginDraft = {
  base: DesignDocument
  document: DesignDocument
  pageId: string
  selection: string[]
  dirty: boolean
  newInstanceOverrides: Map<string, Map<string, Set<string>>>
}
export type Hooks = {
  onNotify?: (message: string) => void
  /** One bounded guest console line from figma/plugin console.log & friends. */
  onLog?: (message: string) => void
  onLogClear?: () => void
  onUi?: (ui: PluginUiState) => void
  onPostMessage?: (message: unknown) => void
  /** The guest finished itself with closePlugin. Host-initiated stop does not fire it. */
  onClose?: (message: string) => void
  /** Sections from the latest codegen generate event, or the reason it failed. */
  onCodegen?: (output: PluginCodegenOutput) => void
}

export type PluginPromptOutcome =
  | { ok: true; value: string; values?: Record<string, string | number | boolean> }
  | { ok: false; code: string; message: string }
