import { allActions } from './prototype-logic'
import type { PrototypeAction } from './prototype'

type ActionEvent = { actions: PrototypeAction[]; endActions?: PrototypeAction[] }

/** Update cloned play/pause/stop-animation actions after a graph copy or paste
 * assigns fresh animation clip identifiers. Authored clip definitions are freed
 * only for the clone, so existing clips keep their own references. */
export function remapPrototypeClipIds(events: readonly ActionEvent[], clipIds: ReadonlyMap<string, string>): void {
  if (!clipIds.size) return
  for (const event of events) {
    for (const action of [...allActions(event.actions), ...allActions(event.endActions || [])]) {
      if (action.clipId === undefined) continue
      const mapped = clipIds.get(action.clipId)
      if (mapped !== undefined) action.clipId = mapped
    }
  }
}
