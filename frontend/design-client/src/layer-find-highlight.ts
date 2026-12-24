/** Transient canvas overlay state for the open Find panel. Shell-only: it
 * never enters the document, history or diagnostics. */
import type { Editor } from './engine'

export type LayerFindHighlightResult = { id: string; pageId: string }

export type LayerFindHighlightState = {
  pageId: string
  query: string
  matchCase: boolean
  wholeWords: boolean
  useRegex: boolean
  results: readonly LayerFindHighlightResult[]
  current: LayerFindHighlightResult | null
  currentSpan: readonly [number, number] | null
}

type Entry = { state: LayerFindHighlightState | null; listeners: Set<() => void> }
const stores = new WeakMap<Editor, Entry>()

function entryFor(editor: Editor): Entry {
  let entry = stores.get(editor)
  if (!entry) {
    entry = { state: null, listeners: new Set() }
    stores.set(editor, entry)
  }
  return entry
}

function sameState(a: LayerFindHighlightState | null, b: LayerFindHighlightState | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.pageId !== b.pageId || a.query !== b.query || a.matchCase !== b.matchCase ||
      a.wholeWords !== b.wholeWords || a.useRegex !== b.useRegex) return false
  if (a.results.length !== b.results.length) return false
  for (let i = 0; i < a.results.length; i++) {
    const left = a.results[i], right = b.results[i]
    if (left?.id !== right?.id || left?.pageId !== right?.pageId) return false
  }
  if (a.current?.id !== b.current?.id || a.current?.pageId !== b.current?.pageId) return false
  if (a.currentSpan === b.currentSpan) return true
  if (!a.currentSpan || !b.currentSpan) return false
  return a.currentSpan[0] === b.currentSpan[0] && a.currentSpan[1] === b.currentSpan[1]
}

export function layerFindHighlightSnapshot(editor: Editor): LayerFindHighlightState | null {
  return stores.get(editor)?.state ?? null
}

export function subscribeLayerFindHighlight(editor: Editor, listener: () => void): () => void {
  const entry = entryFor(editor)
  entry.listeners.add(listener)
  return () => { entry.listeners.delete(listener) }
}

export function setLayerFindHighlight(editor: Editor, state: LayerFindHighlightState | null): void {
  const entry = entryFor(editor)
  if (sameState(entry.state, state)) return
  entry.state = state
  for (const listener of [...entry.listeners]) listener()
}

export function clearLayerFindHighlight(editor: Editor): void {
  setLayerFindHighlight(editor, null)
}
