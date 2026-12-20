export function serializeDocumentJson(value: unknown): string
export function serializeLayoutDocument(value: unknown): string
export function serializeEditorDocument(value: unknown): string
export function serializeEditorPart(value: unknown, nodes: boolean, fig: boolean): string
export function isRecord(value: unknown): boolean
export function isNodeLike(value: unknown): boolean
export function isPaintLike(value: unknown): boolean
export function isStrokeLike(value: unknown): boolean
export function isGradientKind(kind: unknown): boolean
export function isPlaceholderStops(paint: Record<string, unknown>, value: unknown): boolean
