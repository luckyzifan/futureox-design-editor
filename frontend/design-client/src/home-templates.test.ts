import { expect, test } from 'vitest'
import { documentFromHomeTemplate, homeTemplates } from './home-templates'

test('starter templates are blank frames at public device and icon sizes', () => {
  expect(homeTemplates.map(template => template.id)).toEqual(['ios', 'macos', 'web', 'presentation', 'icon-grid'])
  const ios = documentFromHomeTemplate('ios')
  const frame = ios.nodes[ios.pages[0].children[0]]
  expect(frame).toMatchObject({ kind: 'frame', name: 'iPhone 13 / 13 Pro', width: 390, height: 844 })
  expect(ios.nodes[frame.children[0] ?? '']).toBeUndefined()
  const web = documentFromHomeTemplate('web')
  expect(web.nodes[web.pages[0].children[0]]).toMatchObject({ width: 1440, height: 1024 })
  const icons = documentFromHomeTemplate('icon-grid')
  expect(icons.pages[0].children.map(id => icons.nodes[id].width)).toEqual([16, 32, 64, 128, 256, 512, 1024])
  expect(() => documentFromHomeTemplate('private-kit')).toThrow('未知的起步模板')
})
