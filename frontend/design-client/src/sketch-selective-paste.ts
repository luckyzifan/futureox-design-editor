import type { SelectivePasteKind } from './property-clipboard'

export const sketchSelectivePasteSpecs = {
  'paste-fills': { mode: 'fills-append', zh: '粘贴填充', en: 'Paste Fills', undo: '粘贴填充' },
  'paste-replace-fills': { mode: 'fills-replace', zh: '粘贴并替换填充', en: 'Paste and Replace Fills', undo: '粘贴并替换填充' },
  'paste-image-as-fill': { mode: 'image-as-fill', zh: '将图像粘贴为填充', en: 'Paste Image as Fill', undo: '将图像粘贴为填充' },
  'paste-borders': { mode: 'borders-append', zh: '粘贴边框', en: 'Paste Borders', undo: '粘贴边框' },
  'paste-replace-borders': { mode: 'borders-replace', zh: '粘贴并替换边框', en: 'Paste and Replace Borders', undo: '粘贴并替换边框' },
  'paste-shadows': { mode: 'shadows-append', zh: '粘贴阴影', en: 'Paste Shadows', undo: '粘贴阴影' },
  'paste-replace-shadows': { mode: 'shadows-replace', zh: '粘贴并替换阴影', en: 'Paste and Replace Shadows', undo: '粘贴并替换阴影' },
  'paste-inner-shadows': { mode: 'inner-shadows-append', zh: '粘贴内阴影', en: 'Paste Inner Shadows', undo: '粘贴内阴影' },
  'paste-replace-inner-shadows': { mode: 'inner-shadows-replace', zh: '粘贴并替换内阴影', en: 'Paste and Replace Inner Shadows', undo: '粘贴并替换内阴影' },
  'paste-effects': { mode: 'effects', zh: '粘贴效果', en: 'Paste Effects', undo: '粘贴效果' },
  'paste-position': { mode: 'position', zh: '粘贴位置', en: 'Paste Position', undo: '粘贴位置' },
  'paste-size': { mode: 'size', zh: '粘贴尺寸', en: 'Paste Size', undo: '粘贴尺寸' },
  'paste-layout': { mode: 'layout', zh: '粘贴布局', en: 'Paste Layout', undo: '粘贴布局' },
  'paste-interactions': { mode: 'interactions', zh: '粘贴交互', en: 'Paste Interactions', undo: '粘贴交互' },
} as const satisfies Record<string, { mode: SelectivePasteKind; zh: string; en: string; undo: string }>

export type SketchSelectivePasteCommand = keyof typeof sketchSelectivePasteSpecs

export const sketchSelectivePasteCommandIds = Object.keys(sketchSelectivePasteSpecs) as SketchSelectivePasteCommand[]

export function isSketchSelectivePasteCommand(command: string): command is SketchSelectivePasteCommand {
  return Object.hasOwn(sketchSelectivePasteSpecs, command)
}
