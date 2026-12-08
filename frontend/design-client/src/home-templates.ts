import { blank, node, validateDocument, type DesignDocument } from './model'

/** Blank starter frames at publicly documented device and icon sizes.
 * These are not copies of Sketch or Figma template artwork. */
export const homeTemplates = [
  { id: 'ios', name: 'iOS', width: 390, height: 844, frame: 'iPhone 13 / 13 Pro' },
  { id: 'macos', name: 'macOS', width: 1440, height: 900, frame: 'MacBook' },
  // Figma's long-published desktop frame. The product preset list uses MacBook sizes instead.
  { id: 'web', name: 'Web', width: 1440, height: 1024, frame: 'Web' },
  { id: 'presentation', name: 'Presentation', width: 1920, height: 1080, frame: 'Presentation' },
  // Public icon artboard sizes used by Sketch's icon template, as empty frames.
  { id: 'icon-grid', name: 'Icon grid', sizes: [16, 32, 64, 128, 256, 512, 1024] as const },
] as const

export type HomeTemplateId = typeof homeTemplates[number]['id']

export function homeTemplate(id: string) {
  return homeTemplates.find(template => template.id === id)
}

export function documentFromHomeTemplate(id: string): DesignDocument {
  const template = homeTemplate(id)
  if (!template) throw new Error('未知的起步模板')
  const document = blank(template.name)
  const page = document.pages[0]
  if (!page) throw new Error('起步模板没有页面')
  if ('sizes' in template) {
    let x = 0
    for (const size of template.sizes) {
      const frame = node('frame', x, 0, size, size)
      frame.name = `${size}`
      document.nodes[frame.id] = frame
      page.children.push(frame.id)
      x += size + 80
    }
  } else {
    const frame = node('frame', 0, 0, template.width, template.height)
    frame.name = template.frame
    document.nodes[frame.id] = frame
    page.children.push(frame.id)
  }
  return validateDocument(document)
}
