import type { InterfaceLocale } from './interface-preference'

/** Typed failures that cross the import worker as one diagnostic string. */
export type ImportFailureKind = 'sketch-archive-damaged' | 'sketch-archive-unsupported'

const SKETCH_ARCHIVE = /\bSketch archive:\s+(Archive|Invalid|Unsupported|Ambiguous)\(/
const UNSUPPORTED = /ZIP64|legacy SQLite|unsupported compression|not supported by this build/i

/** Classify only the stable Sketch archive error surface. Arbitrary errors keep
 * their existing handling and are never reworded or interpreted as corruption. */
export function importFailureKind(error: unknown): ImportFailureKind | undefined {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const failure = SKETCH_ARCHIVE.exec(text)?.[1]
  if (!failure) return undefined
  // Unsupported(...) is a format/feature statement, except the non-ZIP32
  // trailer check which describes an unreadable, likely damaged container.
  if (failure === 'Unsupported' && !/non-ZIP32/i.test(text)) return 'sketch-archive-unsupported'
  return UNSUPPORTED.test(text) ? 'sketch-archive-unsupported' : 'sketch-archive-damaged'
}

const messages: Record<ImportFailureKind, Record<InterfaceLocale, { home: string; canvas: string }>> = {
  'sketch-archive-damaged': {
    'zh-CN': {
      home: '此 Sketch 文件不完整或已损坏，无法打开。请重新下载，或从 Sketch 中另存副本后再试。',
      canvas: '此 Sketch 文件不完整或已损坏，无法打开。当前画布中的编辑已保留；请重新下载，或从 Sketch 中另存副本后再试。',
    },
    en: {
      home: 'This Sketch file is incomplete or damaged and cannot be opened. Download it again, or save a new copy from Sketch and try again.',
      canvas: 'This Sketch file is incomplete or damaged and cannot be opened. Your current edits are retained; download it again, or save a new copy from Sketch and try again.',
    },
  },
  'sketch-archive-unsupported': {
    'zh-CN': {
      home: '当前版本无法读取此 Sketch 文件，它可能是更新的格式。请从 Sketch 中另存为兼容副本后再试。',
      canvas: '当前版本无法读取此 Sketch 文件，它可能是更新的格式。当前画布中的编辑已保留；请从 Sketch 中另存为兼容副本后再试。',
    },
    en: {
      home: 'This version cannot read this Sketch file; it may use a newer format. Save a compatible copy from Sketch and try again.',
      canvas: 'This version cannot read this Sketch file; it may use a newer format. Your current edits are retained; save a compatible copy from Sketch and try again.',
    },
  },
}

/** Localized, content-free guidance for a classified archive failure. */
export function importFailureText(error: unknown, locale: InterfaceLocale, retained: boolean): string | undefined {
  const kind = importFailureKind(error)
  if (!kind) return undefined
  return messages[kind][locale][retained ? 'canvas' : 'home']
}
