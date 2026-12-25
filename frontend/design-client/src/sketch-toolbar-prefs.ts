export type SketchToolbarDisplayMode = 'icon-only' | 'icon-and-text' | 'text-only'
export type SketchToolbarSpacerKind = 'space' | 'flexible-space'

export const SKETCH_TOOLBAR_ITEMS = [
  ['command-search', '命令栏', 'Command Bar'],
  ['insert', '置入', 'Insert'],
  ['frame', '画框', 'Frame'],
  ['graphic', '图形', 'Graphic'],
  ['text', '字符', 'Text'],
  ['shapes', '形状', 'Shapes'],
  ['vector', '矢量', 'Vector'],
  ['cut', '剪刀', 'Scissors'],
  ['edit', '编辑', 'Edit'],
  ['bring-forward', '向前移动', 'Move Forward'],
  ['send-backward', '向后移动', 'Move Backward'],
  ['group', '编组', 'Group'],
  ['auto-layout', '层叠', 'Stack'],
  ['ungroup', '取消编组', 'Ungroup'],
  ['mask-selection', '蒙版', 'Mask'],
  ['rotate-copies', '旋转副本', 'Rotate Copies'],
  ['create-component', '组件', 'Component'],
  ['data', '数据', 'Data'],
  ['view', '视图', 'View'],
  ['tools', '工具', 'Tools'],
  ['agents', '代理', 'Agents'],
  ['combine', '结合', 'Combine'],
  ['preview', '预览', 'Preview'],
] as const

export type SketchToolbarItemId = (typeof SKETCH_TOOLBAR_ITEMS)[number][0]

export const DEFAULT_SKETCH_TOOLBAR_ORDER: readonly string[] = Object.freeze(
  SKETCH_TOOLBAR_ITEMS.map(item => item[0]),
)

const VALID_ITEM_IDS = new Set<string>(DEFAULT_SKETCH_TOOLBAR_ORDER)
const SPACER_ID_PATTERN = /^(space|flexible-space):(\d{1,4})$/
const MAX_TOOLBAR_SPACERS = 16
const MAX_TOOLBAR_ORDER_ENTRIES = DEFAULT_SKETCH_TOOLBAR_ORDER.length + MAX_TOOLBAR_SPACERS

export const SKETCH_TOOLBAR_PREFS_KEY = 'futureox.sketch.toolbar.preferences.v1'

export type SketchToolbarPrefs = {
  hidden: string[]
  labels: boolean
  displayMode: SketchToolbarDisplayMode
  order: string[]
}

export function defaultSketchToolbarPrefs(): SketchToolbarPrefs {
  return {
    hidden: [],
    labels: false,
    displayMode: 'icon-only',
    order: [...DEFAULT_SKETCH_TOOLBAR_ORDER],
  }
}

export function isToolbarSpacer(id: string): boolean {
  return SPACER_ID_PATTERN.test(id)
}

export function toolbarSpacerKind(id: string): SketchToolbarSpacerKind | null {
  const match = SPACER_ID_PATTERN.exec(id)
  if (!match) return null
  return match[1] === 'flexible-space' ? 'flexible-space' : 'space'
}

export function isDefaultToolbarOrder(order: readonly string[]): boolean {
  if (order.length !== DEFAULT_SKETCH_TOOLBAR_ORDER.length) return false
  for (let i = 0; i < order.length; i++) {
    if (order[i] !== DEFAULT_SKETCH_TOOLBAR_ORDER[i]) return false
  }
  return true
}

export function normalizeToolbarOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SKETCH_TOOLBAR_ORDER]
  const out: string[] = []
  const seen = new Set<string>()
  let spacers = 0
  for (const entry of raw) {
    if (out.length >= MAX_TOOLBAR_ORDER_ENTRIES) break
    if (typeof entry !== 'string' || seen.has(entry)) continue
    if (VALID_ITEM_IDS.has(entry)) {
      seen.add(entry)
      out.push(entry)
    } else if (SPACER_ID_PATTERN.test(entry) && spacers < MAX_TOOLBAR_SPACERS) {
      seen.add(entry)
      out.push(entry)
      spacers += 1
    }
  }
  for (const id of DEFAULT_SKETCH_TOOLBAR_ORDER) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

export function normalizeToolbarPrefs(raw: unknown): SketchToolbarPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultSketchToolbarPrefs()
  const parsed = raw as { hidden?: unknown; labels?: unknown; displayMode?: unknown; order?: unknown }
  const hidden = Array.isArray(parsed.hidden)
    ? [...new Set(parsed.hidden.filter((id): id is string => typeof id === 'string' && VALID_ITEM_IDS.has(id)))]
    : []
  const displayMode: SketchToolbarDisplayMode =
    parsed.displayMode === 'icon-and-text' || parsed.displayMode === 'text-only' || parsed.displayMode === 'icon-only'
      ? parsed.displayMode
      : parsed.labels === true
        ? 'icon-and-text'
        : 'icon-only'
  return {
    hidden,
    displayMode,
    labels: displayMode !== 'icon-only',
    order: normalizeToolbarOrder(parsed.order),
  }
}

export function reorderToolbarEntries(order: readonly string[], sourceId: string, targetId: string): string[] {
  if (sourceId === targetId) return [...order]
  const from = order.indexOf(sourceId)
  const to = order.indexOf(targetId)
  if (from < 0 || to < 0) return [...order]
  const next = [...order]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

export function moveToolbarEntry(order: readonly string[], id: string, delta: -1 | 1): string[] {
  const from = order.indexOf(id)
  if (from < 0) return [...order]
  const to = from + delta
  if (to < 0 || to >= order.length) return [...order]
  const next = [...order]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

export function addToolbarSpacer(order: readonly string[], kind: SketchToolbarSpacerKind): string[] {
  const spacerCount = order.filter(isToolbarSpacer).length
  if (spacerCount >= MAX_TOOLBAR_SPACERS) return [...order]
  const existing = new Set(order)
  let seq = 1
  while (existing.has(`${kind}:${seq}`) && seq <= 9999) seq += 1
  if (seq > 9999) return [...order]
  return [...order, `${kind}:${seq}`]
}

export function removeToolbarSpacer(order: readonly string[], id: string): string[] {
  if (!isToolbarSpacer(id)) return [...order]
  return order.filter(entry => entry !== id)
}

export function loadSketchToolbarPrefs(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): SketchToolbarPrefs {
  try {
    const raw = storage?.getItem(SKETCH_TOOLBAR_PREFS_KEY)
    if (!raw) return defaultSketchToolbarPrefs()
    return normalizeToolbarPrefs(JSON.parse(raw))
  } catch (error) {
    void error
    return defaultSketchToolbarPrefs()
  }
}

export function saveSketchToolbarPrefs(
  prefs: SketchToolbarPrefs,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(SKETCH_TOOLBAR_PREFS_KEY, JSON.stringify(prefs))
  } catch (error) {
    void error
  }
}
