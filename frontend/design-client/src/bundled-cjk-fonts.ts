/** Bundled regional Noto Sans CJK faces (OFL-1.1).
 *
 * These are the variable `wght` 100..900 files from google/fonts, one per
 * regional writing system. They ship as renderer assets exactly like the
 * built-in Noto Sans SC default, but they are not document resources until a
 * caller explicitly loads one (missing-font replacement or font-picker pick).
 * The bytes are verified by SHA-256 and by the kernel name table before use.
 */
export type BundledCjkScript = 'tc' | 'hk' | 'jp' | 'kr'
export type BundledCjkFace = {
  family: string
  /** Regional script the face is the preferred form for. */
  script: BundledCjkScript
  style: 'Regular'
  /** PostScript name of the file's default instance (name ID 6). */
  postscript: string
  /** SHA-256 of the file bytes. `${sha}-0` is the document font id. */
  sha: string
  /** SHA-1 of the same bytes; FIG `fontDigest` uses SHA-1, not the family name. */
  sha1: string
  /** Exact byte length. Also the document font budget pre-check input. */
  bytes: number
  /** Path under `public/fonts/`. */
  file: string
  variable: true
  wght: readonly [100, 900]
}

export const BUNDLED_CJK_FONTS: readonly BundledCjkFace[] = Object.freeze([
  Object.freeze({ family: 'Noto Sans TC', script: 'tc', style: 'Regular', postscript: 'NotoSansTC-Thin', sha: '864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f', sha1: '013dab6504135e750ff49d6a73ef547b743a82a8', bytes: 11_941_968, file: 'notosanstc/NotoSansTC-Variable.ttf', variable: true, wght: [100, 900] as const }),
  Object.freeze({ family: 'Noto Sans HK', script: 'hk', style: 'Regular', postscript: 'NotoSansHK-Thin', sha: '76098ee78ec234cd4f8c950742b3f766fea2f8b43d5180d901048f4fc86c6849', sha1: '27967d43fff8d219e0bcd77b7cb8227396e2f3bf', bytes: 11_905_808, file: 'notosanshk/NotoSansHK-Variable.ttf', variable: true, wght: [100, 900] as const }),
  Object.freeze({ family: 'Noto Sans JP', script: 'jp', style: 'Regular', postscript: 'NotoSansJP-Thin', sha: 'c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f', sha1: '55c06f745ac2893afbe3296fbc6a98787865ea59', bytes: 9_589_900, file: 'notosansjp/NotoSansJP-Variable.ttf', variable: true, wght: [100, 900] as const }),
  Object.freeze({ family: 'Noto Sans KR', script: 'kr', style: 'Regular', postscript: 'NotoSansKR-Thin', sha: '194018e6b2b293a7964f037b25c0249ce1418bc9ab3c971060a03aa57861e252', sha1: '79bfd054156deb890bac8797feb898a97ca64c7f', bytes: 10_414_588, file: 'notosanskr/NotoSansKR-Variable.ttf', variable: true, wght: [100, 900] as const }),
])

/** Document font id used for a bundled face: `<sha256>-0`, the same shape as
 * every other bundled OFL face. The digest names the exact bytes, so two builds
 * never collapse different files onto one id. */
export function bundledCjkFontId(face: BundledCjkFace): string {
  return `${face.sha}-0`
}

const BY_ID: ReadonlyMap<string, BundledCjkFace> = new Map(BUNDLED_CJK_FONTS.map(face => [bundledCjkFontId(face), face]))
const BY_FAMILY: ReadonlyMap<string, BundledCjkFace> = new Map(BUNDLED_CJK_FONTS.map(face => [face.family.normalize('NFKC').toLowerCase(), face]))

export function bundledCjkFaceById(id: string): BundledCjkFace | undefined {
  return BY_ID.get(id)
}

export function bundledCjkFaceForFamily(family: string): BundledCjkFace | undefined {
  return BY_FAMILY.get(family.normalize('NFKC').toLowerCase())
}

import { resourceLimits } from './resource-budget'

/** Mirrors the kernel's host-derived document font resource policy in
 * `design-studio/crates/design-kernel/src/font.rs` (`with_resources`):
 * count, per-file bytes and total bytes scale with the trusted startup
 * memory allowance instead of fixed business constants. The panel checks this
 * before transferring a face so a rejected transfer cannot discard the
 * document's whole font environment. */
const fontBudget = resourceLimits()
export const MAX_DOCUMENT_FONTS = fontBudget.maxDocumentFonts
export const MAX_DOCUMENT_FONT_BYTES = fontBudget.maxDocumentFontBytes
export const MAX_DOCUMENT_FONT_TOTAL_BYTES = fontBudget.maxDocumentFontTotalBytes

function decodedBytes(base64: string): number {
  // Base64 is 4 chars per 3 bytes; the kernel decodes exactly this.
  return Math.floor((base64.length * 3) / 4)
}

/** True when adding `face` keeps the document inside the kernel's per-face and
 * total font budgets. Existing resources are measured from their wire payload;
 * `pendingBytes`/`pendingCount` cover faces already queued in the same batch,
 * which are not in the document until the edit commits. This is a pre-check,
 * not a replacement for the kernel's own validation. */
export function documentFontBudgetAllows(
  fonts: Record<string, { data: string }> | undefined,
  face: Pick<BundledCjkFace, 'bytes'>,
  pendingBytes = 0,
  pendingCount = 0,
): boolean {
  if (face.bytes > MAX_DOCUMENT_FONT_BYTES) return false
  const entries = Object.values(fonts ?? {})
  if (entries.length + pendingCount >= MAX_DOCUMENT_FONTS) return false
  let total = pendingBytes
  for (const entry of entries) total += decodedBytes(entry.data)
  return total + face.bytes <= MAX_DOCUMENT_FONT_TOTAL_BYTES
}